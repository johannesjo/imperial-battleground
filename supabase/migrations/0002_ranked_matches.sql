-- Ranked authority is confined to the service RPCs. Casual protocol is unchanged.
alter table public.ib_matches add column if not exists ranked boolean not null default false;

create table public.ib_ranked_profiles (
  player uuid primary key,
  pgs_player_id text not null unique,
  display_name text not null check (length(display_name) between 1 and 100),
  rating integer not null default 1200,
  games integer not null default 0,
  wins integer not null default 0,
  losses integer not null default 0
);
create table public.ib_ranked_results (
  match_id text primary key,
  host_player uuid,
  guest_player uuid,
  winner smallint not null check (winner in (1,2)),
  rating_delta integer not null,
  reason text not null check (reason in ('battle','resign','timeout')),
  finished_at timestamptz not null default now()
);
alter table public.ib_ranked_profiles enable row level security;
alter table public.ib_ranked_results enable row level security;
-- No client policies: only the Edge Function exposes anonymous leaderboard fields.
revoke all on public.ib_ranked_profiles, public.ib_ranked_results from anon, authenticated;

-- Guard the ranked boundary independently of the existing casual policies.
create function public.ib_ranked_write_guard()
returns trigger language plpgsql set search_path = public as $$
declare is_ranked boolean;
begin
  if tg_table_name = 'ib_matches' then
    is_ranked := new.ranked or (tg_op = 'UPDATE' and old.ranked);
    if tg_op = 'UPDATE' and new.ranked is distinct from old.ranked then
      raise exception 'ranked mode is immutable';
    end if;
  else
    select ranked into is_ranked from public.ib_matches where id = new.match_id;
  end if;
  if is_ranked and auth.role() is distinct from 'service_role'
    and current_setting('ib.ranked_write', true) is distinct from 'on' then
    raise exception 'ranked matches require the referee';
  end if;
  return new;
end;
$$;
create trigger ib_ranked_write_guard before insert or update on public.ib_matches
  for each row execute function public.ib_ranked_write_guard();
create trigger ib_ranked_write_guard before insert or update on public.ib_deployments
  for each row execute function public.ib_ranked_write_guard();
create trigger ib_ranked_write_guard before insert on public.ib_turns
  for each row execute function public.ib_ranked_write_guard();

-- Preserve the existing casual guard, and give service RPCs ranked authority.
alter function public.ib_matches_guard() rename to ib_casual_matches_guard;
-- Trigger calls cannot be nested, so use two disjoint triggers instead.
drop trigger ib_matches_guard on public.ib_matches;
create trigger ib_matches_guard before update on public.ib_matches
  for each row when (not old.ranked) execute function public.ib_casual_matches_guard();
create function public.ib_ranked_matches_guard()
returns trigger language plpgsql as $$
begin
  if new.id is distinct from old.id or new.host_player is distinct from old.host_player
    or new.initial_state is distinct from old.initial_state or new.scenario is distinct from old.scenario
    or new.created_at is distinct from old.created_at or new.abandon_after is distinct from old.abandon_after then
    raise exception 'match identity is immutable';
  end if;
  new.updated_at = now();
  return new;
end;
$$;
create trigger ib_ranked_matches_guard before update on public.ib_matches
  for each row when (old.ranked) execute function public.ib_ranked_matches_guard();

create function public.ib_ranked_finish(m_id text, winning_seat smallint, why text)
returns void language plpgsql security definer set search_path = public as $$
declare m public.ib_matches; h public.ib_ranked_profiles; g public.ib_ranked_profiles; delta integer;
begin
  select * into m from public.ib_matches where id = m_id and ranked for update;
  if not found or m.status <> 'active' then return; end if;
  -- Stable locking order avoids deadlocks when two games between the same players finish together.
  perform 1 from public.ib_ranked_profiles where player in (m.host_player,m.guest_player) order by player for update;
  select * into strict h from public.ib_ranked_profiles where player = m.host_player;
  select * into strict g from public.ib_ranked_profiles where player = m.guest_player;
  delta := round(32 * ((case when winning_seat = 1 then 1 else 0 end) - 1 / (1 + power(10::numeric, (g.rating-h.rating)::numeric / 400))));
  insert into public.ib_ranked_results(match_id,host_player,guest_player,winner,rating_delta,reason)
    values(m.id,m.host_player,m.guest_player,winning_seat,delta,why) on conflict do nothing;
  if not found then return; end if;
  update public.ib_ranked_profiles set rating = rating + delta, games = games + 1,
    wins = wins + (winning_seat = 1)::integer, losses = losses + (winning_seat = 2)::integer where player = m.host_player;
  update public.ib_ranked_profiles set rating = rating - delta, games = games + 1,
    wins = wins + (winning_seat = 2)::integer, losses = losses + (winning_seat = 1)::integer where player = m.guest_player;
  update public.ib_matches set status = case winning_seat when 1 then 'host_won' else 'guest_won' end where id = m.id;
