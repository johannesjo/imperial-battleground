-- Turn alerts: a push notification when an online battle (casual or ranked) starts waiting on a
-- player. See docs/turn-alerts.md.
--
-- A device registers its Firebase Cloud Messaging token for each Supabase user it plays as (the
-- casual guest session, the ranked Google session, or both). Triggers spot the moments a battle
-- starts waiting on someone and pass them to the ib-notify Edge Function through pg_net once the
-- transaction commits. An alert can never cost a move: without a registered device, pg_net or the
-- two Vault entries below the triggers do nothing, and any error in them is only logged.
--
-- One-time setup (SQL editor; the URL and secret stay out of Git):
--   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/ib-notify', 'ib_notify_url');
--   select vault.create_secret('<random secret>', 'ib_notify_secret');
-- and give ib-notify the same secret as IB_NOTIFY_SECRET.

create table if not exists public.ib_push_devices (
  player     uuid not null,
  token      text not null check (length(token) between 32 and 4096 and token ~ '^[A-Za-z0-9_:.-]+$'),
  updated_at timestamptz not null default now(),
  primary key (player, token)
);

-- Reached only through the functions below and the service role. Supabase grants new tables to the
-- API roles by default; take that back as well as denying every row.
alter table public.ib_push_devices enable row level security;
revoke all on public.ib_push_devices from anon, authenticated;
drop policy if exists ib_push_devices_no_client_access on public.ib_push_devices;
create policy ib_push_devices_no_client_access on public.ib_push_devices for all to anon, authenticated using (false) with check (false);

-- Register this device for the caller, or refresh it (the app does so on every start). A player
-- keeps their five most recently used devices.
create or replace function public.ib_push_register(p_token text)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'sign-in required' using errcode = '42501'; end if;
  insert into public.ib_push_devices(player, token) values (me, p_token)
    on conflict (player, token) do update set updated_at = now();
  delete from public.ib_push_devices d where d.player = me and d.token not in (
    select k.token from public.ib_push_devices k where k.player = me order by k.updated_at desc limit 5);
end $$;

-- Stop alerts for the caller on this device: alerts turned off, or signing out of ranked.
create or replace function public.ib_push_unregister(p_token text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign-in required' using errcode = '42501'; end if;
  delete from public.ib_push_devices where player = auth.uid() and token = p_token;
end $$;

revoke all on function public.ib_push_register(text), public.ib_push_unregister(text) from public, anon;
grant execute on function public.ib_push_register(text), public.ib_push_unregister(text) to authenticated;

-- A deleted ranked profile takes its devices along; its battles are gone too.
create or replace function ib_private.ib_ranked_profile_devices()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.ib_push_devices where player = old.player;
  return null;
end $$;

drop trigger if exists ib_ranked_profile_devices on public.ib_ranked_profiles;
create trigger ib_ranked_profile_devices after delete on public.ib_ranked_profiles
  for each row execute function ib_private.ib_ranked_profile_devices();

-- ---------------------------------------------------------------------------
-- Alerts
-- ---------------------------------------------------------------------------

-- Ask ib-notify to alert the player in `seat`. `kind` is joined, deploy, reveal, start or turn; the
-- function words the message. Owned by the migration role, which may read the Vault and call pg_net.
create or replace function ib_private.ib_turn_alert(m public.ib_matches, seat smallint, kind text)
returns void language plpgsql security definer set search_path = public as $$
declare
  recipient uuid := case seat when 1 then m.host_player when 2 then m.guest_player end;
  opponent text;
  url text;
  secret text;
begin
  -- Most players never turn alerts on, and AI commanders have no devices.
  if recipient is null or not exists (select 1 from public.ib_push_devices where player = recipient) then return; end if;
  select decrypted_secret into url from vault.decrypted_secrets where name = 'ib_notify_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'ib_notify_secret';
  if url is null or secret is null then return; end if;
  -- Ranked opponents have a verified Play Games name; casual ones may have named themselves (0012).
  if m.ranked then
    select display_name into opponent from public.ib_ranked_profiles
     where player = case seat when 1 then m.guest_player else m.host_player end;
  else
    opponent := case seat when 1 then m.guest_name else m.host_name end;
  end if;
  perform net.http_post(
    url := url,
    body := jsonb_build_object('player', recipient, 'match', m.id, 'kind', kind, 'ranked', m.ranked,
      'scenario', m.scenario, 'opponent', opponent),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || secret),
    -- A cold start, a Google token and the FCM sends can take a while; nothing here waits on it.
    timeout_milliseconds := 15000);
exception when others then
  raise warning 'turn alert for match % skipped: %', m.id, sqlerrm;
end $$;

-- These fire at commit (deferred), so they read the battle as the transaction left it: a ranked turn
-- that won the battle has finished it by then, and nobody is told it is their turn.

