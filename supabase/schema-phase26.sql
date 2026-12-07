-- Phase 26: one notification per person for a reply. Someone named in a reply is told "mentioned you in a comment" and
-- not also "replied to your comment" (or "commented on your post").
-- Run after schema-phase25.sql, BEFORE deploying this version. Safe to run more than once. No table or column changes.
--
-- Until now a reply that began with the author's @name (which the Reply button now fills in) told that author twice: once
-- for the reply and once for the mention. Now, for each comment:
--   * a person named in it gets only the mention notification, even when they are also the author of the comment it
--     answers or the owner of the post;
--   * everyone else keeps the notification they always got (the reply, or the comment on their post);
--   * if the @name is taken out of the reply, nobody is named and the normal reply notification is sent as before.
-- A name added to a comment later by editing it is not announced to someone who was already told about that comment
-- (the reply or comment notification they received when it was posted), so nobody is told twice by an edit either.
--
-- record_mentions is the only function replaced: it is phase 21's definition with the two rules above added. add_comment,
-- add_comment_with_media, their timed versions and edit_comment are not changed and still call it.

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

revoke all on function public.record_mentions(text, uuid) from public, anon, authenticated;
grant execute on function public.record_mentions(text, uuid) to service_role;
