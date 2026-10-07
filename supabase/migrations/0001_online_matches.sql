-- Online matches for Imperial Battleground. See docs/online-play.md.
--
-- Tables are prefixed `ib_` so this can run in the same Supabase project as 7 seconds
-- (whose `matches` / `turns` tables are left untouched). Apply in the dashboard SQL editor
-- or with `supabase db push`. Safe to re-run.
--
-- Requires anonymous sign-ins (Dashboard -> Authentication -> Sign In / Providers -> Anonymous),
-- already enabled for 7 seconds.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.ib_matches (
  id            text primary key check (id ~ '^[a-z2-9]{6}$'),
  host_player   uuid not null,               -- Blue, player 1, moves first
  guest_player  uuid,                        -- Red, player 2
  scenario      int  not null,
  initial_state jsonb not null,              -- deployment-phase GameState (unit ids are fixed here)
  status        text not null default 'open'
                  check (status in ('open','active','host_won','guest_won','abandoned')),
  turn_count    int  not null default 0,     -- maintained by trigger, cheap "whose turn" reads
  fingerprint   text,                        -- stateFingerprint after the latest turn
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  last_move_at  timestamptz not null default now(),
  abandon_after interval not null default interval '14 days'
);

-- Hidden deployment: commit a salted SHA-256 of the formation, reveal once both have committed.
create table if not exists public.ib_deployments (
  match_id     text not null references public.ib_matches(id) on delete cascade,
  seat         smallint not null check (seat in (1, 2)),
  player       uuid not null,
  commit_hash  text not null check (commit_hash ~ '^[0-9a-f]{64}$'),
  formation    jsonb,
  salt         text,
  committed_at timestamptz not null default now(),
  revealed_at  timestamptz,
  primary key (match_id, seat)
);

-- Append-only turn log: each row is one player's whole turn, replayed through the client's
-- command authority (src/commands.ts) and checked against `fingerprint`.
create table if not exists public.ib_turns (
  match_id    text not null references public.ib_matches(id) on delete cascade,
  turn_index  int  not null check (turn_index >= 0),
  seat        smallint not null check (seat in (1, 2)),
  player      uuid not null,
  commands    jsonb not null check (jsonb_typeof(commands) = 'array' and jsonb_array_length(commands) between 1 and 200),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{8}$'),
  created_at  timestamptz not null default now(),
  primary key (match_id, turn_index)
);

create index if not exists ib_matches_host_idx  on public.ib_matches(host_player);
create index if not exists ib_matches_guest_idx on public.ib_matches(guest_player);
create index if not exists ib_matches_abandon_idx on public.ib_matches(status, last_move_at);

do $$ begin alter publication supabase_realtime add table public.ib_matches;     exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.ib_deployments; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.ib_turns;       exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- The caller's own seat (1 = host/Blue, 2 = guest/Red) or null. Takes no uid, so it can't be used
-- to probe other players.
create or replace function public.ib_my_seat(m_id text)
returns smallint language sql stable security definer set search_path = public as $$
  select case auth.uid() when m.host_player then 1::smallint when m.guest_player then 2::smallint end
  from public.ib_matches m where m.id = m_id;
$$;

-- Open an invite link: participants get their match back, anyone else takes the free guest seat.
-- Open matches are not readable through RLS, so only someone holding the link can find one.
create or replace function public.ib_join_match(m_id text)
returns setof public.ib_matches language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  return query update public.ib_matches set guest_player = auth.uid(), status = 'active'
    where id = m_id and status = 'open' and guest_player is null and host_player <> auth.uid()
    returning *;
  if not found then
    return query select * from public.ib_matches where id = m_id and auth.uid() in (host_player, guest_player);
  end if;
end;
$$;

