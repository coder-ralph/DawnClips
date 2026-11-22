-- DawnClips Phase 17: edit photo-post captions, "Edited" on comments, a 500-character post limit, and safer reports.
--
-- 1. edit_clip (replaced): now serves both kinds. A VIDEO behaves as before (first line required, 15-minute window). A
--    PHOTO POST can have its caption and tags edited at any time, and the caption may be empty. The function changes only
--    title, description, hero_tags and edited_at: post_media (the images and their order), visibility, owner and
--    published_at are never touched, so the post keeps its place and its date. Only the owner of a published post can
--    call it. The text limit is now 500 characters in total for both kinds (first line + line break + details); a clip
--    that was saved earlier with a longer text keeps it and can be read in full, but a new edit must fit the limit.
-- 2. comments.edited_at (new column) and edit_comment (replaced): the comment is marked edited only when its text really
--    changes. list_comments (replaced) returns edited_at, so a comment or reply shows "Edited".
-- 3. report_content (new) and reports insert: a report is now created through this function, which refuses a report of
--    your own clip, comment or profile, refuses a target that does not exist or that the reporter cannot see, and does
--    not create a second open report of the same target by the same person. Direct inserts into public.reports are
--    revoked from signed-in users, so the function cannot be bypassed from the browser. Existing reports are unchanged.
--
-- Run it in the Supabase SQL editor BEFORE deploying the code that uses it, after schema-phase16.sql. Safe to run more
-- than once. No existing row is changed or deleted.

-- ---------------------------------------------------------------------------
-- 1. edit_clip
-- ---------------------------------------------------------------------------

create or replace function public.edit_clip(target uuid, new_title text, new_description text, new_tags text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  clip public.clips;
  clean_title text := btrim(coalesce(new_title, ''));
  clean_description text := btrim(coalesce(new_description, ''));
  clean_tags text[] := coalesce(new_tags, '{}');
  tag text;
  changed boolean;
  text_length integer;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  -- The first line is at most 120 characters; the whole text (first line, a line break, details) at most 500. Whether the
  -- first line may be empty depends on the kind, so that check comes after the clip is read.
  text_length := char_length(clean_title) + (case when clean_description = '' then 0 else 1 + char_length(clean_description) end);
  if char_length(clean_title) > 120 or text_length > 500 then
    raise exception 'invalid clip' using errcode = '22023';
  end if;
  if coalesce(array_length(clean_tags, 1), 0) > 5 then
    raise exception 'invalid clip' using errcode = '22023';
  end if;
  foreach tag in array clean_tags loop
    if tag !~ '^[a-z0-9-]{1,40}$' then
      raise exception 'invalid clip' using errcode = '22023';
    end if;
  end loop;

  select * into clip from public.clips where id = target and user_id = viewer for update;
  if not found or clip.status <> 'published' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if clip.kind = 'photo' then
    -- A photo post's caption can be edited at any time (it may be empty). Only the text and tags change here: the
    -- images, their order, the visibility, the owner and the publication date are never touched by this function.
    null;
  else
    if clean_title = '' then
      raise exception 'invalid clip' using errcode = '22023';
    end if;
    if now() > coalesce(clip.published_at, clip.created_at) + interval '15 minutes' then
      raise exception 'edit window closed' using errcode = '42501';
    end if;
  end if;

  changed := clip.title is distinct from clean_title
    or clip.description is distinct from clean_description
    or clip.hero_tags is distinct from clean_tags;

  if changed then
    update public.clips
    set title = clean_title,
        description = clean_description,
        hero_tags = clean_tags,
        edited_at = now()
    where id = target
    returning * into clip;
  end if;

  return jsonb_build_object(
    'id', clip.id,
    'title', clip.title,
    'description', clip.description,
    'hero_tags', clip.hero_tags,
    'edited_at', clip.edited_at,
    'editable_until', case when clip.kind = 'photo' then null else coalesce(clip.published_at, clip.created_at) + interval '15 minutes' end
  );
end;
$$;

revoke all on function public.edit_clip(uuid, text, text, text[]) from public;
grant execute on function public.edit_clip(uuid, text, text, text[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. comments.edited_at, edit_comment, list_comments
-- ---------------------------------------------------------------------------

alter table public.comments add column if not exists edited_at timestamptz;

create or replace function public.edit_comment(target uuid, body text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  clean text := public.clean_comment(body);
  updated public.comments;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if clean is null or char_length(clean) > 500 then
    raise exception 'invalid comment' using errcode = '22023';
  end if;

  -- edited_at is set only when the text really changes, so saving without a change does not mark the comment Edited.
  update public.comments
  set content = clean,
      edited_at = case when content is distinct from clean then now() else edited_at end
  where id = target and user_id = viewer and deleted_at is null
  returning * into updated;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return jsonb_build_object('id', updated.id, 'content', updated.content, 'updated_at', updated.updated_at, 'edited_at', updated.edited_at);
end;
$$;

revoke all on function public.edit_comment(uuid, text) from public;
grant execute on function public.edit_comment(uuid, text) to authenticated;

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

revoke all on function public.list_comments(uuid) from public;
grant execute on function public.list_comments(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. report_content
-- ---------------------------------------------------------------------------

create or replace function public.report_content(
  target_kind text,
  target uuid,
  report_reason text,
  report_details text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  details text := btrim(coalesce(report_details, ''));
  owner uuid;
  on_clip uuid;
  existing uuid;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if target_kind not in ('clip', 'comment', 'profile')
    or report_reason not in ('spam', 'harassment', 'hate', 'violence', 'sexual', 'copyright', 'other')
    or char_length(details) > 1000 then
    raise exception 'invalid report' using errcode = '22023';
  end if;

  if target_kind = 'clip' then
    select c.user_id, c.id into owner, on_clip from public.clips c where c.id = target and c.status = 'published';
  elsif target_kind = 'comment' then
    select c.user_id, c.clip_id into owner, on_clip from public.comments c where c.id = target and c.deleted_at is null;
  else
    select p.id into owner from public.profiles p where p.id = target;
  end if;

  if owner is null then
    raise exception 'report target' using errcode = '42501';
  end if;
  if owner = viewer then
    raise exception 'self report' using errcode = '42501';
  end if;
  -- Something the reporter cannot see (private, blocked, hidden by a privacy switch) cannot be reported by id.
  if on_clip is not null and not public.clip_is_visible(on_clip, viewer, true) then
    raise exception 'report target' using errcode = '42501';
  end if;
  if target_kind = 'profile' and public.users_are_blocked(owner, viewer) then
    raise exception 'report target' using errcode = '42501';
  end if;

  select r.id into existing
  from public.reports r
  where r.reporter_id = viewer and r.target_type = target_kind and r.target_id = target and r.status in ('open', 'reviewing')
  limit 1;
  if existing is not null then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;

  insert into public.reports (reporter_id, target_type, target_id, reason, description)
  values (viewer, target_kind, target, report_reason, details);
  return jsonb_build_object('ok', true, 'duplicate', false);
end;
$$;

revoke all on function public.report_content(text, uuid, text, text) from public;
revoke all on function public.report_content(text, uuid, text, text) from anon;
grant execute on function public.report_content(text, uuid, text, text) to authenticated;

-- The function above is now the only way to file a report.
revoke insert on public.reports from authenticated;
