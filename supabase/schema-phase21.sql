-- Phase 21: @mentions in posts and comments, "mentioned you" notifications, and separate Title / Description limits.
-- Run after schema-phase20.sql. Safe to run more than once. One table is added; no existing row is changed or deleted.
--
--   1. A post (clip or photo post) now has a Title (up to 90 characters) and a Description (up to 500 characters), each
--      counted on its own. Until now the two shared one 500-character limit. edit_clip enforces the new limits, but a post
--      saved earlier with a longer title (up to 120) or a longer description keeps it: an edit may leave an over-long
--      field exactly as it is, it just cannot make it longer or change it to another over-long text.
--   2. Mentions. A mention is the text "@username" in a post's description or in a comment. The text stays exactly as the
--      person typed it (so it reads naturally everywhere, including browser notifications); the pages turn "@username"
--      into a profile link only when that username belongs to a real, visible account.
--        extract_mention_handles(text)   the distinct usernames in a text (lower case). "@" must start the text or follow
--                                        a character that cannot be part of a name or an address, so an e-mail address
--                                        (name@host.com) and "@@name" are not mentions. 3-20 letters, digits or "_".
--        content_mentions                one row per (post or comment, mentioned person), written only by the functions
--                                        below. It is what makes a notification go out once: the same person mentioned
--                                        five times in one text, or in a text that is edited again and again, is told once.
--                                        Server only (no policy, no grant for anon or authenticated); rows go with the
--                                        post, comment or profile they belong to.
--        record_mentions(kind, target)   reads the SAVED text of a published post ('clip') or a comment ('comment'), and for
--                                        each real, active person it names (at most 10 per text, never the author) who can
--                                        see that post, adds the row and sends one notification. Service role only; the
--                                        comment and edit functions below call it inside the same transaction, and the
--                                        publish step of a post calls it through the service role.
--        notifications.type              also accepts 'mention_post' (reference_id = the post) and 'mention_comment'
--                                        (reference_id = the comment, like 'comment_like'). notify_user, list_notifications,
--                                        unread_notification_count and claim_push_notifications know both. A mention follows
--                                        the same rules as every notification: blocked, restricted, deleted accounts and the
--                                        in-app switch all keep it quiet.
--        mention_suggestions(search, n)  who can be mentioned: with an empty search, the people you follow (newest first);
--                                        with a search, anyone whose username or name starts with it (people you follow
--                                        first). Never yourself, a blocked person, or a deleted account. Signed-in only.
--        resolve_mentions(handles)       which of up to 20 usernames are real, visible accounts, so a page links only those.
--   3. add_comment, add_comment_with_media, edit_comment and edit_clip are replaced with their current definitions plus the
--      call to record_mentions (and, for edit_clip, the new limits). Nothing else in them changes.
--
-- Run it in the Supabase SQL editor BEFORE deploying the code that uses it.

-- ---------------------------------------------------------------------------
-- 1. Notification types
-- ---------------------------------------------------------------------------

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('like', 'comment', 'reply', 'follow', 'comment_like', 'mention_post', 'mention_comment'));

create or replace function public.notify_user(recipient uuid, actor uuid, kind text, reference uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.profile_settings;
begin
  if recipient is null or actor is null or recipient = actor then
    return;
  end if;
  if kind not in ('like', 'comment', 'reply', 'follow', 'comment_like', 'mention_post', 'mention_comment') then
    return;
  end if;
  if public.users_are_blocked(recipient, actor) then
    return;
  end if;
  -- Restricted: the recipient limited this person, so what they do (like, comment, reply, follow, mention) stays quiet.
  if exists (
    select 1 from public.profile_controls pc
    where pc.owner_id = recipient and pc.target_id = actor and pc.kind = 'restrict'
  ) then
    return;
  end if;
  if exists (
    select 1 from public.profiles
    where id = recipient and (deleted_at is not null or deletion_status <> 'active')
  ) then
    return;
  end if;

  select * into settings from public.profile_settings where profile_id = recipient;
  if not coalesce(settings.in_app_notifications, true) then
    return;
  end if;
  if kind in ('like', 'comment_like') and not coalesce(settings.notify_likes, true) then return; end if;
  if kind = 'comment' and not coalesce(settings.notify_comments, true) then return; end if;
  if kind = 'reply' and not coalesce(settings.notify_replies, true) then return; end if;
  if kind = 'follow' and not coalesce(settings.notify_follows, true) then return; end if;

  insert into public.notifications (recipient_id, actor_id, type, reference_id)
  values (recipient, actor, kind, reference);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Mentions: finding them, remembering them, notifying once
-- ---------------------------------------------------------------------------

create or replace function public.extract_mention_handles(body text)
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(handle order by first_seen), '{}'::text[])
  from (
    select lower(found[1]) as handle, min(seq) as first_seen
    from regexp_matches(coalesce(body, ''), '(?<![A-Za-z0-9_@./+-])@([A-Za-z0-9_]{3,20})(?![A-Za-z0-9_])', 'g') with ordinality as m(found, seq)
    group by lower(found[1])
  ) handles
