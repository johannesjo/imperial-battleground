-- Ranked ladder: provisional K-factor, per-side rating changes, peak ratings, and read models for
-- the account screen, leaderboard and battle header. Additive on top of 0002; apply once, as a
-- single transaction (the default for Supabase migrations and psql -1), so no result row can land
-- between the guest_delta backfill and its NOT NULL constraint.

-- Elo. New commanders (fewer than 10 rated games) move faster so they reach their level sooner.
-- Each side uses its own K, so the two changes of one battle can differ.
create function public.ib_ranked_k(games integer)
returns integer language sql immutable set search_path = public as $$
  select case when games < 10 then 40 else 32 end
$$;
create function public.ib_ranked_delta(rating integer, opponent integer, games integer, score integer)
returns integer language sql immutable set search_path = public as $$
  select round(public.ib_ranked_k(games) * (score - 1 / (1 + power(10::numeric, (opponent - rating)::numeric / 400))))::integer
$$;

-- rating_delta remains the host's change. Scenario is kept so history survives match deletion.
-- Before 0003 both sides moved by the same amount, so the guest's change is the negated host change.
alter table public.ib_ranked_results add column guest_delta integer, add column scenario integer;
update public.ib_ranked_results r set guest_delta = -r.rating_delta,
  scenario = (select m.scenario from public.ib_matches m where m.id = r.match_id);
alter table public.ib_ranked_results alter column guest_delta set not null;

-- Peak: the highest point of each player's rating path, replayed from their own results.
alter table public.ib_ranked_profiles add column peak_rating integer;
update public.ib_ranked_profiles p set peak_rating = greatest(p.rating, 1200, 1200 + coalesce((
  select max(path.total) from (
    select sum(case when r.host_player = p.player then r.rating_delta else r.guest_delta end)
           over (order by r.finished_at, r.match_id) total
    from public.ib_ranked_results r where p.player in (r.host_player, r.guest_player)) path), 0));
alter table public.ib_ranked_profiles alter column peak_rating set default 1200, alter column peak_rating set not null;
create index ib_ranked_profiles_ladder on public.ib_ranked_profiles (rating desc) where games > 0;

-- Results outlive deleted matches. A new ranked match must not reuse a rated match's id, or it would
-- inherit that result and never be rated itself. unique_violation makes the Edge function draw again.
create function public.ib_ranked_fresh_id()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Only the referee's writes; anyone else is refused by ib_ranked_write_guard without learning
  -- whether an id was ever rated.
  if current_setting('ib.ranked_write', true) is distinct from 'on' then return new; end if;
  if exists (select 1 from public.ib_ranked_results where match_id = new.id) then
    raise exception 'Match id already used' using errcode = 'unique_violation';
  end if;
  return new;
end;
$$;
create trigger ib_ranked_fresh_id before insert on public.ib_matches
  for each row when (new.ranked) execute function public.ib_ranked_fresh_id();
create index ib_ranked_results_host on public.ib_ranked_results (host_player, finished_at desc);
create index ib_ranked_results_guest on public.ib_ranked_results (guest_player, finished_at desc);

