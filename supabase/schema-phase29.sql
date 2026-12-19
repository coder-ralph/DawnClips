-- Phase 29: database-level rate limits for social actions, a closed list for consume_rate_limit, notification de-duplication and
-- clean-up of old rate-limit rows.
-- Run after schema-phase28.sql, BEFORE deploying this version, at a quiet time (the triggers and two indexes take brief table
-- locks). Safe to run more than once. No data changes except the expired-row clean-up below.
-- The only statements that remove rows are the bounded clean-ups of expired rate_limits rows (older than two days): the
-- purge helper (4 below) and one bounded pass now (SQL section 0). The owner asked for that clean-up; nothing else is deleted.
--
-- Why. Every limit so far lived in a Next route. Anyone with a valid Clerk token can call the same Postgres functions (or write
-- the same tables) straight through Supabase, so those limits were optional. consume_rate_limit also trusted the numbers and
-- the action name the caller passed, so a signed-in person could create unlimited rows in rate_limits, and notify_user had no
-- memory, so like / unlike / like produced a new notification every time.
--
-- 1. Limits that hold without the routes (sections 1 and 2 of the SQL below)
--
--   social_rate_rule(action, tier)      internal. The numbers, in one place: tier 1 is a short burst limit, tier 2 a longer one.
--   enforce_social_rate(actor, action)  internal. Claims a place in each tier through claim_rate_slot (one atomic statement, so
--                                       parallel requests cannot beat a cap; a full window claims nothing and stays at its cap).
--                                       Over a cap it raises 'rate limited' with SQLSTATE PT429 (PostgREST answers HTTP 429, and
--                                       lib/social.ts maps the message to 429). Raising rolls the whole action back.
--   social_rate_guard()                 internal trigger function. One BEFORE row trigger per table below counts what the
--                                       signed-in person does, whichever way they got there (the app's routes, a direct RPC
--                                       call, a direct table write). Only the person's own rows count: the key comes from the
--                                       row's owner column AND must equal requesting_profile_id() (the verified token), so the
--                                       service role (server work, account deletion), cascades that remove other people's rows
--                                       and database tests that run without a token are never limited.
--
--     table             counted                                    action
--     likes             insert, delete (a like / unlike toggle)    db_like
--     comment_likes     insert, delete                             db_comment_like
--     follows           insert, delete of your own follows         db_follow
--     bookmarks         insert, delete                             db_bookmark
--     profile_controls  insert, delete (mute / restrict)           db_profile_control
--     blocks            insert, delete of your own blocks          db_block
--     reports           insert                                     db_report
--     comments          insert                                     db_comment
--                       update of the text                         db_comment_edit
--     clips             update of title, description, tags,        db_clip_edit
--                       visibility, comment mode or pin
--     Deletes made by another trigger (a block removing your follow) are not counted.
--
--   The numbers are above what the routes allow (the routes keep their own, separate counters), so ordinary use never meets
--   them. The longest window is one day: the clean-up (4 below) relies on that.
--
-- 2. consume_rate_limit(action, max_hits, window_seconds)   same signature, same grant (authenticated); SQL section 3
--
--   Only the actions the app uses are accepted (route_rate_rule), with the numbers from that list. The max_hits and
--   window_seconds a caller passes are ignored, and any other action returns false without writing a row. The key is still
--   <clerk id>:<action>, so existing counters carry on. It now uses the same atomic claim instead of select ... for update.
--   Adding a rate-limited route means adding its action to route_rate_rule in a new phase (tests/rate-limits-db.test.ts
--   reads the calls in app/ and fails when one is missing).
--
-- 3. notify_user(recipient, actor, kind, reference)         same signature, not callable by anyone but the owner; SQL section 4
--
--   Before the insert, after every existing check:
--     - like, follow and comment_like are not repeated: if the same person already sent the same notification (same
--       recipient, kind and reference) in the last 24 hours, nothing is added. An advisory lock on that tuple makes two
--       parallel calls agree. Comments, replies and mentions are never merged, so real conversations are untouched.
--     - one person can create at most 60 notifications an hour for one recipient and 300 an hour in all. Beyond that
--       the action itself still works; only the notification (and so the push) is skipped.
--
-- 4. Clean-up of rate_limits (SQL sections 0 and 2)
--
--   rate_limits_window_idx             index on window_start, so old rows are found without a scan.
--   purge_rate_limits()                internal. On about 1% of calls to consume_rate_limit and enforce_social_rate it deletes
--                                      up to 200 rows whose window started more than two days ago (skipping locked rows). No
--                                      rule here has a window longer than one day, so such a row is expired and deleting it
--                                      changes no limit. (Phase 28's purge_visitor_slots keeps handling its own 'v:' rows.)
--   Section 0 does one bounded pass (5000 rows) of the same delete now, for rows that piled up before this phase; a larger
--   backlog drains over time.
--
-- Unchanged: the routes' own consume_rate_limit calls, every table, policy and other function.

-- ---------------------------------------------------------------------------
-- 0. One bounded clean-up of expired rows (with purge_rate_limits, the only deletes in this phase)
--    Up to 5000 rows that expired two or more days ago, oldest first, skipping locked rows. It runs before any trigger is
--    created so no table lock from this script is held while it works. Whatever is left (a larger backlog) is drained
--    200 rows at a time by purge_rate_limits and, for 'v:' rows, by phase 28's purge_visitor_slots.
-- ---------------------------------------------------------------------------

delete from public.rate_limits
where bucket in (
  select old.bucket
  from public.rate_limits old
  where old.window_start < now() - interval '2 days'
  order by old.window_start
  limit 5000
  for update skip locked
);

-- ---------------------------------------------------------------------------
-- 1. Rules
-- ---------------------------------------------------------------------------

create index if not exists rate_limits_window_idx
  on public.rate_limits (window_start);

create index if not exists notifications_dedupe_idx
  on public.notifications (recipient_id, actor_id, type, created_at desc);

-- The actions the app's routes pass to consume_rate_limit: {max hits, window seconds}. Keep in step with app/.
create or replace function public.route_rate_rule(action text)
returns integer[]
language sql
immutable
set search_path = public
as $$
  select case action
    when 'clip_view' then array[60, 600]
    when 'clip_watch' then array[120, 600]
    when 'like' then array[60, 60]
    when 'comment_like' then array[60, 60]
    when 'comment' then array[20, 60]
    when 'comment_image' then array[20, 3600]
    when 'report' then array[10, 3600]
    when 'profile_update' then array[10, 600]
    when 'clip_upload' then array[10, 3600]
    when 'post_upload' then array[10, 3600]
    when 'link_preview' then array[60, 300]
    when 'link_preview_image' then array[120, 300]
    when 'mention_search' then array[240, 60]
    when 'push_subscribe' then array[20, 3600]
    when 'delete_account' then array[5, 3600]
    else null
  end
$$;

-- Limits for the actions the triggers count: {max hits, window seconds} per tier. No window is longer than one day.
create or replace function public.social_rate_rule(action text, tier integer)
returns integer[]
language sql
immutable
set search_path = public
as $$
  select case action || ':' || tier::text
    when 'db_like:1' then array[120, 60]
    when 'db_like:2' then array[1500, 3600]
    when 'db_comment_like:1' then array[120, 60]
    when 'db_comment_like:2' then array[1500, 3600]
    when 'db_follow:1' then array[40, 60]
    when 'db_follow:2' then array[300, 3600]
    when 'db_bookmark:1' then array[60, 60]
    when 'db_bookmark:2' then array[600, 3600]
    when 'db_profile_control:1' then array[20, 60]
    when 'db_profile_control:2' then array[100, 3600]
    when 'db_block:1' then array[30, 600]
    when 'db_block:2' then array[200, 86400]
    when 'db_report:1' then array[15, 3600]
    when 'db_report:2' then array[100, 86400]
    when 'db_comment:1' then array[30, 60]
    when 'db_comment:2' then array[300, 3600]
    when 'db_comment_edit:1' then array[20, 60]
    when 'db_comment_edit:2' then array[120, 3600]
    when 'db_clip_edit:1' then array[60, 600]
    when 'db_clip_edit:2' then array[400, 3600]
    else null
  end
$$;

-- ---------------------------------------------------------------------------
-- 2. Clean-up helper and the enforcement helper
-- ---------------------------------------------------------------------------

create or replace function public.purge_rate_limits()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if random() >= 0.01 then
    return;
  end if;
  delete from public.rate_limits
  where bucket in (
    select old.bucket
    from public.rate_limits old
    where old.window_start < now() - interval '2 days'
    order by old.window_start
    limit 200
    for update skip locked
  );
end;
$$;

create or replace function public.enforce_social_rate(actor uuid, action text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  tier integer;
  rule integer[];
begin
  if actor is null or action is null then
    return;
  end if;
  for tier in 1..2 loop
    rule := public.social_rate_rule(action, tier);
    if rule is null then
      continue;
    end if;
    if not public.claim_rate_slot('u:' || actor::text || ':' || action || ':' || tier::text, rule[1], rule[2]) then
      raise exception 'rate limited' using errcode = 'PT429';
    end if;
  end loop;
  perform public.purge_rate_limits();
end;
$$;

create or replace function public.social_rate_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  subject record;
  actor uuid;
  action text;
begin
  -- No token (the service role, the owner, a database test): nothing to limit, and nothing to look up.
  if public.requesting_clerk_id() is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  -- A delete made by another trigger or a foreign-key cascade (blocks_after_insert removing the blocker's follow and mute rows,
  -- an account clean-up) is not something the person did, and must not make a block fail because a follow cap is full. The
  -- action that set it off (the block itself) is counted on its own table.
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;

  if tg_op = 'DELETE' then
    subject := old;
  else
    subject := new;
  end if;

  case tg_table_name
    when 'likes' then actor := subject.user_id; action := 'db_like';
    when 'comment_likes' then actor := subject.user_id; action := 'db_comment_like';
    when 'follows' then actor := subject.follower_id; action := 'db_follow';
    when 'bookmarks' then actor := subject.user_id; action := 'db_bookmark';
    when 'profile_controls' then actor := subject.owner_id; action := 'db_profile_control';
    when 'blocks' then actor := subject.blocker_id; action := 'db_block';
    when 'reports' then actor := subject.reporter_id; action := 'db_report';
    when 'comments' then
      if tg_op = 'INSERT' then
        actor := subject.user_id;
        action := 'db_comment';
      elsif new.content is distinct from old.content then
        actor := new.user_id;
        action := 'db_comment_edit';
      end if;
    when 'clips' then
      if new.title is distinct from old.title
         or new.description is distinct from old.description
         or new.hero_tags is distinct from old.hero_tags
         or new.visibility is distinct from old.visibility
         or new.comments_mode is distinct from old.comments_mode
         or new.pinned_at is distinct from old.pinned_at then
        actor := new.user_id;
        action := 'db_clip_edit';
      end if;
    else
      null;
  end case;

  -- Only the signed-in person's own rows count: the owner column must be the profile of the verified token.
  if action is not null and actor is not null and actor = public.requesting_profile_id() then
    perform public.enforce_social_rate(actor, action);
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists likes_rate_limit on public.likes;
create trigger likes_rate_limit
  before insert or delete on public.likes
  for each row execute function public.social_rate_guard();

drop trigger if exists comment_likes_rate_limit on public.comment_likes;
create trigger comment_likes_rate_limit
  before insert or delete on public.comment_likes
  for each row execute function public.social_rate_guard();

drop trigger if exists follows_rate_limit on public.follows;
create trigger follows_rate_limit
  before insert or delete on public.follows
  for each row execute function public.social_rate_guard();

drop trigger if exists bookmarks_rate_limit on public.bookmarks;
create trigger bookmarks_rate_limit
  before insert or delete on public.bookmarks
  for each row execute function public.social_rate_guard();

drop trigger if exists profile_controls_rate_limit on public.profile_controls;
create trigger profile_controls_rate_limit
  before insert or delete on public.profile_controls
  for each row execute function public.social_rate_guard();

drop trigger if exists blocks_rate_limit on public.blocks;
create trigger blocks_rate_limit
  before insert or delete on public.blocks
  for each row execute function public.social_rate_guard();

drop trigger if exists reports_rate_limit on public.reports;
create trigger reports_rate_limit
  before insert on public.reports
  for each row execute function public.social_rate_guard();

drop trigger if exists comments_rate_limit_insert on public.comments;
create trigger comments_rate_limit_insert
  before insert on public.comments
  for each row execute function public.social_rate_guard();

drop trigger if exists comments_rate_limit_edit on public.comments;
create trigger comments_rate_limit_edit
  before update of content on public.comments
  for each row execute function public.social_rate_guard();

drop trigger if exists clips_rate_limit on public.clips;
create trigger clips_rate_limit
  before update of title, description, hero_tags, visibility, comments_mode, pinned_at on public.clips
  for each row execute function public.social_rate_guard();

-- ---------------------------------------------------------------------------
-- 3. consume_rate_limit: a closed list of actions, with the numbers held here
-- ---------------------------------------------------------------------------

create or replace function public.consume_rate_limit(action text, max_hits integer, window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  actor text := public.requesting_clerk_id();
  rule integer[];
  claimed boolean;
begin
  if actor is null or action is null then
    return false;
  end if;
  -- max_hits and window_seconds come from the caller, so they are not trusted: the limit is the one listed for the action.
  rule := public.route_rate_rule(action);
  if rule is null then
    return false;
  end if;
  claimed := public.claim_rate_slot(actor || ':' || action, rule[1], rule[2]);
  perform public.purge_rate_limits();
  return claimed;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. notify_user: no repeats of likes and follows, and a ceiling per person
-- ---------------------------------------------------------------------------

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

  -- like / unlike / like (and follow, comment_like) tells the recipient once a day, not every time. The lock makes two
  -- parallel calls for the same tuple take turns, so the second sees the first one's row.
  if kind in ('like', 'follow', 'comment_like') then
    perform pg_advisory_xact_lock(
      hashtextextended('notify:' || recipient::text || ':' || actor::text || ':' || kind || ':' || coalesce(reference::text, ''), 0)
    );
    if exists (
      select 1 from public.notifications n
      where n.recipient_id = recipient
        and n.actor_id = actor
        and n.type = kind
        and n.reference_id is not distinct from reference
        and n.created_at > now() - interval '24 hours'
    ) then
      return;
    end if;
  end if;

  -- A ceiling on what one person can create: the action still works, only the notification is skipped. The per-person
  -- counter is always claimed first. Its row lock is held until the transaction ends, so two parallel requests from the same
  -- person take turns here and cannot wait on each other's per-recipient rows (a deadlock if one claimed A then B and the
  -- other B then A). If the per-recipient ceiling then refuses, the per-person place stays used: a small over-count.
  if not public.claim_rate_slot('n:actor:' || actor::text, 300, 3600) then
    return;
  end if;
  if not public.claim_rate_slot('n:pair:' || actor::text || ':' || recipient::text, 60, 3600) then
    return;
  end if;

  insert into public.notifications (recipient_id, actor_id, type, reference_id)
  values (recipient, actor, kind, reference);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Grants: internal helpers and trigger functions are for the owner only (not even the service role)
-- ---------------------------------------------------------------------------

revoke all on function public.route_rate_rule(text) from public, anon, authenticated, service_role;
revoke all on function public.social_rate_rule(text, integer) from public, anon, authenticated, service_role;
revoke all on function public.purge_rate_limits() from public, anon, authenticated, service_role;
revoke all on function public.enforce_social_rate(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.social_rate_guard() from public, anon, authenticated, service_role;
revoke all on function public.notify_user(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to authenticated;
-- Phase 28's internal helpers were revoked from public, anon and authenticated only; on Supabase the service role also holds
-- default execute rights, and nothing needs it to call them (the record_* functions run as the owner).
revoke all on function public.claim_rate_slot(text, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.purge_visitor_slots() from public, anon, authenticated, service_role;

