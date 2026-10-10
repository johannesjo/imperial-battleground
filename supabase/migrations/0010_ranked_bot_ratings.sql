-- AI commanders keep a fixed rating. It states how strong each one is; if results moved it, throwaway
-- accounts could lose to a commander on purpose to raise its rating and a main account could then win
-- those points back. Battles against them are still rated for the human player, and the commanders'
-- games, wins and losses still count. Their side of each result records no change.

-- As in 0003, but a commander's change is always 0.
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
  hd := case when exists (select 1 from public.ib_ranked_bots b where b.player = h.player) then 0
    else public.ib_ranked_delta(h.rating, g.rating, h.games, (winning_seat = 1)::integer) end;
  gd := case when exists (select 1 from public.ib_ranked_bots b where b.player = g.player) then 0
    else public.ib_ranked_delta(g.rating, h.rating, g.games, (winning_seat = 2)::integer) end;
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

-- Back to the ratings 0009 seeded them with, in case results moved them since.
update public.ib_ranked_profiles set rating = 1100, peak_rating = greatest(peak_rating, 1100) where player = '00000000-0000-4000-8000-00000000a101';
update public.ib_ranked_profiles set rating = 1300, peak_rating = greatest(peak_rating, 1300) where player = '00000000-0000-4000-8000-00000000a102';

-- As in 0009, but without taking the matchmaking lock when no battle has waited long enough. The Edge
-- Function runs this on every ranked overview, which would otherwise hold up everyone's searches.
create or replace function public.ib_ranked_assign_bots(wait interval default interval '1 minute')
returns integer language plpgsql security definer set search_path = public as $$
declare m public.ib_matches; bot uuid; seated integer := 0;
begin
  if not exists (select 1 from public.ib_matches where ranked and matchmaking and status = 'open' and guest_player is null
      and created_at <= now() - wait and last_move_at >= now() - abandon_after) then return 0; end if;
  perform set_config('ib.ranked_write','on',true);
  -- The matchmaking lock: a human searching at the same moment pairs first or not at all.
  perform pg_advisory_xact_lock(hashtextextended('ib_ranked_matchmaking', 0));
  for m in select * from public.ib_matches where ranked and matchmaking and status = 'open' and guest_player is null
      and created_at <= now() - wait and last_move_at >= now() - abandon_after order by created_at for update loop
    if (select count(*) from public.ib_matches o join public.ib_ranked_bots b on b.player in (o.host_player, o.guest_player)
        where o.ranked and o.status in ('open','active') and m.host_player in (o.host_player, o.guest_player)) >= 3 then continue; end if;
    select b.player into bot from public.ib_ranked_bots b join public.ib_ranked_profiles p on p.player = b.player where b.enabled
      order by abs(p.rating - (select h.rating from public.ib_ranked_profiles h where h.player = m.host_player)), random() limit 1;
    exit when bot is null;
    update public.ib_matches set guest_player = bot, status = 'active', last_move_at = now() where id = m.id;
    seated := seated + 1;
  end loop;
  return seated;
end;
$$;