create or replace function public.ib_ranked_finish(m_id text, winning_seat smallint, why text)
returns void language plpgsql security definer set search_path = public as $$
declare m public.ib_matches; h public.ib_ranked_profiles; g public.ib_ranked_profiles; hd integer; gd integer;
begin
  select * into m from public.ib_matches where id = m_id and ranked for update;
  if not found or m.status <> 'active' then return; end if;
  -- Stable locking order avoids deadlocks when two games between the same players finish together.
  perform 1 from public.ib_ranked_profiles where player in (m.host_player,m.guest_player) order by player for update;
  select * into strict h from public.ib_ranked_profiles where player = m.host_player;
  select * into strict g from public.ib_ranked_profiles where player = m.guest_player;
  hd := public.ib_ranked_delta(h.rating, g.rating, h.games, (winning_seat = 1)::integer);
  gd := public.ib_ranked_delta(g.rating, h.rating, g.games, (winning_seat = 2)::integer);
  insert into public.ib_ranked_results(match_id,host_player,guest_player,winner,rating_delta,guest_delta,reason,scenario)
    values(m.id,m.host_player,m.guest_player,winning_seat,hd,gd,why,m.scenario) on conflict do nothing;
  if not found then return; end if;
  update public.ib_ranked_profiles set rating = rating + hd, peak_rating = greatest(peak_rating, rating + hd), games = games + 1,
    wins = wins + (winning_seat = 1)::integer, losses = losses + (winning_seat = 2)::integer where player = m.host_player;
  update public.ib_ranked_profiles set rating = rating + gd, peak_rating = greatest(peak_rating, rating + gd), games = games + 1,
    wins = wins + (winning_seat = 2)::integer, losses = losses + (winning_seat = 1)::integer where player = m.guest_player;
  update public.ib_matches set status = case winning_seat when 1 then 'host_won' else 'guest_won' end where id = m.id;
end;
$$;

