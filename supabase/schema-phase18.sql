-- Phase 18: stable For you / Trending paging, "liked your comment" notifications and browser notifications (Web Push).
-- Run after schema-phase17.sql. Safe to run more than once. No table is dropped and no row is changed or deleted.
--
--   1. list_feed: the For you and Trending score falls with a clip's age, and each page used to be scored against its
--      own now() while the cursor held the last clip's score from the PREVIOUS page. Time passing between two pages
--      pushed clips that had already been shown below that stored score, so the next page returned them again (the
--      home feed then rendered the same clip twice and React warned about duplicate keys). Now the first page's moment
--      travels in the cursor and every later page is scored as of that moment. Same signature, same arguments:
--      cursor_at is not used by the scored feeds otherwise, so it carries that moment for them. Latest and Following are
--      unchanged. A cursor issued before this change is recognised (see the check in the function) and is paged the old
--      way once, so a scroll that is in progress during the deploy is not disturbed.
--      The score is also rounded to 9 decimals. The cursor travels through JSON, where a number is a double with about 16
--      significant digits, but the database score has more. The unrounded score of the last clip on a page was then
--      compared with its own rounded copy and, about half the time, came out lower, so that clip led the next page
--      again. A 9-decimal score survives the trip exactly, and ties are still ordered by id.
--   2. "Liked your comment": notifications.type accepts 'comment_like'. set_comment_like notifies the comment's author
--      only when the like is new (an unlike and a re-like is silent, so toggling cannot spam anyone). It follows the same
--      rules as every other notification (blocked, restricted, deleted accounts, in-app and "likes" switches).
--      reference_id is the comment; list_notifications returns the clip it is on as reference_id (so the link opens the
--      post or clip) plus comment_id. A like on a comment that was deleted afterwards is neither listed nor counted.
--   3. Browser notifications (Web Push):
--        push_subscriptions       one row per browser or device that turned them on. Server only: no policy and no grant
--                                 for anon or authenticated, so the keys in it cannot be read from the browser.
--        notifications.push_claimed_at   set when a notification has been handed to the push sender, once. This is what
--                                 stops a notification being sent twice, however many requests try at the same time.
--        claim_push_notifications service role only. Atomically claims the newest unclaimed, unread notifications of people
--                                 who turned browser notifications on and have a subscription, with what is needed to send.
--        protect_settings_update  keeps web_push_enabled as it is for a normal update (it used to force false). The server
--                                 turns it on when a browser subscribes and off when the last one unsubscribes.
--        protect_notification_update  also keeps push_claimed_at.

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('like', 'comment', 'reply', 'follow', 'comment_like'));

alter table public.notifications add column if not exists push_claimed_at timestamptz;
create index if not exists notifications_push_pending_idx on public.notifications (created_at)
  where push_claimed_at is null and is_read = false;

create or replace function public.protect_notification_update()
returns trigger
language plpgsql
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    new.recipient_id = old.recipient_id;
    new.actor_id = old.actor_id;
    new.type = old.type;
    new.reference_id = old.reference_id;
    new.created_at = old.created_at;
    new.push_claimed_at = old.push_claimed_at;
  end if;
  return new;
end;
$$;

create or replace function public.protect_settings_update()
returns trigger
language plpgsql
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    new.profile_id = old.profile_id;
    new.web_push_enabled = old.web_push_enabled;
    new.created_at = old.created_at;
  end if;
  return new;
