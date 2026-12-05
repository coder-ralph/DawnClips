-- Phase 24: "Players to follow" (4 in the Home and Explore right-hand rails) and "Discover players" (up to 30, /explore/players).
-- Run after schema-phase23.sql, BEFORE deploying this version (the rail calls suggest_profiles). Safe to run more than
-- once. No table is changed and no row is changed or deleted: one new function, read only.
--
--   suggest_profiles(page_limit) returns up to page_limit (default 4, at most 30) people the signed-in person may want to
--   follow, as a jsonb array of { id, username, display_name, avatar_url, reason, via_name }. It works for people who have
--   not published anything yet (before this, a new account was only reachable by search, a mention or a direct link, since
--   "Popular creators" counts clips from the last 7 days).
--
--   Who is left out: the viewer, everyone the viewer already follows, deleted or being-deleted accounts, anyone either side
--   has blocked, and anyone the viewer muted or restricted. Signed out gets an empty list. Only what a public profile
--   already shows is returned (name, username, avatar), plus the display name of one person the viewer follows who follows
--   them (via_name), never a count or an id of anybody else.
--
--   Order: people who follow the viewer first, then people followed by people the viewer follows (the more, the higher),
--   then accounts that joined in the last 14 days, then accounts that have something public. Ties are broken by a hash of
--   (viewer, person, today), so the same four are shown all day and the list rotates daily instead of being fixed forever.
--
--   reason is one of: follows_you, followed_by (via_name says who), new, suggested.
--
--   The candidate pool is bounded (the 100 newest accounts, up to 100 followers of the viewer, up to 200 people followed by
--   the viewer's follows) so the cost does not grow with the number of accounts.

create or replace function public.suggest_profiles(page_limit integer default 4)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  lim integer := least(greatest(coalesce(page_limit, 4), 1), 30);
begin
  if viewer is null then
    return '[]'::jsonb;
  end if;

  return coalesce((
    with mine as (
      select following_id from public.follows where follower_id = viewer
    ),
    pool as (
      (select p.id from public.profiles p
        where p.deleted_at is null and p.deletion_status = 'active' and p.id <> viewer
        order by p.created_at desc limit 100)
      union
      (select f.follower_id from public.follows f where f.following_id = viewer limit 100)
      union
      (select f.following_id from public.follows f
        where f.follower_id in (select following_id from mine) limit 200)
    ),
    scored as (
      select
        p.id, p.username, p.display_name, p.avatar_url,
        exists (
          select 1 from public.follows f where f.follower_id = p.id and f.following_id = viewer
        ) as follows_you,
        (
          select count(*) from public.follows f
          join mine m on m.following_id = f.follower_id
          where f.following_id = p.id
        ) as via_count,
        (
          select vp.display_name from public.follows f
          join mine m on m.following_id = f.follower_id
          join public.profiles vp on vp.id = f.follower_id
          where f.following_id = p.id and vp.deleted_at is null and vp.deletion_status = 'active'
          order by f.created_at desc
          limit 1
        ) as via_name,
        p.created_at > now() - interval '14 days' as is_new,
        exists (
          select 1 from public.clips c
          where c.user_id = p.id and c.status = 'published' and c.visibility = 'public'
        ) as has_posts
      from pool
      join public.profiles p on p.id = pool.id
      where p.deleted_at is null
        and p.deletion_status = 'active'
        and p.id <> viewer
        and not exists (select 1 from mine where mine.following_id = p.id)
        and not public.users_are_blocked(viewer, p.id)
        and not exists (
          select 1 from public.profile_controls pc
          where pc.owner_id = viewer and pc.target_id = p.id and pc.kind in ('mute', 'restrict')
        )
    ),
    ranked as (
      select s.*,
        (case when s.follows_you then 4 else 0 end)
          + least(s.via_count, 3) * 2
          + (case when s.is_new then 2 else 0 end)
          + (case when s.has_posts then 1 else 0 end) as score
      from scored s
      order by score desc, md5(viewer::text || s.id::text || current_date::text)
      limit lim
    )
    select jsonb_agg(jsonb_build_object(
      'id', r.id,
      'username', r.username,
      'display_name', r.display_name,
      'avatar_url', r.avatar_url,
      'reason', case
        when r.follows_you then 'follows_you'
        when r.via_count > 0 then 'followed_by'
        when r.is_new then 'new'
        else 'suggested'
      end,
      'via_name', case when r.via_count > 0 and not r.follows_you then r.via_name else null end
    ) order by r.score desc, md5(viewer::text || r.id::text || current_date::text))
    from ranked r
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.suggest_profiles(integer) from public;
grant execute on function public.suggest_profiles(integer) to authenticated;