-- Public card for a profile. Never includes player UUIDs or the Play Games linkage.
-- Rank uses standard competition ranking among players with a rated result; unrated players have none.
create function public.ib_ranked_card(p public.ib_ranked_profiles, viewer uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('display_name', p.display_name, 'rating', p.rating, 'games', p.games, 'wins', p.wins,
    'losses', p.losses, 'peak_rating', p.peak_rating, 'provisional', p.games < 10, 'you', p.player = viewer,
    'rank', case when p.games > 0 then 1 + (select count(*) from public.ib_ranked_profiles o where o.games > 0 and o.rating > p.rating) end)
$$;

-- What a participant's battle list shows: whose move it is, the opponent card, and their own rating change.
create function public.ib_ranked_battle(m public.ib_matches, actor uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare own smallint; opp public.ib_ranked_profiles; mine public.ib_deployments; theirs public.ib_deployments; r public.ib_ranked_results; state text; deploying boolean := false;
  expired boolean := m.status in ('open','active') and m.last_move_at < now() - m.abandon_after;
begin
  own := case actor when m.host_player then 1 when m.guest_player then 2 end;
  select * into opp from public.ib_ranked_profiles where player = case own when 1 then m.guest_player else m.host_player end;
  select * into mine from public.ib_deployments where match_id = m.id and seat = own;
  select * into theirs from public.ib_deployments where match_id = m.id and seat = 3 - own;
  select * into r from public.ib_ranked_results where match_id = m.id;
  if m.status = 'open' and not expired then state := 'invite';
  elsif m.status = 'abandoned' then state := 'abandoned';
  elsif m.status in ('host_won','guest_won') then state := case when (m.status = 'host_won') = (own = 1) then 'won' else 'lost' end;
  -- Past the idle limit but not yet resolved by the hourly job or the next mutation: nobody's move.
  elsif expired then state := 'expired';
  elsif mine.formation is null or theirs.formation is null then
    deploying := true;
    -- Deploying, or revealing once both have sealed, is this player's move; otherwise the opponent's.
    state := case when mine.commit_hash is null or (theirs.commit_hash is not null and mine.formation is null) then 'your_turn' else 'their_turn' end;
  else state := case when m.turn_count % 2 = own - 1 then 'your_turn' else 'their_turn' end;
  end if;
  return jsonb_build_object('id', m.id, 'scenario', m.scenario, 'status', m.status, 'seat', own, 'state', state,
    'deploying', deploying, 'sealed', mine.commit_hash is not null, 'turn_count', m.turn_count, 'updated_at', m.updated_at,
    'opponent', case when opp.player is not null then public.ib_ranked_card(opp, actor) end,
    'delta', case when r.match_id is null then null when own = 1 then r.rating_delta else r.guest_delta end);
end;
$$;

create function public.ib_ranked_overview(actor uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'profile', (select public.ib_ranked_card(p, actor) from public.ib_ranked_profiles p where p.player = actor),
    -- Battles that still need someone, the player's own moves first; at most ten exist at once.
    'matches', coalesce((select jsonb_agg(b order by b->>'state' <> 'your_turn', updated_at desc)
      from (select public.ib_ranked_battle(m, actor) b, m.updated_at from public.ib_matches m
            where m.ranked and m.status in ('open','active') and actor in (m.host_player, m.guest_player)) battles), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(h order by finished_at desc) from (
      select jsonb_build_object('match_id', r.match_id, 'scenario', r.scenario, 'reason', r.reason, 'finished_at', r.finished_at,
        'won', r.winner = case when r.host_player = actor then 1 else 2 end,
        'delta', case when r.host_player = actor then r.rating_delta else r.guest_delta end,
        'opponent', (select o.display_name from public.ib_ranked_profiles o
                     where o.player = case when r.host_player = actor then r.guest_player else r.host_player end)) h, r.finished_at
      from public.ib_ranked_results r where actor in (r.host_player, r.guest_player)
      order by r.finished_at desc limit 20) recent), '[]'::jsonb))
$$;

create function public.ib_ranked_leaderboard(actor uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with ladder as (
    select p, row_number() over (order by p.rating desc, p.wins desc, p.display_name, p.player) pos
    from public.ib_ranked_profiles p where p.games > 0)
  select jsonb_build_object(
    'players', coalesce((select jsonb_agg(public.ib_ranked_card(p, actor) order by pos) from ladder where pos <= 100), '[]'::jsonb),
    -- The viewer's own card, so players outside the top 100 still see where they stand.
    'you', (select public.ib_ranked_card(p, actor) from public.ib_ranked_profiles p where p.player = actor))
$$;

-- Battle header: the opponent, what a win or loss would change, and the final result once rated.
create function public.ib_ranked_match_view(actor uuid, m_id text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare m public.ib_matches; me public.ib_ranked_profiles; opp public.ib_ranked_profiles; r public.ib_ranked_results; seat smallint;
begin
  select * into m from public.ib_matches where id = m_id and ranked;
  seat := case actor when m.host_player then 1 when m.guest_player then 2 end;
  if seat is null then return null; end if;
  select * into me from public.ib_ranked_profiles where player = actor;
  select * into opp from public.ib_ranked_profiles where player = case seat when 1 then m.guest_player else m.host_player end;
  select * into r from public.ib_ranked_results where match_id = m.id;
  return jsonb_build_object('seat', seat, 'status', m.status,
    'expired', m.status in ('open','active') and m.last_move_at < now() - m.abandon_after,
    'opponent', case when opp.player is not null then public.ib_ranked_card(opp, actor) end,
    'stakes', case when opp.player is not null and me.player is not null and m.status in ('open','active')
                    and m.last_move_at >= now() - m.abandon_after then jsonb_build_object(
      'win', public.ib_ranked_delta(me.rating, opp.rating, me.games, 1),
      'loss', public.ib_ranked_delta(me.rating, opp.rating, me.games, 0)) end,
    'result', case when r.match_id is not null then jsonb_build_object(
      'won', r.winner = seat, 'reason', r.reason, 'delta', case when seat = 1 then r.rating_delta else r.guest_delta end,
      'rating', me.rating, 'rank', (public.ib_ranked_card(me, actor))->'rank') end);
end;
$$;

revoke all on function public.ib_ranked_fresh_id(), public.ib_ranked_k(integer), public.ib_ranked_delta(integer,integer,integer,integer),
  public.ib_ranked_card(public.ib_ranked_profiles,uuid), public.ib_ranked_battle(public.ib_matches,uuid),
  public.ib_ranked_overview(uuid), public.ib_ranked_leaderboard(uuid), public.ib_ranked_match_view(uuid,text)
  from public, anon, authenticated;
grant execute on function public.ib_ranked_overview(uuid), public.ib_ranked_leaderboard(uuid), public.ib_ranked_match_view(uuid,text) to service_role;
