-- Opponent names and pictures. Additive; safe to re-run.
--
-- Casual matches: each side writes its own name, and its Google profile picture when it has one,
-- onto the match. Players stay anonymous otherwise, and only their opponent can read the match row.
-- Ranked: the Play Games avatar is kept on the profile and shown on its public card.

-- Pictures are only ever Google profile-image hosts (lh3.googleusercontent.com and the like), so a
-- match can't make the opponent's device load an arbitrary address. Names carry no control or
-- text-direction characters, which would reverse them on the opponent's board.
create or replace function public.ib_valid_avatar(url text)
returns boolean language sql immutable set search_path = public as $$
  select url is null or (char_length(url) <= 600
    and url ~ '^https://lh[0-9]+\.(googleusercontent|ggpht)\.com/[^[:space:][:cntrl:]"''<>\\]+$')
$$;
create or replace function public.ib_valid_player_name(name text)
returns boolean language sql immutable set search_path = public as $$
  select name is null or (char_length(name) between 1 and 40 and name ~ '^[^[:space:]].*[^[:space:]]$|^[^[:space:]]$' and name !~ '[[:cntrl:]\u200e\u200f\u202a-\u202e\u2066-\u2069]')
$$;

alter table public.ib_matches
  add column if not exists host_name text, add column if not exists host_avatar text,
  add column if not exists guest_name text, add column if not exists guest_avatar text;
alter table public.ib_matches drop constraint if exists ib_matches_identity_check;
alter table public.ib_matches add constraint ib_matches_identity_check check (
  public.ib_valid_player_name(host_name) and public.ib_valid_player_name(guest_name)
  and public.ib_valid_avatar(host_avatar) and public.ib_valid_avatar(guest_avatar));

-- A player names only their own seat. The guest's seat is empty at creation, so it starts unnamed.
create or replace function public.ib_matches_identity_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is null then return new; end if; -- server jobs and the ranked referee
  if tg_op = 'INSERT' then
    new.guest_name = null; new.guest_avatar = null;
    return new;
  end if;
  if (new.host_name, new.host_avatar, new.guest_name, new.guest_avatar) is distinct from (old.host_name, old.host_avatar, old.guest_name, old.guest_avatar)
     and old.status not in ('open', 'active') then
    raise exception 'names are final once the battle is over';
  end if;
  if (new.host_name is distinct from old.host_name or new.host_avatar is distinct from old.host_avatar)
     and auth.uid() is distinct from old.host_player then
    raise exception 'only the host names the host';
  end if;
  if (new.guest_name is distinct from old.guest_name or new.guest_avatar is distinct from old.guest_avatar)
     and auth.uid() is distinct from coalesce(old.guest_player, new.guest_player) then
    raise exception 'only the guest names the guest';
  end if;
  return new;
end;
$$;

drop trigger if exists ib_matches_identity_guard on public.ib_matches;
create trigger ib_matches_identity_guard before insert or update on public.ib_matches
  for each row execute function public.ib_matches_identity_guard();

-- Ranked: Play Games avatars, written by the Edge Function when a player signs in.
alter table public.ib_ranked_profiles add column if not exists avatar_url text;
alter table public.ib_ranked_profiles drop constraint if exists ib_ranked_profiles_avatar_check;
alter table public.ib_ranked_profiles add constraint ib_ranked_profiles_avatar_check check (public.ib_valid_avatar(avatar_url));

-- As in 0009, plus `avatar_url`.
create or replace function public.ib_ranked_card(p public.ib_ranked_profiles, viewer uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('display_name', p.display_name, 'avatar_url', p.avatar_url, 'rating', p.rating, 'games', p.games, 'wins', p.wins,
    'losses', p.losses, 'peak_rating', p.peak_rating, 'provisional', p.games < 10, 'you', p.player = viewer,
    'bot', exists (select 1 from public.ib_ranked_bots b where b.player = p.player),
    'rank', case when p.games > 0 and not exists (select 1 from public.ib_ranked_bots b where b.player = p.player)
      then 1 + (select count(*) from public.ib_ranked_profiles o where o.games > 0 and o.rating > p.rating
                and not exists (select 1 from public.ib_ranked_bots b where b.player = o.player)) end)
$$;
revoke all on function public.ib_ranked_card(public.ib_ranked_profiles, uuid) from public, anon, authenticated;
