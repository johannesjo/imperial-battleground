-- Random ranked matchmaking. "Find opponent" pairs the caller with a random player already waiting
-- on the same rules version, or opens a waiting battle that the next searcher joins. Battles are
-- asynchronous, so a waiting battle simply sits in the player's list until someone is paired with it.

-- Only meaningful on ranked rows; the referee sets it on insert and nobody can change it afterwards.
alter table public.ib_matches add column matchmaking boolean not null default false;
create index ib_ranked_queue on public.ib_matches (created_at) where ranked and matchmaking and status = 'open';

create or replace function public.ib_ranked_matches_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.id is distinct from old.id or new.host_player is distinct from old.host_player
    or new.initial_state is distinct from old.initial_state or new.scenario is distinct from old.scenario
    or new.created_at is distinct from old.created_at or new.abandon_after is distinct from old.abandon_after
    or new.matchmaking is distinct from old.matchmaking then
    raise exception 'match identity is immutable';
  end if;
  new.updated_at = now();
  return new;
end;
$$;

-- As in 0002, except that an invite never reuses the caller's matchmaking battle: that one is
-- visible to strangers, an invite is not.
create or replace function public.ib_ranked_mutate(op text, actor uuid, m_id text, payload jsonb)
returns public.ib_matches language plpgsql security definer set search_path = public as $$
declare m public.ib_matches; d public.ib_deployments; own_seat smallint; existing public.ib_turns; winning_seat smallint;
begin
  perform set_config('ib.ranked_write','on',true);
  -- Serialize profile deletion against all mutations and profile creation.
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));
  if not exists(select 1 from public.ib_ranked_profiles where player=actor) then raise exception 'Play Games profile required'; end if;
  if op = 'create' then
    -- Reuse an unjoined invite: a lost create response must not leave duplicate rooms.
    select * into m from public.ib_matches where ranked and not matchmaking and host_player=actor and status='open'
      and scenario=(payload->>'scenario')::integer and last_move_at >= now()-abandon_after
      order by created_at desc limit 1 for update;
    if found then return m; end if;
    if (select count(*) from public.ib_matches where ranked and status in ('open','active') and actor in (host_player,guest_player)) >= 10 then raise exception 'Finish an existing ranked match first'; end if;
    insert into public.ib_matches(id,host_player,scenario,initial_state,ranked)
      values(m_id,actor,(payload->>'scenario')::integer,payload->'initial',true) returning * into m;
    return m;
  end if;
  select * into m from public.ib_matches where id=m_id and ranked for update;
  if not found then raise exception 'Ranked match not found'; end if;
  own_seat := case actor when m.host_player then 1 when m.guest_player then 2 end;
  if op = 'join' and own_seat is null then
    if m.status <> 'open' or m.guest_player is not null then raise exception 'Match already has two players'; end if;
    if m.last_move_at < now()-m.abandon_after then raise exception 'Invite has expired'; end if;
    update public.ib_matches set guest_player=actor,status='active',last_move_at=now() where id=m_id returning * into m;
    return m;
  end if;
  if own_seat is null then raise exception 'Not your match'; end if;
  if op = 'join' then return m; end if;
  if op='turn' then
    select * into existing from public.ib_turns where match_id=m_id and turn_index=(payload->>'index')::integer;
    if found then
      if existing.player <> actor or existing.commands <> payload->'commands' or existing.fingerprint <> payload->>'fingerprint' then raise exception 'Conflicting turn'; end if;
      return m;
    end if;
  end if;
  if m.status not in ('open','active') then
    if op='resign' then return m; end if;
    raise exception 'Match has finished';
  end if;
  if m.last_move_at < now() - m.abandon_after then
    if m.status='active' and (select count(*) from public.ib_deployments where match_id=m_id and formation is not null)=2 then
      perform public.ib_ranked_finish(m_id,(case when m.turn_count%2=0 then 2 else 1 end)::smallint,'timeout');
    else update public.ib_matches set status='abandoned' where id=m_id; end if;
    select * into m from public.ib_matches where id=m_id;
    return m;
  end if;
  if op='resign' then
    if m.status='open' then update public.ib_matches set status='abandoned' where id=m_id;
    else perform public.ib_ranked_finish(m_id,(3-own_seat)::smallint,'resign'); end if;
  elsif m.status <> 'active' then raise exception 'Waiting for opponent';
  elsif op='commit' then
    if (payload->>'seat')::smallint <> own_seat then raise exception 'Wrong seat'; end if;
    select * into d from public.ib_deployments where match_id=m_id and seat=own_seat;
    if found then
      if d.commit_hash <> payload->>'commitHash' then raise exception 'Commitment already exists'; end if;
    else insert into public.ib_deployments(match_id,seat,player,commit_hash) values(m_id,own_seat,actor,payload->>'commitHash'); end if;
  elsif op='reveal' then
    select * into strict d from public.ib_deployments where match_id=m_id and seat=own_seat;
    if d.formation is not null then
      if d.formation <> payload->'formation' or d.salt <> payload->>'salt' then raise exception 'Formation already revealed'; end if;
    else update public.ib_deployments set formation=payload->'formation',salt=payload->>'salt' where match_id=m_id and seat=own_seat; end if;
  elsif op='turn' then
    if m.turn_count <> (payload->>'index')::integer or own_seat <> (case when m.turn_count%2=0 then 1 else 2 end) then raise exception 'Turn changed; reload'; end if;
    insert into public.ib_turns(match_id,turn_index,seat,player,commands,fingerprint)
      values(m_id,m.turn_count,own_seat,actor,payload->'commands',payload->>'fingerprint');
    winning_seat := (payload->>'winner')::smallint;
    if winning_seat is not null then perform public.ib_ranked_finish(m_id,winning_seat,'battle'); end if;
  else raise exception 'Unknown operation'; end if;
  select * into m from public.ib_matches where id=m_id;
  return m;
