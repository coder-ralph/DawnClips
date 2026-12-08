-- Phase 27: "Allow @mentions from" privacy setting (Everyone / Profiles you follow / No one).
-- Run after schema-phase26.sql, BEFORE deploying this version. Safe to run more than once. One column is added with a
-- default, so every existing person stays on "Everyone" and nothing changes for anyone until they choose.
--
--   profile_settings.mention_policy   'everyone' (default), 'following' (only people this person follows can mention
--                                     them) or 'none'. A person can read and change only their own row, as with every
--                                     other setting; the check constraint refuses any other value.
--   mention_allowed(author, person)   whether author may @mention person. The one place the rule lives. Not callable by
--                                     signed-in people (it would show anyone's setting); the functions below call it.
--   denied_mentions(body)             the @usernames in a text that the signed-in person may not mention (for the upload
--                                     step, which saves a description before the post is published). Signed-in only.
--   record_mentions(kind, target)     replaced with phase 26's definition plus the rule: a signed-in person's comment, edited
--                                     comment or edited description that newly names someone who does not allow it is
--                                     refused as a whole ('mention not allowed: @name, @name'), in the same transaction, so
--                                     add_comment, add_comment_at, the media versions, edit_comment and edit_clip all enforce
--                                     it without being changed. A name already recorded for that text is left alone. As the
--                                     service role (the publish step) such people are skipped: no row, no notification.
--   mention_suggestions(search, n)    replaced with phase 21's definition plus 'can_mention' on every person, so the picker
--                                     can show who does not allow it instead of offering a mention that would be refused.
--
-- Blocked people, deleted accounts and posts a person cannot open are handled exactly as before: they are skipped without
-- a message, so the setting never reveals a block.

alter table public.profile_settings
  add column if not exists mention_policy text not null default 'everyone'
  constraint profile_settings_mention_policy_check check (mention_policy in ('everyone', 'following', 'none'));

create or replace function public.mention_allowed(author uuid, person uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case coalesce((select s.mention_policy from public.profile_settings s where s.profile_id = person), 'everyone')
    when 'none' then author is not distinct from person
    when 'following' then author is not distinct from person
      or exists (select 1 from public.follows f where f.follower_id = person and f.following_id = author)
    else true
  end
$$;

create or replace function public.denied_mentions(body text)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  handles text[] := public.extract_mention_handles(body);
begin
  if viewer is null or coalesce(array_length(handles, 1), 0) = 0 then
    return '{}'::text[];
  end if;
  return coalesce((
    select array_agg(found.username order by found.pos)
    from (
      select p.id, p.username, array_position(handles, p.username) as pos
      from public.profiles p
      where p.username = any(handles)
        and p.id <> viewer
        and p.deleted_at is null
        and p.deletion_status = 'active'
        and not public.users_are_blocked(viewer, p.id)
      order by array_position(handles, p.username)
      limit 10
    ) found
    where not public.mention_allowed(viewer, found.id)
  ), '{}'::text[]);
end;
$$;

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
  comment_at timestamptz;
  handles text[];
  person record;
  created uuid;
  added integer := 0;
  sent boolean;
  denied text[];
begin
  if kind = 'clip' then
    -- Only a published post announces its mentions, and only its description can mention someone.
    select c.user_id, c.description, c.id into author, body, clip_ref
    from public.clips c
    where c.id = target and c.status = 'published';
    on_clip := clip_ref;
  elsif kind = 'comment' then
    select cm.user_id, cm.content, cm.clip_id, cm.id, cm.created_at into author, body, on_clip, comment_ref, comment_at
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

  -- A signed-in person's own save (a comment, an edited comment, an edited description) is refused when it newly names
  -- someone who does not allow @mentions from them, so the text is never saved and the person is told who. Names already
  -- recorded for this text are left alone, so editing around an old mention still works after its owner changed their
  -- setting. The publish step calls this as the service role (no signed-in person): there it only skips such people.
  if public.requesting_profile_id() is not null then
    select array_agg('@' || found.username order by found.pos) into denied
    from (
      select p.username, array_position(handles, p.username) as pos
      from public.profiles p
      where p.username = any(handles)
        and p.id <> author
        and p.deleted_at is null
        and p.deletion_status = 'active'
      order by array_position(handles, p.username)
      limit 10
    ) found
    join public.profiles p on p.username = found.username
    where public.clip_is_visible(on_clip, p.id, true)
      and not public.users_are_blocked(author, p.id)
      and not public.mention_allowed(author, p.id)
      and not exists (
        select 1 from public.content_mentions cm
        where cm.mentioned_id = p.id and (cm.comment_id = comment_ref or cm.clip_id = clip_ref)
      );
    if denied is not null then
      raise exception 'mention not allowed: %', array_to_string(denied, ', ') using errcode = '42501';
    end if;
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
    -- Someone who does not allow @mentions from this author is neither told nor recorded.
    if not public.mention_allowed(author, person.id) then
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
    if created is null then
      continue;
    end if;
    added := added + 1;

    if kind = 'clip' then
      perform public.notify_user(person.id, author, 'mention_post', target);
      continue;
    end if;

    if comment_at = now() then
      -- The comment is being posted in this very transaction, so the reply / comment notification that add_comment just
      -- sent this person is still here. Tell them about the mention instead, and only drop the other one once the
      -- mention really was sent (a person's settings or a block can keep any notification quiet).
      perform public.notify_user(person.id, author, 'mention_comment', target);
      select exists (
        select 1 from public.notifications n
        where n.recipient_id = person.id and n.actor_id = author and n.type = 'mention_comment'
          and n.reference_id = target and n.created_at >= comment_at
      ) into sent;
      if sent then
        delete from public.notifications n
        where n.recipient_id = person.id and n.actor_id = author
          and n.type in ('reply', 'comment') and n.reference_id = on_clip and n.created_at >= comment_at;
      end if;
    elsif not exists (
      -- Added by an edit: someone already told about this comment (by its reply or comment notification) is not told again.
      select 1 from public.notifications n
      where n.recipient_id = person.id and n.actor_id = author
        and n.type in ('reply', 'comment') and n.reference_id = on_clip and n.created_at >= comment_at
    ) then
      perform public.notify_user(person.id, author, 'mention_comment', target);
    end if;
  end loop;
  return added;
end;
$$;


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
        'can_mention', public.mention_allowed(viewer, p.id),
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
      'followers', found.followers,
      'can_mention', found.can_mention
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
        (p.username like pattern || '%' escape '\')::integer as rank_prefix,
        public.mention_allowed(viewer, p.id) as can_mention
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

revoke all on function public.mention_allowed(uuid, uuid) from public, anon, authenticated;
revoke all on function public.denied_mentions(text) from public, anon;
grant execute on function public.denied_mentions(text) to authenticated;
revoke all on function public.record_mentions(text, uuid) from public, anon, authenticated;
grant execute on function public.record_mentions(text, uuid) to service_role;
revoke all on function public.mention_suggestions(text, integer) from public, anon;
grant execute on function public.mention_suggestions(text, integer) to authenticated;
