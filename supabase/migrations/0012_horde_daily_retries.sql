-- Daily March: count the waves a board run fought again (a retry after defeat, or a battle resumed
-- after it had begun), show them on the board, and rank fewer retries first among runs that cleared
-- the same number of waves. Clients from before this migration keep calling the four-argument
-- submit, which cannot report retries: those runs keep retries null and rank after counted runs
-- with the same waves, so an old app never outranks an honest count.

alter table public.ib_horde_daily add column if not exists retries smallint;
alter table public.ib_horde_daily drop constraint if exists ib_horde_daily_retries_check;
alter table public.ib_horde_daily add constraint ib_horde_daily_retries_check check (retries between 0 and 1000);

-- Same rules as the four-argument version in 0006, plus the retries.
create or replace function public.ib_horde_daily_submit(p_day date, p_commander text, p_waves int, p_lost int, p_retries int)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  inserted int;
begin
  if me is null then raise exception 'sign-in required' using errcode = '42501'; end if;
  if p_day not between (now() at time zone 'utc')::date - 1 and (now() at time zone 'utc')::date + 1 then
    raise exception 'not a current day' using errcode = '22023';
  end if;
  insert into public.ib_horde_daily(day, player, commander, waves, lost, retries)
    values (p_day, me, p_commander, p_waves, p_lost, p_retries)
    on conflict (day, player) do nothing;
  get diagnostics inserted = row_count;
  return inserted = 1;
end $$;

-- The board gains a retries column, so its return type changes and it is created anew.
drop function if exists public.ib_horde_daily_board(date, int);
create function public.ib_horde_daily_board(p_day date, p_limit int default 20)
returns table(place bigint, name text, commander text, waves smallint, lost smallint, retries smallint, mine boolean)
language sql stable security definer set search_path = public as $$
  with ranked as (
    select row_number() over (order by d.waves desc, d.retries nulls last, d.lost, d.created_at, d.player) as place,
      d.player, d.commander, d.waves, d.lost, d.retries, coalesce(d.player = auth.uid(), false) as mine
    from public.ib_horde_daily d where d.day = p_day
  )
  select r.place, ib_private.ib_horde_name(r.player), r.commander, r.waves, r.lost, r.retries, r.mine
  from ranked r where r.place <= least(greatest(coalesce(p_limit, 20), 1), 100) or r.mine order by r.place;
$$;

revoke all on function public.ib_horde_daily_submit(date, text, int, int, int) from public, anon;
revoke all on function public.ib_horde_daily_board(date, int) from public;
grant execute on function public.ib_horde_daily_submit(date, text, int, int, int) to authenticated;
grant execute on function public.ib_horde_daily_board(date, int) to anon, authenticated;