end;
$$;
revoke all on function public.ib_ranked_finish(text,smallint,text) from public, anon, authenticated;

create function public.ib_ranked_mutate(op text, actor uuid, m_id text, payload jsonb)
returns public.ib_matches language plpgsql security definer set search_path = public as $$
declare m public.ib_matches; d public.ib_deployments; own_seat smallint; existing public.ib_turns; winning_seat smallint;
begin
  perform set_config('ib.ranked_write','on',true);
  -- Serialize profile deletion against all mutations and profile creation.
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));
  if not exists(select 1 from public.ib_ranked_profiles where player=actor) then raise exception 'Play Games profile required'; end if;
  if op = 'create' then
    -- Reuse an unjoined invite: a lost create response must not leave duplicate rooms.
    select * into m from public.ib_matches where ranked and host_player=actor and status='open'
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
revoke all on function public.ib_ranked_mutate(text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.ib_ranked_mutate(text,uuid,text,jsonb) to service_role;

create function public.ib_ranked_profile(actor uuid, pgs_id text, pgs_name text)
returns public.ib_ranked_profiles language plpgsql security definer set search_path=public as $$
declare p public.ib_ranked_profiles;
begin
  perform pg_advisory_xact_lock(hashtextextended(actor::text,0));
  select * into p from public.ib_ranked_profiles where player=actor for update;
  if found and p.pgs_player_id <> pgs_id then raise exception 'This account is bound to another Play Games profile'; end if;
  insert into public.ib_ranked_profiles(player,pgs_player_id,display_name) values(actor,pgs_id,pgs_name)
    on conflict(player) do update set display_name=excluded.display_name returning * into p;
  return p;
end;
$$;
revoke all on function public.ib_ranked_profile(uuid,text,text) from public,anon,authenticated;
grant execute on function public.ib_ranked_profile(uuid,text,text) to service_role;

create function public.ib_ranked_delete_profile(actor uuid)
returns void language plpgsql security definer set search_path=public as $$
declare m public.ib_matches;
begin
  perform set_config('ib.ranked_write','on',true);
  perform pg_advisory_xact_lock(hashtextextended(actor::text,0));
  for m in select * from public.ib_matches where ranked and actor in(host_player,guest_player) order by id for update loop
    if m.status='active' then perform public.ib_ranked_finish(m.id,(case when m.host_player=actor then 2 else 1 end)::smallint,'resign'); end if;
  end loop;
  delete from public.ib_matches where ranked and actor in(host_player,guest_player);
  update public.ib_ranked_results set host_player=null where host_player=actor;
  update public.ib_ranked_results set guest_player=null where guest_player=actor;
  delete from public.ib_ranked_profiles where player=actor;
end;
$$;
revoke all on function public.ib_ranked_delete_profile(uuid) from public,anon,authenticated;
grant execute on function public.ib_ranked_delete_profile(uuid) to service_role;

create or replace function public.ib_expire_abandoned_matches()
returns integer language plpgsql security definer set search_path=public as $$
declare m public.ib_matches; expired integer:=0;
begin
  perform set_config('ib.ranked_write','on',true);
  for m in select * from public.ib_matches where status in('open','active') and last_move_at < now()-abandon_after order by id for update loop
    if m.ranked and m.status='active' and (select count(*) from public.ib_deployments where match_id=m.id and formation is not null)=2 then
      perform public.ib_ranked_finish(m.id,(case when m.turn_count%2=0 then 2 else 1 end)::smallint,'timeout');
    else update public.ib_matches set status='abandoned' where id=m.id; end if;
    expired:=expired+1;
  end loop;
  return expired;
end;
$$;
