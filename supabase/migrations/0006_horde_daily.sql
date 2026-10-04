-- Daily Horde runs: everyone plays the same seeded run each UTC day, and their first finished run of
-- the day goes on that day's leaderboard. Scores are reported by the client and not replayed by a
-- referee, so the checks below only keep entries well-formed; the board is a friendly one.
--
-- Players are anonymous (the casual guest session). Display names are generated here from the
-- player id, so no free text ever reaches the public board.

create table if not exists public.ib_horde_daily (
  day        date not null,
  player     uuid not null,
  commander  text not null check (commander in ('drillmaster','cavalry','gunner','levy','guard')),
  waves      smallint not null check (waves between 0 and 10),
  lost       smallint not null check (lost between 0 and 500),
  created_at timestamptz not null default now(),
  primary key (day, player)
);

-- No extra index: the primary key finds a day's rows, and the board reads all of them anyway (to
-- number them and find the caller's place).

-- Reached only through the functions below. Supabase grants new tables to the API roles by default;
-- take that back as well as denying every row.
alter table public.ib_horde_daily enable row level security;
revoke all on public.ib_horde_daily from anon, authenticated;
drop policy if exists ib_horde_daily_no_client_access on public.ib_horde_daily;
create policy ib_horde_daily_no_client_access on public.ib_horde_daily for all to anon, authenticated using (false) with check (false);

-- A stable soldierly name from the player id, e.g. "Captain Iron Hawk". Not unique (1,152 names) and
-- not reversible to the id; ib_private is not exposed, so only the board function calls it.
create or replace function ib_private.ib_horde_name(p uuid)
returns text language sql immutable set search_path = public as $$
  select (array['Corporal','Sergeant','Lieutenant','Captain','Major','Colonel','General','Marshal'])[1 + get_byte(h, 0) % 8]
    || ' ' || (array['Iron','Grey','Bold','Swift','Silent','Red','Golden','Steady','Black','Brave','Stern','Old'])[1 + get_byte(h, 1) % 12]
    || ' ' || (array['Hawk','Wolf','Lion','Bear','Fox','Eagle','Stag','Falcon','Boar','Raven','Hound','Badger'])[1 + get_byte(h, 2) % 12]
  from (select decode(md5(p::text), 'hex') as h) digest;
$$;

-- Record the caller's run for a day. Only the first finished run counts; later calls change nothing.
-- The day must be today in UTC, give or take one day for runs that cross midnight or a slow clock.
create or replace function public.ib_horde_daily_submit(p_day date, p_commander text, p_waves int, p_lost int)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  inserted int;
begin
  if me is null then raise exception 'sign-in required' using errcode = '42501'; end if;
  if p_day not between (now() at time zone 'utc')::date - 1 and (now() at time zone 'utc')::date + 1 then
    raise exception 'not a current day' using errcode = '22023';
  end if;
  insert into public.ib_horde_daily(day, player, commander, waves, lost)
    values (p_day, me, p_commander, p_waves, p_lost)
    on conflict (day, player) do nothing;
  get diagnostics inserted = row_count;
  return inserted = 1;
end $$;

-- The day's top runs (at most 100), plus the caller's own run and place when it is further down.
-- Player ids never leave the function: rows carry a generated name and a `mine` flag instead.
create or replace function public.ib_horde_daily_board(p_day date, p_limit int default 20)
returns table(place bigint, name text, commander text, waves smallint, lost smallint, mine boolean)
language sql stable security definer set search_path = public as $$
  with ranked as (
    select row_number() over (order by d.waves desc, d.lost, d.created_at, d.player) as place,
      d.player, d.commander, d.waves, d.lost, coalesce(d.player = auth.uid(), false) as mine
    from public.ib_horde_daily d where d.day = p_day
  )
  select r.place, ib_private.ib_horde_name(r.player), r.commander, r.waves, r.lost, r.mine
  from ranked r where r.place <= least(greatest(coalesce(p_limit, 20), 1), 100) or r.mine order by r.place;
$$;

revoke all on function ib_private.ib_horde_name(uuid) from public, anon, authenticated;
revoke all on function public.ib_horde_daily_submit(date, text, int, int) from public, anon;
revoke all on function public.ib_horde_daily_board(date, int) from public;
grant execute on function public.ib_horde_daily_submit(date, text, int, int) to authenticated;
grant execute on function public.ib_horde_daily_board(date, int) to anon, authenticated;