end;
$$;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text not null default '',
  created_at timestamptz not null default now(),
  constraint push_subscriptions_endpoint_len check (char_length(endpoint) between 20 and 2048),
  constraint push_subscriptions_keys_len check (char_length(p256dh) between 20 and 256 and char_length(auth) between 8 and 128)
);
create index if not exists push_subscriptions_profile_idx on public.push_subscriptions (profile_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant all on public.push_subscriptions to service_role;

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
  if kind not in ('like', 'comment', 'reply', 'follow', 'comment_like') then
    return;
  end if;
  if public.users_are_blocked(recipient, actor) then
    return;
  end if;
  -- Restricted: the recipient limited this person, so what they do (like, comment, reply, follow) stays quiet.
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

create or replace function public.set_comment_like(target uuid, should_like boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  commented public.comments;
  total integer;
  changed integer;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if target is null or should_like is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select * into commented from public.comments where id = target and deleted_at is null;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not public.clip_interaction_allowed(commented.clip_id, viewer, false) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if public.users_are_blocked(commented.user_id, viewer) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- Same visibility rule as list_comments: you can only like what you can see.
  if commented.user_id <> viewer
    and not exists (select 1 from public.profile_settings s where s.profile_id = commented.user_id and s.show_comments)
    and not exists (select 1 from public.clips cl where cl.id = commented.clip_id and cl.user_id = viewer) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  if should_like then
    insert into public.comment_likes (user_id, comment_id)
    values (viewer, target)
    on conflict (user_id, comment_id) do nothing;
    get diagnostics changed = row_count;
    -- Tell the author about a new like once. Liking again after an unlike does not notify again.
    if changed = 1 and not exists (
      select 1 from public.notifications n
      where n.recipient_id = commented.user_id and n.actor_id = viewer and n.type = 'comment_like' and n.reference_id = target
    ) then
      perform public.notify_user(commented.user_id, viewer, 'comment_like', target);
    end if;
  else
    delete from public.comment_likes where user_id = viewer and comment_id = target;
  end if;

  select count(*)::integer into total from public.comment_likes where comment_id = target;
  return jsonb_build_object('liked', should_like, 'likes_count', total);
end;
$$;

revoke all on function public.set_comment_like(uuid, boolean) from public;
grant execute on function public.set_comment_like(uuid, boolean) to authenticated;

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
    and (n.type <> 'comment_like' or exists (
      select 1 from public.comments c where c.id = n.reference_id and c.deleted_at is null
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
      -- For a comment like the notification points at the comment; the link needs the clip it is on.
      'reference_id', case when n.type = 'comment_like' then cm.clip_id else n.reference_id end,
      'comment_id', case when n.type = 'comment_like' then cm.id else null end,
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
        and (x.type <> 'comment_like' or exists (
          select 1 from public.comments c where c.id = x.reference_id and c.deleted_at is null
        ))
      order by x.created_at desc
      limit lim
    ) n
    left join public.profiles p on p.id = n.actor_id
    left join public.comments cm on cm.id = n.reference_id and n.type = 'comment_like'
    left join public.clips cl on cl.id = case when n.type = 'comment_like' then cm.clip_id else n.reference_id end
      and n.type <> 'follow'
  ), '[]'::jsonb);
end;
$$;

-- Hands the newest unclaimed notifications to the push sender, once each. Only notifications from the last two minutes
-- qualify, so turning browser notifications on does not replay old ones. FOR UPDATE SKIP LOCKED plus the claim stamp
-- mean two requests running at the same moment never receive the same notification.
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
    'clip_id', case when c.type = 'comment_like' then cm.clip_id when c.type = 'follow' then null else c.reference_id end,
    'clip_kind', cl.kind,
    'subscriptions', coalesce((
      select jsonb_agg(jsonb_build_object('id', ps.id, 'endpoint', ps.endpoint, 'p256dh', ps.p256dh, 'auth', ps.auth))
      from public.push_subscriptions ps where ps.profile_id = c.recipient_id
    ), '[]'::jsonb)
  ) order by c.created_at), '[]'::jsonb)
  into result
  from claimed c
  left join public.profiles p on p.id = c.actor_id
  left join public.comments cm on cm.id = c.reference_id and c.type = 'comment_like'
  left join public.clips cl on cl.id = case when c.type = 'comment_like' then cm.clip_id else c.reference_id end
    and c.type <> 'follow';
  return result;
end;
$$;

revoke all on function public.claim_push_notifications(integer) from public, anon, authenticated;
grant execute on function public.claim_push_notifications(integer) to service_role;