revoke execute on function public.ib_join_match(text) from public, anon;
grant execute on function public.ib_join_match(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------

alter table public.ib_matches     enable row level security;
alter table public.ib_deployments enable row level security;
alter table public.ib_turns       enable row level security;

-- matches: participants only. Joining goes through ib_join_match, so open matches can't be listed.
drop policy if exists ib_matches_select on public.ib_matches;
create policy ib_matches_select on public.ib_matches for select using (
  auth.uid() in (host_player, guest_player));

drop policy if exists ib_matches_insert on public.ib_matches;
create policy ib_matches_insert on public.ib_matches for insert with check (
  host_player = auth.uid() and guest_player is null and status = 'open' and turn_count = 0);

drop policy if exists ib_matches_update on public.ib_matches;
create policy ib_matches_update on public.ib_matches for update using (
  auth.uid() in (host_player, guest_player)
) with check (auth.uid() in (host_player, guest_player));

-- deployments: participants read (formation and salt stay null until revealed).
drop policy if exists ib_deployments_select on public.ib_deployments;
create policy ib_deployments_select on public.ib_deployments for select using (
  public.ib_my_seat(match_id) is not null);

drop policy if exists ib_deployments_insert on public.ib_deployments;
create policy ib_deployments_insert on public.ib_deployments for insert with check (
  player = auth.uid() and seat = public.ib_my_seat(match_id)
  and formation is null and salt is null
  and exists (select 1 from public.ib_matches m where m.id = match_id and m.status = 'active'));

drop policy if exists ib_deployments_update on public.ib_deployments;
create policy ib_deployments_update on public.ib_deployments for update
  using (player = auth.uid()) with check (player = auth.uid());

-- turns: participants read; a player appends only their own seat's turn. No update/delete.
drop policy if exists ib_turns_select on public.ib_turns;
create policy ib_turns_select on public.ib_turns for select using (
  public.ib_my_seat(match_id) is not null);

drop policy if exists ib_turns_insert on public.ib_turns;
create policy ib_turns_insert on public.ib_turns for insert with check (
  player = auth.uid() and seat = public.ib_my_seat(match_id)
  and seat = (case when turn_index % 2 = 0 then 1 else 2 end));

-- An earlier draft exposed ib_seat(m_id, p) to clients; the policies above no longer use it.
drop function if exists public.ib_seat(text, uuid);

-- ---------------------------------------------------------------------------
-- Guards (RLS is row-level; these restrict which columns and transitions are allowed)
-- ---------------------------------------------------------------------------

-- A new match always starts open and empty; server-owned columns can't be forged on insert.
create or replace function public.ib_matches_defaults()
returns trigger language plpgsql as $$
begin
  new.guest_player = null; new.status = 'open'; new.turn_count = 0; new.fingerprint = null;
  new.created_at = now(); new.updated_at = now(); new.last_move_at = now();
  new.abandon_after = interval '14 days';
  return new;
end;
$$;

drop trigger if exists ib_matches_defaults on public.ib_matches;
create trigger ib_matches_defaults before insert on public.ib_matches
  for each row execute function public.ib_matches_defaults();

create or replace function public.ib_matches_guard()
returns trigger language plpgsql as $$
declare
  seat smallint := case auth.uid() when old.host_player then 1 when old.guest_player then 2 end;
  their_win text := case seat when 1 then 'guest_won' when 2 then 'host_won' end;
  joining boolean := coalesce(old.status = 'open' and new.status = 'active' and old.guest_player is null
    and new.guest_player = auth.uid() and new.guest_player <> old.host_player, false);
begin
  new.updated_at = now();
  if new.id is distinct from old.id or new.host_player is distinct from old.host_player
     or new.initial_state is distinct from old.initial_state or new.scenario is distinct from old.scenario
     or new.created_at is distinct from old.created_at or new.abandon_after is distinct from old.abandon_after then
    raise exception 'match identity is immutable';
  end if;
  if new.guest_player is distinct from old.guest_player and not joining then
    raise exception 'guest_player is set once, by the guest joining';
  end if;
  -- The database can't judge a battle, so a result is only ever written by the side it goes against:
  -- a concession, or the loser's client confirming a winning turn it replayed. Nobody can claim a win.
  if new.status is distinct from old.status then
    if old.status not in ('open', 'active') then
      raise exception 'finished matches are final';
    elsif auth.uid() is null then
      null; -- server jobs (ib_expire_abandoned_matches)
    elsif not coalesce(joining
        or (old.status = 'open' and new.status = 'abandoned' and seat = 1)
        or (old.status = 'active' and new.status = their_win), false) then
      raise exception 'status change % -> % not allowed', old.status, new.status;
    end if;
  end if;
  -- turn_count / fingerprint / last_move_at belong to the activity triggers, not to clients.
  if current_setting('ib.turn_trigger', true) is distinct from 'on' and (
     new.turn_count is distinct from old.turn_count or new.fingerprint is distinct from old.fingerprint
     or new.last_move_at is distinct from old.last_move_at) then
    raise exception 'turn progress is maintained by the turn log';
  end if;
  return new;
end;
$$;

drop trigger if exists ib_matches_guard on public.ib_matches;
create trigger ib_matches_guard before update on public.ib_matches
  for each row execute function public.ib_matches_guard();

create or replace function public.ib_deployments_defaults()
returns trigger language plpgsql as $$
begin
  new.committed_at = now(); new.revealed_at = null;
  return new;
end;
$$;

drop trigger if exists ib_deployments_defaults on public.ib_deployments;
create trigger ib_deployments_defaults before insert on public.ib_deployments
  for each row execute function public.ib_deployments_defaults();

-- A commitment is write-once; a reveal is allowed once, and only after both sides committed.
-- The hash itself is checked by the opponent's client (verifyFormation), not here.
create or replace function public.ib_deployments_guard()
returns trigger language plpgsql as $$
begin
  if new.match_id is distinct from old.match_id or new.seat is distinct from old.seat
     or new.player is distinct from old.player or new.commit_hash is distinct from old.commit_hash
     or new.committed_at is distinct from old.committed_at then
    raise exception 'commitment is immutable';
  end if;
  if old.formation is not null then raise exception 'formation already revealed'; end if;
  if new.formation is null or new.salt is null then raise exception 'reveal needs formation and salt'; end if;
  new.revealed_at = now();
  if (select count(*) from public.ib_deployments d where d.match_id = new.match_id) < 2 then
    raise exception 'reveal only after both formations are committed';
  end if;
  return new;
end;
$$;

drop trigger if exists ib_deployments_guard on public.ib_deployments;
create trigger ib_deployments_guard before update on public.ib_deployments
  for each row execute function public.ib_deployments_guard();

-- Turns append strictly in order, only to an active match whose formations are both revealed.
create or replace function public.ib_turns_before_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  m public.ib_matches;
begin
  select * into m from public.ib_matches where id = new.match_id for update;
  if not found then raise exception 'no such match'; end if;
  if m.status <> 'active' then raise exception 'match is not in play'; end if;
  if new.turn_index <> m.turn_count then raise exception 'turn % expected, got %', m.turn_count, new.turn_index; end if;
  if (select count(*) from public.ib_deployments d where d.match_id = new.match_id and d.formation is not null) < 2 then
    raise exception 'both formations must be revealed first';
  end if;
  return new;
end;
$$;

drop trigger if exists ib_turns_before_insert on public.ib_turns;
create trigger ib_turns_before_insert before insert on public.ib_turns
  for each row execute function public.ib_turns_before_insert();

create or replace function public.ib_turns_after_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform set_config('ib.turn_trigger', 'on', true);
  update public.ib_matches
     set turn_count = new.turn_index + 1, fingerprint = new.fingerprint, last_move_at = now()
   where id = new.match_id;
  perform set_config('ib.turn_trigger', 'off', true);
  return new;
end;
$$;

drop trigger if exists ib_turns_after_insert on public.ib_turns;
create trigger ib_turns_after_insert after insert on public.ib_turns
  for each row execute function public.ib_turns_after_insert();

-- A deployment commit or reveal also counts as activity for the abandon clock.
create or replace function public.ib_touch_activity()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform set_config('ib.turn_trigger', 'on', true);
  update public.ib_matches set last_move_at = now() where id = new.match_id;
  perform set_config('ib.turn_trigger', 'off', true);
  return new;
end;
$$;

drop trigger if exists ib_deployments_touch on public.ib_deployments;
create trigger ib_deployments_touch after insert or update on public.ib_deployments
  for each row execute function public.ib_touch_activity();

-- ---------------------------------------------------------------------------
-- Abandon idle matches (hourly via pg_cron when enabled)
-- ---------------------------------------------------------------------------

create or replace function public.ib_expire_abandoned_matches()
returns integer language plpgsql security definer set search_path = public as $$
declare expired integer;
begin
  with done as (
    update public.ib_matches set status = 'abandoned'
     where status in ('open', 'active') and last_move_at < now() - abandon_after
    returning 1)
  select count(*) into expired from done;
  return expired;
end;
$$;

revoke execute on function public.ib_expire_abandoned_matches() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('ib-expire-abandoned-matches')
      where exists (select 1 from cron.job where jobname = 'ib-expire-abandoned-matches');
    perform cron.schedule('ib-expire-abandoned-matches', '17 * * * *',
      $cron$ select public.ib_expire_abandoned_matches(); $cron$);
  end if;
end $$;