$$;

create table if not exists public.content_mentions (
  id uuid primary key default gen_random_uuid(),
  clip_id uuid references public.clips (id) on delete cascade,
  comment_id uuid references public.comments (id) on delete cascade,
  mentioned_id uuid not null references public.profiles (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint content_mentions_one_target check (num_nonnulls(clip_id, comment_id) = 1),
  constraint content_mentions_not_self check (mentioned_id <> author_id),
  constraint content_mentions_clip_once unique (clip_id, mentioned_id),
  constraint content_mentions_comment_once unique (comment_id, mentioned_id)
);
create index if not exists content_mentions_mentioned_idx on public.content_mentions (mentioned_id, created_at desc);

alter table public.content_mentions enable row level security;
revoke all on public.content_mentions from anon, authenticated;
grant all on public.content_mentions to service_role;

create or replace function public.record_mentions(kind text, target uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  author uuid;
  body text;
  on_clip uuid;
  clip_ref uuid;
  comment_ref uuid;
  handles text[];
  person record;
  created uuid;
  added integer := 0;
begin
  if kind = 'clip' then
    -- Only a published post announces its mentions, and only its description can mention someone.
    select c.user_id, c.description, c.id into author, body, clip_ref
    from public.clips c
    where c.id = target and c.status = 'published';
    on_clip := clip_ref;
  elsif kind = 'comment' then
    select cm.user_id, cm.content, cm.clip_id, cm.id into author, body, on_clip, comment_ref
    from public.comments cm
    where cm.id = target and cm.deleted_at is null;
  else
    return 0;
  end if;
  if author is null then
    return 0;
  end if;

  handles := public.extract_mention_handles(body);
  if coalesce(array_length(handles, 1), 0) = 0 then
    return 0;
  end if;

  for person in
    select p.id
    from public.profiles p
    where p.username = any(handles)
      and p.id <> author
      and p.deleted_at is null
      and p.deletion_status = 'active'
    order by array_position(handles, p.username)
    limit 10
  loop
    -- Someone who cannot open the post (it is private, or they are blocked) is neither told nor recorded.
    if not public.clip_is_visible(on_clip, person.id, true) then
      continue;
    end if;
    created := null;
    if kind = 'clip' then
      insert into public.content_mentions (clip_id, mentioned_id, author_id)
      values (clip_ref, person.id, author)
      on conflict do nothing
      returning id into created;
    else
      insert into public.content_mentions (comment_id, mentioned_id, author_id)
      values (comment_ref, person.id, author)
      on conflict do nothing
      returning id into created;
    end if;
    if created is not null then
      added := added + 1;
      perform public.notify_user(person.id, author, case when kind = 'clip' then 'mention_post' else 'mention_comment' end, target);
    end if;
  end loop;
  return added;
end;
$$;

revoke all on function public.record_mentions(text, uuid) from public, anon, authenticated;
grant execute on function public.record_mentions(text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Who can be mentioned, and which written names are real
-- ---------------------------------------------------------------------------

create or replace function public.mention_suggestions(search text default '', page_limit integer default 8)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  lim integer := least(greatest(coalesce(page_limit, 8), 1), 12);
  term text := left(regexp_replace(lower(btrim(coalesce(search, ''))), '^@+', ''), 40);
  pattern text;
begin
  if viewer is null then
    return jsonb_build_object('scope', 'none', 'people', '[]'::jsonb);
  end if;

  if term = '' then
    return jsonb_build_object('scope', 'following', 'people', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'username', p.username,
        'display_name', p.display_name,
        'avatar_url', p.avatar_url,
        'following', true,
        'followers', case when coalesce(s.show_followers, true) then (select count(*) from public.follows ff where ff.following_id = p.id) else null end
      ) order by f.created_at desc, p.username)
      from (
        select x.following_id, x.created_at
        from public.follows x
        where x.follower_id = viewer
        order by x.created_at desc
        limit lim * 3
      ) f
      join public.profiles p on p.id = f.following_id
      left join public.profile_settings s on s.profile_id = p.id
      where p.deleted_at is null
        and p.deletion_status = 'active'
        and not public.users_are_blocked(viewer, p.id)
    ), '[]'::jsonb));
  end if;

  -- LIKE wildcards in what was typed are matched as plain characters.
  pattern := replace(replace(replace(term, '\', '\\'), '%', '\%'), '_', '\_');
  return jsonb_build_object('scope', 'all', 'people', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', found.id,
      'username', found.username,
      'display_name', found.display_name,
      'avatar_url', found.avatar_url,
      'following', found.following,
      'followers', found.followers
    ) order by found.rank_following desc, found.rank_exact desc, found.rank_prefix desc, found.username)
    from (
      select
        p.id,
        p.username,
        p.display_name,
        p.avatar_url,
        exists (select 1 from public.follows f where f.follower_id = viewer and f.following_id = p.id) as following,
        case when coalesce(s.show_followers, true) then (select count(*) from public.follows ff where ff.following_id = p.id) else null end as followers,
        (exists (select 1 from public.follows f where f.follower_id = viewer and f.following_id = p.id))::integer as rank_following,
        (p.username = term)::integer as rank_exact,
        (p.username like pattern || '%' escape '\')::integer as rank_prefix
      from public.profiles p
      left join public.profile_settings s on s.profile_id = p.id
      where p.id <> viewer
        and p.deleted_at is null
        and p.deletion_status = 'active'
        and not public.users_are_blocked(viewer, p.id)
        and (
          p.username like pattern || '%' escape '\'
          or lower(p.display_name) like pattern || '%' escape '\'
          or lower(p.display_name) like '% ' || pattern || '%' escape '\'
        )
      order by 7 desc, 8 desc, 9 desc, p.username
      limit lim
    ) found
  ), '[]'::jsonb));