create or replace function public.list_feed(
  feed text,
  cursor_at timestamptz default null,
  cursor_id uuid default null,
  cursor_score numeric default null,
  page_limit integer default 8
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  lim integer := least(greatest(coalesce(page_limit, 8), 1), 20);
  scored boolean := feed in ('foryou', 'trending');
  -- For the scored feeds the cursor carries the moment the first page was read (cursor_at), and every page is scored
  -- as of that moment. Scoring each page against its own now() let clips drift below the cursor and come back.
  as_of timestamptz := now();
  items jsonb := '[]'::jsonb;
  next_cursor jsonb := null;
  seen integer := 0;
  last_at timestamptz;
  last_id uuid;
  last_score numeric;
  rec record;
begin
  if feed not in ('foryou', 'following', 'trending', 'latest') then
    raise exception 'invalid feed' using errcode = '22023';
  end if;

  if feed = 'following' and viewer is null then
    return jsonb_build_object('clips', '[]'::jsonb, 'next_cursor', null);
  end if;

  -- A cursor made by this function carries its snapshot moment, which is later than the clip it points at. One made
  -- before phase 18 carried that clip's own created_at, so it is not a snapshot and the page is scored as of now.
  if scored and cursor_at is not null
     and cursor_at > coalesce((select c.created_at from public.clips c where c.id = cursor_id), '-infinity'::timestamptz) then
    as_of := least(cursor_at, now());
  end if;

  for rec in
    select r.*
    from (
      select
        c.id,
        c.title,
        c.description,
        c.hero_tags,
        c.duration,
        c.thumbnail_url,
        c.views_count,
        c.likes_count,
        c.comments_count,
        c.created_at,
        c.edited_at,
        coalesce(c.published_at, c.created_at) + interval '15 minutes' as editable_until,
        c.comments_mode,
        c.user_id,
        c.kind,
        p.username,
        p.display_name,
        p.avatar_url,
        case
          when feed in ('foryou', 'trending') then
            round((
              c.likes_count * 3 + c.comments_count * 5 + c.views_count
              + case
                  when feed = 'foryou' then
                    4 + case
                      when viewer is not null and c.user_id = viewer then 12
                      when viewer is not null and exists (
                        select 1 from public.follows f
                        where f.follower_id = viewer and f.following_id = c.user_id
                      ) then 12
                      else 0
                    end
                  else 0
                end
            )::numeric
            / power(greatest(extract(epoch from (as_of - c.created_at)), 0) / 3600 + 2, 1.2), 9)
          else null
        end as score
      from public.clips c
      join public.profiles p on p.id = c.user_id
      where c.status = 'published'
        and c.visibility = 'public'
        and p.deleted_at is null
        and p.deletion_status = 'active'
        and exists (
          select 1 from public.profile_settings s
          where s.profile_id = c.user_id and (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
        )
        and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
        and (viewer is null or not exists (
          select 1 from public.profile_controls pc
          where pc.owner_id = viewer and pc.target_id = c.user_id and pc.kind = 'mute'
        ))
        and (feed <> 'trending' or c.created_at > as_of - interval '7 days')
        -- A clip posted after the first page was read joins the feed on the next refresh, not in the middle of a scroll.
        and (not scored or c.created_at <= as_of)
        and (
          feed <> 'following'
          or c.user_id in (select following_id from public.follows where follower_id = viewer)
        )
    ) r
    where case
      when feed in ('foryou', 'trending') then
        cursor_score is null
        or r.score < cursor_score
        or (r.score = cursor_score and r.id < cursor_id)
      else
        cursor_at is null
        or r.created_at < cursor_at
        or (r.created_at = cursor_at and r.id < cursor_id)
    end
    order by
      case when feed in ('foryou', 'trending') then r.score end desc nulls last,
      case when feed in ('latest', 'following') then r.created_at end desc nulls last,
      r.id desc
    limit lim + 1
  loop
    seen := seen + 1;
    if seen <= lim then
      items := items || jsonb_build_array(jsonb_build_object(
        'id', rec.id,
        'title', rec.title,
        'description', rec.description,
        'hero_tags', rec.hero_tags,
        'duration', rec.duration,
        'thumbnail_url', rec.thumbnail_url,
        'views_count', rec.views_count,
        'likes_count', rec.likes_count,
        'comments_count', rec.comments_count,
        'created_at', rec.created_at,
        'edited_at', rec.edited_at,
        'editable_until', rec.editable_until,
        'comments_mode', rec.comments_mode,
        'user_id', rec.user_id,
        'kind', rec.kind,
        'media_count', case when rec.kind = 'photo' then public.clip_media_count(rec.id) else 0 end,
        'cover', case when rec.kind = 'photo' then public.clip_cover_json(rec.id) else null end,
        'username', rec.username,
        'display_name', rec.display_name,
        'avatar_url', rec.avatar_url,
        'score', rec.score
      ));
      last_at := rec.created_at;
      last_id := rec.id;
      last_score := rec.score;
    elsif next_cursor is null then
      -- The page is full and at least one more clip exists: the next page starts after the last clip that was returned.
      next_cursor := jsonb_build_object(
        'created_at', case when scored then as_of else last_at end,
        'id', last_id,
        'score', last_score
      );
    end if;
  end loop;

  return jsonb_build_object('clips', items, 'next_cursor', next_cursor);
end;
$$;
