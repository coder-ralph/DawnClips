-- Phase 16: comment photo reliability and photo post links. Run after schema-phase15.sql. Safe to run again.
--
--   1. check_comment_content() runs as its owner (SECURITY DEFINER). It is a deferred constraint trigger that reads
--      comment_media, a table signed-in users have no grants on. Deferred triggers run when the transaction commits, not
--      inside the SECURITY DEFINER function that queued them, so it must not depend on who the caller is. Behaviour is
--      unchanged: a comment may have no text only when it has an image.
--   2. list_notifications also returns the kind of the clip a notification is about ('video' or 'photo'), so a
--      notification opens /clip/<id> for a video and /post/<id> for a photo post directly. Same rows, one added field.
--   3. profile_activity's comments tab also returns the kind of the clip each comment is on, for the same reason.
--   4. public_index (the sitemap's source) also returns each clip's kind, so photo posts are listed under /post/<id>.
--
-- No table, column, policy or grant changes. Existing data is untouched.

create or replace function public.check_comment_content()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if char_length(new.content) = 0
     and not exists (select 1 from public.comment_media m where m.comment_id = new.id) then
    raise exception 'comment cannot be empty' using errcode = '23514';
  end if;
  return null;
end;
$$;

revoke all on function public.check_comment_content() from public;

create or replace function public.list_notifications(page_limit integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  lim integer := least(greatest(coalesce(page_limit, 30), 1), 50);
begin
  if viewer is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', n.id,
      'type', n.type,
      'reference_id', n.reference_id,
      'is_read', n.is_read,
      'created_at', n.created_at,
      'actor_id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url,
      'clip_kind', cl.kind
    ) order by n.created_at desc)
    from (
      select * from public.notifications
      where recipient_id = viewer
      order by created_at desc
      limit lim
    ) n
    left join public.profiles p on p.id = n.actor_id
    left join public.clips cl on cl.id = n.reference_id and n.type <> 'follow'
  ), '[]'::jsonb);
end;
$$;

create or replace function public.profile_activity(target uuid, tab text, page_limit integer default 12)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  owner boolean := viewer = target;
  settings public.profile_settings;
  lim integer := least(greatest(coalesce(page_limit, 12), 1), 24);
begin
  if tab not in ('highlights', 'liked', 'comments', 'following', 'followers') then
    raise exception 'invalid tab' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.profiles
    where id = target and deleted_at is null and deletion_status = 'active'
  ) then
    return '[]'::jsonb;
  end if;
  if viewer is not null and viewer <> target and public.users_are_blocked(viewer, target) then
    return '[]'::jsonb;
  end if;

  select * into settings from public.profile_settings where profile_id = target;
  if tab = 'highlights' and not owner and not coalesce(settings.show_highlights, true) then
    return '[]'::jsonb;
  end if;
  if tab = 'liked' and not owner and not coalesce(settings.show_likes, true) then
    return '[]'::jsonb;
  end if;
  if tab = 'comments' and not owner and not coalesce(settings.show_comments, true) then
    return '[]'::jsonb;
  end if;
  if tab = 'following' and not owner and not coalesce(settings.show_following, true) then
    return '[]'::jsonb;
  end if;
  if tab = 'followers' and not owner and not coalesce(settings.show_followers, true) then
    return '[]'::jsonb;
  end if;

  if tab = 'highlights' then
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'title', c.title, 'visibility', c.visibility, 'views_count', c.views_count, 'created_at', c.created_at
      ) order by c.created_at desc)
      from (
        select * from public.clips c
        where c.user_id = target
          and c.kind = 'video'
          and c.status = 'published'
          and (owner or (c.visibility = 'public' and (viewer is null or not public.users_are_blocked(viewer, c.user_id))))
        order by c.created_at desc
        limit lim
      ) c
    ), '[]'::jsonb);
  end if;

  if tab = 'liked' then
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'title', c.title, 'username', p.username, 'display_name', p.display_name, 'created_at', l.created_at
      ) order by l.created_at desc)
      from public.likes l
      join public.clips c on c.id = l.clip_id
      join public.profiles p on p.id = c.user_id
      where l.user_id = target
        and c.status = 'published'
        and (
          c.user_id = viewer
          or (c.visibility = 'public' and (viewer is null or not public.users_are_blocked(viewer, c.user_id)))
        )
      limit lim
    ), '[]'::jsonb);
  end if;

  if tab = 'comments' then
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'clip_id', c.clip_id, 'content', c.content, 'created_at', c.created_at, 'title', cl.title, 'kind', cl.kind
      ) order by c.created_at desc)
      from public.comments c
      join public.clips cl on cl.id = c.clip_id
      where c.user_id = target
        and c.deleted_at is null
        and cl.status = 'published'
        and (
          cl.user_id = viewer
          or (cl.visibility = 'public' and (viewer is null or not public.users_are_blocked(viewer, cl.user_id)))
        )
      limit lim
    ), '[]'::jsonb);
  end if;

  if tab = 'following' then
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_url', p.avatar_url
      ) order by p.username)
      from public.follows f
      join public.profiles p on p.id = f.following_id
      where f.follower_id = target
        and p.deleted_at is null
        and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
      limit lim
    ), '[]'::jsonb);
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_url', p.avatar_url
    ) order by p.username)
    from public.follows f
    join public.profiles p on p.id = f.follower_id
    where f.following_id = target
      and p.deleted_at is null
      and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
    limit lim
  ), '[]'::jsonb);
end;
$$;

create or replace function public.public_index()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'clips', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'updated_at', c.updated_at))
      from (
        select c.id, c.kind, c.updated_at
        from public.clips c
        join public.profiles p on p.id = c.user_id
        join public.profile_settings s on s.profile_id = p.id
        where c.status = 'published'
          and c.visibility = 'public'
          and p.deleted_at is null
          and p.deletion_status = 'active'
          and (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
        order by c.updated_at desc
        limit 5000
      ) c
    ), '[]'::jsonb),
    'profiles', coalesce((
      select jsonb_agg(jsonb_build_object('username', p.username, 'updated_at', p.updated_at))
      from (
        select username, updated_at
        from public.profiles
        where deleted_at is null and deletion_status = 'active'
        order by updated_at desc
        limit 5000
      ) p
    ), '[]'::jsonb)
  )
$$;