end;
$$;

create or replace function public.resolve_mentions(handles text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  wanted text[];
begin
  select coalesce(array_agg(distinct lower(h)), '{}'::text[]) into wanted
  from (select h from unnest(coalesce(handles, '{}'::text[])) as h where h ~* '^[a-z0-9_]{3,20}$' limit 20) cleaned;
  if coalesce(array_length(wanted, 1), 0) = 0 then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('username', p.username, 'display_name', p.display_name))
    from public.profiles p
    where p.username = any(wanted)
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (viewer is null or not public.users_are_blocked(viewer, p.id))
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.mention_suggestions(text, integer) from public, anon;
grant execute on function public.mention_suggestions(text, integer) to authenticated;
revoke all on function public.resolve_mentions(text[]) from public;
grant execute on function public.resolve_mentions(text[]) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Comments: record mentions when a comment is added or its text changes
-- ---------------------------------------------------------------------------

create or replace function public.add_comment(target uuid, parent uuid, body text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  clean text := public.clean_comment(body);
  created public.comments;
  owner uuid;
  parent_author uuid;
  total integer;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if clean is null or char_length(clean) > 500 then
    raise exception 'invalid comment' using errcode = '22023';
  end if;
  if not public.clip_interaction_allowed(target, viewer, true) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if parent is not null and not exists (
    select 1 from public.comments
    where id = parent and clip_id = target and deleted_at is null
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  insert into public.comments (user_id, clip_id, parent_id, content)
  values (viewer, target, parent, clean)
  returning * into created;

  perform set_config('dawnclips.allow_counter_write', 'on', true);
  update public.clips
  set comments_count = comments_count + 1
  where id = target
  returning user_id, comments_count into owner, total;

  if parent is null then
    perform public.notify_user(owner, viewer, 'comment', target);
  else
    select user_id into parent_author from public.comments where id = parent;
    perform public.notify_user(parent_author, viewer, 'reply', target);
    if parent_author is distinct from owner then
      perform public.notify_user(owner, viewer, 'comment', target);
    end if;
  end if;

  perform public.record_mentions('comment', created.id);

  return jsonb_build_object(
    'id', created.id,
    'content', created.content,
    'parent_id', created.parent_id,
    'created_at', created.created_at,
    'comments_count', total
  );
end;
$$;

create or replace function public.add_comment_with_media(target uuid, parent uuid, body text, media uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  clean text := public.clean_comment(body);
  created public.comments;
  image public.comment_media;
  owner uuid;
  parent_author uuid;
  total integer;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if media is null or char_length(coalesce(clean, '')) > 500 then
    raise exception 'invalid comment' using errcode = '22023';
  end if;
  if not public.clip_interaction_allowed(target, viewer, true) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if parent is not null and not exists (
    select 1 from public.comments
    where id = parent and clip_id = target and deleted_at is null
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  -- Only the person who uploaded the image can attach it, once, and only after the server verified the bytes.
  select * into image
  from public.comment_media
  where id = media and owner_id = viewer and status = 'verified' and comment_id is null
  for update;
  if not found then
    raise exception 'invalid media' using errcode = '22023';
  end if;

  insert into public.comments (user_id, clip_id, parent_id, content)
  values (viewer, target, parent, coalesce(clean, ''))
  returning * into created;

  update public.comment_media set comment_id = created.id, status = 'attached' where id = image.id;

  perform set_config('dawnclips.allow_counter_write', 'on', true);
  update public.clips
  set comments_count = comments_count + 1
  where id = target
  returning user_id, comments_count into owner, total;

  if parent is null then
    perform public.notify_user(owner, viewer, 'comment', target);
  else
    select user_id into parent_author from public.comments where id = parent;
    perform public.notify_user(parent_author, viewer, 'reply', target);
    if parent_author is distinct from owner then
      perform public.notify_user(owner, viewer, 'comment', target);
    end if;
  end if;

  perform public.record_mentions('comment', created.id);

  return jsonb_build_object(
    'id', created.id,
    'content', created.content,
    'parent_id', created.parent_id,
    'created_at', created.created_at,
    'comments_count', total,
    'user_id', viewer,
    'media', jsonb_build_object('id', image.id, 'width', image.width, 'height', image.height, 'mime_type', image.mime_type)
  );
end;
$$;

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

  -- Someone added to the text by this edit is told; anyone already told about this comment is not told again.
  perform public.record_mentions('comment', updated.id);

  return jsonb_build_object('id', updated.id, 'content', updated.content, 'updated_at', updated.updated_at, 'edited_at', updated.edited_at);
end;
$$;

revoke all on function public.add_comment(uuid, uuid, text) from public;
grant execute on function public.add_comment(uuid, uuid, text) to authenticated;
revoke all on function public.add_comment_with_media(uuid, uuid, text, uuid) from public;
grant execute on function public.add_comment_with_media(uuid, uuid, text, uuid) to authenticated;
revoke all on function public.edit_comment(uuid, text) from public;
grant execute on function public.edit_comment(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. edit_clip: separate Title / Description limits, and mentions added by an edit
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
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  -- Hard bounds first (what the table itself allows); the 90 / 500 limits are checked against the saved post below.
  if char_length(clean_title) > 120 or char_length(clean_description) > 2000 then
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

  -- Title up to 90 and description up to 500, each on its own. A post saved under the earlier limits may keep a longer
  -- field exactly as it is; an edit cannot make a field longer than that, or replace it with another over-long text.
  if (char_length(clean_title) > 90 and clean_title is distinct from clip.title)
     or (char_length(clean_description) > 500 and clean_description is distinct from clip.description) then
    raise exception 'invalid clip' using errcode = '22023';
  end if;

  if clip.kind = 'photo' then
    -- A photo post's text can be edited at any time (the title may be empty). Only the text and tags change here: the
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

    -- Someone added to the description by this edit is told; anyone already told about this post is not told again.
    perform public.record_mentions('clip', target);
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
-- 6. Notifications: list, unread count and the push claim know the two mention types
-- ---------------------------------------------------------------------------

create or replace function public.unread_notification_count()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer
  from public.notifications n
  where n.recipient_id = public.requesting_profile_id()
    and n.is_read = false
    and (n.type not in ('comment_like', 'mention_comment') or exists (
      select 1 from public.comments c where c.id = n.reference_id and c.deleted_at is null
    ))
    and (n.type <> 'mention_post' or exists (
      select 1 from public.clips k where k.id = n.reference_id and k.status = 'published'
    ))
$$;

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
      -- For a comment like or a comment mention the notification points at the comment; the link needs the clip it is on.
      'reference_id', case when n.type in ('comment_like', 'mention_comment') then cm.clip_id else n.reference_id end,
      'comment_id', case when n.type in ('comment_like', 'mention_comment') then cm.id else null end,
      'is_read', n.is_read,
      'created_at', n.created_at,
      'actor_id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url,
      'clip_kind', cl.kind
    ) order by n.created_at desc)
    from (
      select * from public.notifications x
      where x.recipient_id = viewer
        and (x.type not in ('comment_like', 'mention_comment') or exists (
          select 1 from public.comments c where c.id = x.reference_id and c.deleted_at is null
        ))
        and (x.type <> 'mention_post' or exists (
          select 1 from public.clips k where k.id = x.reference_id and k.status = 'published'
        ))
      order by x.created_at desc
      limit lim
    ) n
    left join public.profiles p on p.id = n.actor_id
    left join public.comments cm on cm.id = n.reference_id and n.type in ('comment_like', 'mention_comment')
    left join public.clips cl on cl.id = case when n.type in ('comment_like', 'mention_comment') then cm.clip_id else n.reference_id end
      and n.type <> 'follow'
  ), '[]'::jsonb);
end;
$$;

create or replace function public.claim_push_notifications(max_rows integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  lim integer := least(greatest(coalesce(max_rows, 20), 1), 50);
  result jsonb;
begin
  with picked as (
    select n.id
    from public.notifications n
    where n.push_claimed_at is null
      and n.is_read = false
      and n.created_at > now() - interval '2 minutes'
      and exists (
        select 1 from public.profile_settings s
        where s.profile_id = n.recipient_id and s.web_push_enabled and s.in_app_notifications
      )
      and exists (select 1 from public.push_subscriptions ps where ps.profile_id = n.recipient_id)
    order by n.created_at
    limit lim
    for update of n skip locked
  ), claimed as (
    update public.notifications n
    set push_claimed_at = now()
    from picked
    where n.id = picked.id
    returning n.id, n.recipient_id, n.actor_id, n.type, n.reference_id, n.created_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'type', c.type,
    'recipient_id', c.recipient_id,
    'actor_id', c.actor_id,
    'actor_username', p.username,
    'actor_name', p.display_name,
    'clip_id', case when c.type in ('comment_like', 'mention_comment') then cm.clip_id when c.type = 'follow' then null else c.reference_id end,
    'clip_kind', cl.kind,
    'subscriptions', coalesce((
      select jsonb_agg(jsonb_build_object('id', ps.id, 'endpoint', ps.endpoint, 'p256dh', ps.p256dh, 'auth', ps.auth))
      from public.push_subscriptions ps where ps.profile_id = c.recipient_id
    ), '[]'::jsonb)
  ) order by c.created_at), '[]'::jsonb)
  into result
  from claimed c
  left join public.profiles p on p.id = c.actor_id
  left join public.comments cm on cm.id = c.reference_id and c.type in ('comment_like', 'mention_comment')
  left join public.clips cl on cl.id = case when c.type in ('comment_like', 'mention_comment') then cm.clip_id else c.reference_id end
    and c.type <> 'follow';
  return result;
end;
$$;

revoke all on function public.claim_push_notifications(integer) from public, anon, authenticated;
grant execute on function public.claim_push_notifications(integer) to service_role;