end;
$$;

-- Pair the caller with a random waiting player, or open a waiting battle of their own.
-- payload: {rules, scenario, initial}; the scenario and initial state are used only when no one is
-- waiting. Joining takes the guest seat (Red) of the waiting player's battle.
create function public.ib_ranked_matchmake(actor uuid, m_id text, payload jsonb)
returns public.ib_matches language plpgsql security definer set search_path = public as $$
declare m public.ib_matches; rules integer := (payload->>'rules')::integer;
begin
  perform set_config('ib.ranked_write','on',true);
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));
  if not exists(select 1 from public.ib_ranked_profiles where player=actor) then raise exception 'Play Games profile required'; end if;
  -- One searcher at a time, so two players searching together pair up instead of both waiting.
  perform pg_advisory_xact_lock(hashtextextended('ib_ranked_matchmaking', 0));
  -- Still waiting: the same battle again, so a retry after a lost response opens no duplicate.
  select * into m from public.ib_matches where ranked and matchmaking and host_player=actor and status='open'
    and last_move_at >= now()-abandon_after and coalesce(initial_state->'rules', '1'::jsonb) = to_jsonb(rules)
    order by created_at desc limit 1 for update;
  if found then return m; end if;
  -- Paired moments ago (joining sets last_move_at) and this player has not deployed: the same retry,
  -- after they took a seat or after someone joined the battle they opened before the retry arrived.
  select * into m from public.ib_matches mm where ranked and matchmaking and actor in (host_player,guest_player) and status='active'
    and turn_count=0 and last_move_at >= now()-interval '2 minutes' and coalesce(initial_state->'rules', '1'::jsonb) = to_jsonb(rules)
    and not exists (select 1 from public.ib_deployments where match_id=mm.id and player=actor)
    order by last_move_at desc limit 1 for update;
  if found then return m; end if;
  if (select count(*) from public.ib_matches where ranked and status in ('open','active') and actor in (host_player,guest_player)) >= 10 then raise exception 'Finish an existing ranked match first'; end if;
  select * into m from public.ib_matches where ranked and matchmaking and status='open' and guest_player is null
    and host_player<>actor and last_move_at >= now()-abandon_after and coalesce(initial_state->'rules', '1'::jsonb) = to_jsonb(rules)
    order by random() limit 1 for update;
  if found then
    update public.ib_matches set guest_player=actor,status='active',last_move_at=now() where id=m.id returning * into m;
    return m;
  end if;
  insert into public.ib_matches(id,host_player,scenario,initial_state,ranked,matchmaking)
    values(m_id,actor,(payload->>'scenario')::integer,payload->'initial',true,true) returning * into m;
  return m;
end;
$$;
revoke all on function public.ib_ranked_matchmake(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.ib_ranked_matchmake(uuid,text,jsonb) to service_role;

-- As in 0003, plus `matchmaking`: an open battle that is searching for a random opponent.
create or replace function public.ib_ranked_battle(m public.ib_matches, actor uuid)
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
    'matchmaking', m.matchmaking,
    'opponent', case when opp.player is not null then public.ib_ranked_card(opp, actor) end,
    'delta', case when r.match_id is null then null when own = 1 then r.rating_delta else r.guest_delta end);
end;
$$;
revoke all on function public.ib_ranked_battle(public.ib_matches,uuid) from public, anon, authenticated;