-- Someone took the free seat (a friend, a matchmaking opponent or an AI commander), so the host
-- deploys, unless they sealed while waiting (0011) and now wait for the guest; or a turn was
-- logged, so the other side moves.
create or replace function ib_private.ib_matches_turn_alert()
returns trigger language plpgsql security definer set search_path = public as $$
declare m public.ib_matches;
begin
  select * into m from public.ib_matches where id = new.id;
  if not found or m.status <> 'active' then return null; end if;
  if old.guest_player is null and new.guest_player is not null then
    if not exists (select 1 from public.ib_deployments where match_id = m.id and seat = 1) then
      perform ib_private.ib_turn_alert(m, 1::smallint, 'joined');
    end if;
  elsif new.turn_count > old.turn_count and m.turn_count = new.turn_count then
    perform ib_private.ib_turn_alert(m, (case when m.turn_count % 2 = 0 then 1 else 2 end)::smallint, 'turn');
  end if;
  return null;
exception when others then
  -- At commit, an error here would undo the move itself.
  raise warning 'turn alert for match % skipped: %', new.id, sqlerrm;
  return null;
end $$;

-- A formation was sealed or revealed. Sealing asks the opponent to deploy, or to reveal once both
-- are sealed. The last reveal starts the battle with the host (Blue) to move. An earlier reveal
-- reminds an opponent who sealed second and never revealed, as nothing has told them yet.
create or replace function ib_private.ib_deployments_turn_alert()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  m public.ib_matches;
  theirs public.ib_deployments;
  other smallint := 3 - new.seat;
begin
  select * into m from public.ib_matches where id = new.match_id;
  if not found or m.status <> 'active' then return null; end if;
  select * into theirs from public.ib_deployments where match_id = new.match_id and seat = other;
  if not found then
    if tg_op = 'INSERT' then perform ib_private.ib_turn_alert(m, other, 'deploy'); end if;
  elsif tg_op = 'INSERT' then
    if theirs.formation is null then perform ib_private.ib_turn_alert(m, other, 'reveal'); end if;
  elsif theirs.formation is not null then
    if new.seat = 2 and m.turn_count = 0 then perform ib_private.ib_turn_alert(m, 1::smallint, 'start'); end if;
  elsif theirs.committed_at > new.committed_at then
    perform ib_private.ib_turn_alert(m, other, 'reveal');
  end if;
  return null;
exception when others then
  -- At commit, an error here would undo the seal or reveal itself.
  raise warning 'turn alert for match % skipped: %', new.match_id, sqlerrm;
  return null;
end $$;

drop trigger if exists ib_matches_turn_alert on public.ib_matches;
create constraint trigger ib_matches_turn_alert after update on public.ib_matches
  deferrable initially deferred for each row
  when ((old.guest_player is null and new.guest_player is not null) or new.turn_count > old.turn_count)
  execute function ib_private.ib_matches_turn_alert();

drop trigger if exists ib_deployments_sealed_alert on public.ib_deployments;
create constraint trigger ib_deployments_sealed_alert after insert on public.ib_deployments
  deferrable initially deferred for each row
  execute function ib_private.ib_deployments_turn_alert();

drop trigger if exists ib_deployments_revealed_alert on public.ib_deployments;
create constraint trigger ib_deployments_revealed_alert after update on public.ib_deployments
  deferrable initially deferred for each row
  when (old.formation is null and new.formation is not null)
  execute function ib_private.ib_deployments_turn_alert();

-- Trigger functions are never called directly; PostgreSQL doesn't check EXECUTE when a trigger fires.
revoke all on function ib_private.ib_turn_alert(public.ib_matches, smallint, text), ib_private.ib_matches_turn_alert(),
  ib_private.ib_deployments_turn_alert(), ib_private.ib_ranked_profile_devices() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Forget devices unused for 60 days (daily via pg_cron when enabled). The app refreshes its
-- registration on every start, and every battle ends within weeks of its last move, so a device
-- idle this long has nothing left to be told. Firebase also reports uninstalled apps, which
-- ib-notify removes when it next sends to them.
-- ---------------------------------------------------------------------------

create or replace function public.ib_prune_push_devices()
returns integer language sql security definer set search_path = public as $$
  with gone as (delete from public.ib_push_devices where updated_at < now() - interval '60 days' returning 1)
  select count(*)::integer from gone;
$$;

revoke all on function public.ib_prune_push_devices() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('ib-prune-push-devices')
      where exists (select 1 from cron.job where jobname = 'ib-prune-push-devices');
    perform cron.schedule('ib-prune-push-devices', '43 3 * * *',
      $cron$ select public.ib_prune_push_devices(); $cron$);
  end if;
end $$;
