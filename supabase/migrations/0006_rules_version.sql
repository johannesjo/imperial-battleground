-- Rules versioning. Every match records the RULES_VERSION (src/types.ts) it began under, because a
-- rule change alters outcomes and fingerprints: an older match no longer verifies under newer rules.
-- Clients and the referee only continue matches on their own version. See docs/online-play.md.

-- The ranked referee stamps its own version through ib.rules_version (set by ib_ranked_mutate below);
-- casual clients write the column themselves. Matches made before versioning, and casual clients
-- that predate it, played version 1.
alter table public.ib_matches add column rules_version integer not null
  default coalesce(nullif(current_setting('ib.rules_version', true), '')::integer, 1) check (rules_version >= 1);

create function public.ib_matches_rules_immutable()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.rules_version is distinct from old.rules_version then raise exception 'match identity is immutable'; end if;
  return new;
end;
$$;
create trigger ib_matches_rules_immutable before update on public.ib_matches
  for each row execute function public.ib_matches_rules_immutable();

-- Casual join names the joining client's version. A seat taken by a client on other rules could
-- never be played, so refuse before joining; the message carries the match's version so the client
-- can tell the player whether to update. Participants always get their match back.
drop function public.ib_join_match(text);
create function public.ib_join_match(m_id text, rules integer)
returns setof public.ib_matches language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  if exists (select 1 from public.ib_matches where id = m_id and not ranked and status = 'open' and guest_player is null
             and host_player <> auth.uid() and rules_version is distinct from rules) then
    raise exception 'ib_rules_version %', (select rules_version from public.ib_matches where id = m_id);
  end if;
  return query update public.ib_matches set guest_player = auth.uid(), status = 'active'
    where id = m_id and status = 'open' and guest_player is null and host_player <> auth.uid()
    returning *;
  if not found then
    return query select * from public.ib_matches where id = m_id and auth.uid() in (host_player, guest_player);
  end if;
end;
$$;
revoke execute on function public.ib_join_match(text, integer) from public, anon;
grant execute on function public.ib_join_match(text, integer) to authenticated;

-- The newest rules version the referee has run under, for the idle sweep (one row).
create table ib_private.ranked_rules (only_row boolean primary key default true check (only_row), version integer not null check (version >= 1));
insert into ib_private.ranked_rules values (true, 1);

-- The referee passes its version as payload.rules (absent: 1). A ranked match on older rules can never
-- be finished, so any participant's request voids it: abandoned, no rating change. A match on newer
-- rules than this referee (a deployment in progress) is refused with a retryable error.
alter function public.ib_ranked_mutate(text, uuid, text, jsonb) rename to ib_ranked_mutate_current;
revoke all on function public.ib_ranked_mutate_current(text, uuid, text, jsonb) from public, anon, authenticated, service_role;
create function public.ib_ranked_mutate(op text, actor uuid, m_id text, payload jsonb)
returns public.ib_matches language plpgsql security definer set search_path = public as $$
declare rules integer := coalesce((payload->>'rules')::integer, 1); m public.ib_matches;
begin
  perform set_config('ib.ranked_write', 'on', true);
  perform set_config('ib.rules_version', rules::text, true);
  if rules > (select version from ib_private.ranked_rules) then update ib_private.ranked_rules set version = rules where version < rules; end if;
  -- Same lock as the core, taken first so voiding is serialized with the actor's other mutations.
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));
  if op = 'create' then
    -- Rooms on older rules can't be played, so they neither block the room limit nor get reused.
    update public.ib_matches set status = 'abandoned' where ranked and status in ('open', 'active')
      and actor in (host_player, guest_player) and rules_version < rules;
  else
    select * into m from public.ib_matches where id = m_id and ranked for update;
    if found and m.status in ('open', 'active') and m.rules_version <> rules
       and (actor in (m.host_player, m.guest_player) or (op = 'join' and m.status = 'open' and m.guest_player is null)) then
      if m.rules_version > rules then raise exception 'Ranked battles are being updated; try again shortly' using errcode = 'IBRUL'; end if;
      update public.ib_matches set status = 'abandoned' where id = m_id returning * into m;
      return m;
    end if;
  end if;
  return public.ib_ranked_mutate_current(op, actor, m_id, payload);
end;
$$;
revoke all on function public.ib_ranked_mutate(text, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.ib_ranked_mutate(text, uuid, text, jsonb) to service_role;

-- The idle sweep voids outdated ranked matches instead of awarding a timeout under rules nobody can play.
create or replace function public.ib_expire_abandoned_matches()
returns integer language plpgsql security definer set search_path = public as $$
declare m public.ib_matches; expired integer := 0; current_rules integer := (select version from ib_private.ranked_rules);
begin
  perform set_config('ib.ranked_write', 'on', true);
  for m in select * from public.ib_matches where status in ('open', 'active') and last_move_at < now() - abandon_after order by id for update loop
    if m.ranked and m.status = 'active' and m.rules_version >= current_rules
       and (select count(*) from public.ib_deployments where match_id = m.id and formation is not null) = 2 then
      perform public.ib_ranked_finish(m.id, (case when m.turn_count % 2 = 0 then 2 else 1 end)::smallint, 'timeout');
    else update public.ib_matches set status = 'abandoned' where id = m.id; end if;
    expired := expired + 1;
  end loop;
  return expired;
end;
$$;
revoke execute on function public.ib_expire_abandoned_matches() from public, anon, authenticated;
