-- Phase 25: optional timestamps on comments ("@ 0:05"), clicked to jump the video to that second.
-- Run after schema-phase24.sql, BEFORE deploying this version. Safe to run more than once.
--
--   comments.clip_seconds   new, nullable, whole seconds into the clip (0 to 86400). Every existing comment keeps null,
--                           which is "not timed": it shows no badge, exactly as before. Nothing is rewritten or deleted.
--   add_comment_at, add_comment_with_media_at
--                           new. They post a comment exactly like add_comment and add_comment_with_media (same checks,
--                           notifications, mentions and counts: they call them) and record the second. The two existing
--                           functions are NOT changed, so a comment without a timestamp is posted the way it always was,
--                           and running an older phase file again cannot make a call ambiguous.
--   list_comments           replaced with its phase 17 definition plus 'clip_seconds' on every comment (null when not timed).
--
-- A value outside 0 to 86400 is refused as an invalid comment.

alter table public.comments
  add column if not exists clip_seconds integer
  constraint comments_clip_seconds_range check (clip_seconds is null or clip_seconds between 0 and 86400);

-- The time is handed to the insert inside add_comment through a setting that lasts only for this transaction, so the
-- comment is written once, already timed (not inserted and then updated, which other open pages would see as two changes).
create or replace function public.apply_clip_seconds()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  raw text := nullif(current_setting('dawnclips.clip_seconds', true), '');
begin
  if raw is not null then
    new.clip_seconds := raw::integer;
  end if;
  return new;
end;
$$;

drop trigger if exists comments_apply_clip_seconds on public.comments;
create trigger comments_apply_clip_seconds
  before insert on public.comments
  for each row execute function public.apply_clip_seconds();

create or replace function public.add_comment_at(target uuid, parent uuid, body text, at_seconds integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  if at_seconds is null or at_seconds < 0 or at_seconds > 86400 then
    raise exception 'invalid comment' using errcode = '22023';
  end if;
  perform set_config('dawnclips.clip_seconds', at_seconds::text, true);
  result := public.add_comment(target, parent, body);
  perform set_config('dawnclips.clip_seconds', '', true);
  return result || jsonb_build_object('clip_seconds', at_seconds);
end;
$$;

create or replace function public.add_comment_with_media_at(target uuid, parent uuid, body text, media uuid, at_seconds integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  if at_seconds is null or at_seconds < 0 or at_seconds > 86400 then
    raise exception 'invalid comment' using errcode = '22023';
  end if;
  perform set_config('dawnclips.clip_seconds', at_seconds::text, true);
  result := public.add_comment_with_media(target, parent, body, media);
  perform set_config('dawnclips.clip_seconds', '', true);
  return result || jsonb_build_object('clip_seconds', at_seconds);
end;
$$;

create or replace function public.list_comments(target uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
begin
  if viewer is null then
    if not public.clip_is_visible(target, null, true) then
      return '[]'::jsonb;
    end if;
  elsif not exists (select 1 from public.clips where id = target and user_id = viewer)
    and not public.clip_is_visible(target, viewer, true) then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id,
      'parent_id', c.parent_id,
      'content', case when c.deleted_at is null or c.user_id = viewer then c.content else null end,
      'created_at', c.created_at,
      'updated_at', c.updated_at,
      'edited_at', c.edited_at,
      'clip_seconds', c.clip_seconds,
      'deleted', c.deleted_at is not null,
      'is_own', c.user_id = viewer,
      'user_id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url,
      'likes_count', (select count(*) from public.comment_likes l where l.comment_id = c.id),
      'liked', viewer is not null and exists (
        select 1 from public.comment_likes l where l.comment_id = c.id and l.user_id = viewer
      ),
      'media', (
        select jsonb_build_object('id', m.id, 'width', m.width, 'height', m.height, 'mime_type', m.mime_type)
        from public.comment_media m
        where m.comment_id = c.id and m.status = 'attached'
      )
    ) order by c.created_at)
    from public.comments c
    join public.profiles p on p.id = c.user_id
    join public.clips clip on clip.id = c.clip_id
    left join public.comments parent on parent.id = c.parent_id
    where c.clip_id = target
      and (c.deleted_at is null or c.user_id = viewer)
      and (
        c.user_id = viewer
        or exists (
          select 1 from public.profile_settings s
          where s.profile_id = c.user_id and s.show_comments
        )
        or exists (select 1 from public.clips cl where cl.id = target and cl.user_id = viewer)
      )
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and (
        c.user_id = viewer
        or not exists (
          select 1 from public.profile_controls r
          where r.kind = 'restrict' and r.target_id = c.user_id and r.owner_id in (clip.user_id, parent.user_id)
        )
        or exists (
          select 1 from public.profile_controls r
          where r.kind = 'restrict' and r.target_id = c.user_id and r.owner_id = viewer
        )
      )
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.add_comment_at(uuid, uuid, text, integer) from public;
grant execute on function public.add_comment_at(uuid, uuid, text, integer) to authenticated;
revoke all on function public.add_comment_with_media_at(uuid, uuid, text, uuid, integer) from public;
grant execute on function public.add_comment_with_media_at(uuid, uuid, text, uuid, integer) to authenticated;
revoke all on function public.list_comments(uuid) from public;
grant execute on function public.list_comments(uuid) to anon, authenticated;
