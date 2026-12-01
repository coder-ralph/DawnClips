-- Phase 23: the Comments tab on a profile (likes, replies and the post or clip each comment is on).
-- Run after schema-phase22.sql. Safe to run more than once. No table is changed and no row is changed or deleted.
--
--   profile_activity, the comments tab only, now returns for each comment: likes_count, replies_count, the owner of the
--   post or clip (clip_user_id, clip_username, clip_display_name), its description and date (clip_description,
--   clip_created_at), and its thumbnail (thumbnail_url for a video, cover for a photo post). The first six keys
--   (id, clip_id, content, created_at, title, kind) are unchanged, so nothing that read them is affected. The tab used to
--   return every comment the person ever wrote (the old "limit" had no effect on an aggregate); it now returns the
--   newest 100. Who may see which comment is unchanged. Every other tab is unchanged. Same name and arguments, so the
--   existing grants stay in place.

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
    -- The newest 100 comments, each with what the redesigned Comments tab shows: likes and replies (counted with the
    -- same rules as list_comments, so a hidden or blocked reply is never counted), and the post or clip it is on
    -- (its owner, description, date, thumbnail or photo cover).
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id,
        'clip_id', r.clip_id,
        'content', r.content,
        'created_at', r.created_at,
        'title', r.title,
        'kind', r.kind,
        'likes_count', r.likes_count,
        'replies_count', r.replies_count,
        'clip_user_id', r.clip_user_id,
        'clip_username', r.clip_username,
        'clip_display_name', r.clip_display_name,
        'clip_description', r.clip_description,
        'clip_created_at', r.clip_created_at,
        'thumbnail_url', r.thumbnail_url,
        'cover', r.cover
      ) order by r.created_at desc)
      from (
        select
          c.id, c.clip_id, c.content, c.created_at, cl.title, cl.kind,
          (select count(*) from public.comment_likes l where l.comment_id = c.id) as likes_count,
          (
            select count(*) from public.comments rep
            where rep.parent_id = c.id
              and rep.deleted_at is null
              and (viewer is null or not public.users_are_blocked(rep.user_id, viewer))
              and (
                rep.user_id = viewer
                or exists (select 1 from public.profile_settings s where s.profile_id = rep.user_id and s.show_comments)
                or cl.user_id = viewer
              )
              and (
                rep.user_id = viewer
                or not exists (
                  select 1 from public.profile_controls pc
                  where pc.kind = 'restrict' and pc.target_id = rep.user_id and pc.owner_id in (cl.user_id, c.user_id)
                )
                or exists (
                  select 1 from public.profile_controls pc
                  where pc.kind = 'restrict' and pc.target_id = rep.user_id and pc.owner_id = viewer
                )
              )
          ) as replies_count,
          cl.user_id as clip_user_id,
          op.username as clip_username,
          op.display_name as clip_display_name,
          cl.description as clip_description,
          cl.created_at as clip_created_at,
          case when cl.kind = 'video' then cl.thumbnail_url else null end as thumbnail_url,
          case when cl.kind = 'photo' then public.clip_cover_json(cl.id) else null end as cover
        from public.comments c
        join public.clips cl on cl.id = c.clip_id
        join public.profiles op on op.id = cl.user_id
        where c.user_id = target
          and c.deleted_at is null
          and cl.status = 'published'
          and (
            cl.user_id = viewer
            or (cl.visibility = 'public' and (viewer is null or not public.users_are_blocked(viewer, cl.user_id)))
          )
        order by c.created_at desc
        limit 100
      ) r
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
