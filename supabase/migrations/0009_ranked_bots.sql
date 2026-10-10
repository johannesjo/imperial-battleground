-- AI commanders for ranked matchmaking. When a battle has searched for a minute without a human
-- joining, an AI commander takes the guest seat (Red). The ib-ranked Edge Function plays its
-- deployment and turns through the same referee as everyone else, and the battle is rated.
-- AI commanders are named "(AI)", carry `bot: true` on their cards and stay off the ladder.
-- To retire them: update public.ib_ranked_bots set enabled = false; battles they already joined
-- are still played to the end.

create table public.ib_ranked_bots (
  player uuid primary key references public.ib_ranked_profiles(player) on delete cascade,
  difficulty text not null check (difficulty in ('recruit','veteran')),
  enabled boolean not null default true
);
alter table public.ib_ranked_bots enable row level security;
revoke all on public.ib_ranked_bots from anon, authenticated;
create policy ib_ranked_bots_no_client_access on public.ib_ranked_bots for all to anon, authenticated using (false) with check (false);

-- Not Supabase users: no session can ever act as them. The pgs ids cannot be real Play Games ids.
insert into public.ib_ranked_profiles(player, pgs_player_id, display_name, rating, peak_rating) values
  ('00000000-0000-4000-8000-00000000a101', 'ai:recruit', 'Drillmaster (AI)', 1100, 1100),
  ('00000000-0000-4000-8000-00000000a102', 'ai:veteran', 'Old Guard (AI)', 1300, 1300);
insert into public.ib_ranked_bots(player, difficulty) values
  ('00000000-0000-4000-8000-00000000a101', 'recruit'),
  ('00000000-0000-4000-8000-00000000a102', 'veteran');

-- As in 0003, plus `bot`. Ranks count human players only; AI commanders have none.
create or replace function public.ib_ranked_card(p public.ib_ranked_profiles, viewer uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('display_name', p.display_name, 'rating', p.rating, 'games', p.games, 'wins', p.wins,
    'losses', p.losses, 'peak_rating', p.peak_rating, 'provisional', p.games < 10, 'you', p.player = viewer,
    'bot', exists (select 1 from public.ib_ranked_bots b where b.player = p.player),
    'rank', case when p.games > 0 and not exists (select 1 from public.ib_ranked_bots b where b.player = p.player)
      then 1 + (select count(*) from public.ib_ranked_profiles o where o.games > 0 and o.rating > p.rating
                and not exists (select 1 from public.ib_ranked_bots b where b.player = o.player)) end)
$$;

-- As in 0003, without AI commanders.
create or replace function public.ib_ranked_leaderboard(actor uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with ladder as (
    select p, row_number() over (order by p.rating desc, p.wins desc, p.display_name, p.player) pos
    from public.ib_ranked_profiles p where p.games > 0 and not exists (select 1 from public.ib_ranked_bots b where b.player = p.player))
  select jsonb_build_object(
    'players', coalesce((select jsonb_agg(public.ib_ranked_card(p, actor) order by pos) from ladder where pos <= 100), '[]'::jsonb),
    -- The viewer's own card, so players outside the top 100 still see where they stand.
    'you', (select public.ib_ranked_card(p, actor) from public.ib_ranked_profiles p where p.player = actor))
$$;

-- Seat an AI commander in every matchmaking battle that has waited at least `wait` for a human:
-- the enabled one rated closest to the host. A player has at most three unfinished battles against
-- AI commanders at once; beyond that their battle keeps waiting for a human. Returns how many were seated.
create function public.ib_ranked_assign_bots(wait interval default interval '1 minute')
returns integer language plpgsql security definer set search_path = public as $$
declare m public.ib_matches; bot uuid; seated integer := 0;
begin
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
revoke all on function public.ib_ranked_assign_bots(interval) from public, anon, authenticated;
grant execute on function public.ib_ranked_assign_bots(interval) to service_role;

-- Seat AI commanders every minute. Without pg_cron, the Edge Function seats them when players
-- open their ranked overview.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('ib-ranked-assign-bots') where exists (select 1 from cron.job where jobname = 'ib-ranked-assign-bots');
    perform cron.schedule('ib-ranked-assign-bots', '* * * * *', $cron$ select public.ib_ranked_assign_bots(); $cron$);
  end if;
end $$;
