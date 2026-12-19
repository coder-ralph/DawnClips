-- Phase 28: protect view and watch counts from automation (signed in or not) without a once-a-day rule, and stop users_are_blocked leaking who blocked whom.
-- Run after schema-phase27.sql, BEFORE deploying this version. Safe to run more than once. Nothing is added to or changed
-- in any existing row. Set VISITOR_HASH_SECRET in Vercel (Production) before deploying; see README.
--
-- 1. View and watch counting (before: every request added a view or a watch row, signed out with no limit at all)
--
--   A view is one legitimate playback session, signed in or not. The app reports it once real playback has run for a few
--   seconds (see lib/view-session.ts), and the database decides whether it counts:
--     - the same viewer (a person, or a signed-out visitor) can add another view to the same clip only after a cooldown of
--       one clip length (at least 60 s, at most 5 min) from the last view that counted: replays and returning later count
--       (the creator's own too), while looping, refreshing, remounting and duplicate requests inside one session do not;
--     - there is no once-per-day rule. Caps stop automation instead (per viewer per hour, per address per hour, per
--       address per clip per hour, per clip per hour). They are generous because an address is often shared.
--   The public view count (clips.views_count) is separate from unique viewers (clip_views, still filled for signed-in
--   people, no longer what gates the count), watch sessions and watch time (clip_watch_events).
--
--   claim_rate_slot(slot, cap, span)    internal helper. One atomic statement claims a place in a counting window kept in
--                                       the existing rate_limits table (no read-then-write race), and a full window claims
--                                       nothing, so counters cannot grow past the cap. No one but the owner can call it.
--   purge_visitor_slots()               internal helper. On about 2% of counted visits it removes up to 200 expired rows
--                                       whose key starts with 'v:' (the rows this phase creates, older than a day).
--                                       Rows of any other kind are never touched.
--   record_view_session(target, clerk_user_id, visitor, ip_key)
--   record_watch_session(target, clerk_user_id, visitor, ip_key, seconds)
--                                       service role only. The Next routes pass the Clerk user id of a signed-in person, or
--                                       for a signed-out visitor two keyed hashes (never an address or a user agent):
--                                       visitor (address + user agent) and ip_key (address only, an IPv6 address reduced
--                                       to its /64). A signed-in person is counted by their profile, whatever the device.
--                                       Anything refused returns false and changes nothing; a repeat inside the cooldown
--                                       is answered with a read and no write.
--   record_clip_view(target, clerk_user_id)
--   record_clip_watch(target, clerk_user_id, seconds)
--                                       the previous app version's paths, kept (same signatures) for the time between running
--                                       this file and finishing the deploy. Signed-in behavior is unchanged; their
--                                       signed-out branch is bounded: one counted view per clip per 10 minutes, and 30 watch
--                                       rows per clip per 10 minutes.
--
--   Counted limits (tune by editing the numbers in the two functions; a signed-out visitor is a hash, a person is a profile):
--     view   1 per viewer per clip per cooldown | 300 per viewer per hour | 1500 per address per hour
--            | 300 per address per clip per hour | 3000 per clip per hour
--     watch  30 per viewer per clip per hour | 600 per viewer per hour | 1200 per address per hour | 3000 per clip per hour
--   Address limits apply only when the app supplies ip_key (always for signed-out visitors; for a signed-in person unless
--   VISITOR_HASH_SECRET is missing).
--
-- 2. Block privacy
--
--   users_are_blocked(a, b) answered "is there a block between these two profiles" for ANY two ids, and signed-out
--   visitors could call it. Profile ids are public, so anyone could probe who blocked whom.
--   is_blocked_with(other)              replaces it for row-level security: the requester is read from the verified token
--                                       (the same requesting_profile_id() every policy already uses), so it only answers
--                                       about the caller's own relationship with `other`. There is no way to pass an identity.
--   profile_relationship(target) reported 'blocked' for a block in EITHER direction, so a person who had been blocked could
--                                       read "blocked: true" from it. It now reports only whether the caller blocked the
--                                       target (what the Unblock button needs); a person who was blocked learns nothing
--                                       from it, and the profile stays "not found" for them as before. Everything else in
--                                       it is unchanged.
--   The six policies that called users_are_blocked (clips_select_public, likes_select, likes_insert_own, comments_select,
--   follows_select, follows_insert_own) are recreated with identical rules, using is_blocked_with. Then execute on
--   users_are_blocked is taken from anon and authenticated. Every other caller is a security definer function, which runs
--   as the owner and is not affected.
--
-- Destructive statements: the only delete is the bounded, expired-row purge above, limited to keys starting with 'v:' that this
-- phase creates. Nothing else is dropped, deleted or updated. The index below is new and partial (only 'v:' rows).

create index if not exists rate_limits_visitor_window_idx
  on public.rate_limits (window_start)
  where bucket like 'v:%';

create or replace function public.claim_rate_slot(slot text, cap integer, span integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed integer;
begin
  if slot is null or cap is null or span is null or cap < 1 or span < 1 then
    return false;
  end if;
  -- One statement: insert the first hit, or (when the window is over) restart it, or (when the window is still open and not
  -- full) add one. A full open window matches the WHERE of neither branch, so no row comes back and nothing is claimed.
  -- Two concurrent callers queue on the row lock and the second re-checks the WHERE against the first one's result.
  insert into public.rate_limits as r (bucket, window_start, hit_count)
  values (slot, now(), 1)
  on conflict (bucket) do update
    set window_start = case when r.window_start <= now() - make_interval(secs => span) then now() else r.window_start end,
        hit_count = case when r.window_start <= now() - make_interval(secs => span) then 1 else r.hit_count + 1 end
    where r.window_start <= now() - make_interval(secs => span)
       or r.hit_count < cap
  returning r.hit_count into claimed;
  return claimed is not null;
end;
$$;

create or replace function public.purge_visitor_slots()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if random() >= 0.02 then
    return;
  end if;
  delete from public.rate_limits
  where bucket in (
    select old.bucket
    from public.rate_limits old
    where old.bucket like 'v:%'
      and old.window_start < now() - interval '1 day'
    order by old.window_start
    limit 200
  );
end;
$$;

create or replace function public.record_view_session(target uuid, clerk_user_id text, visitor text, ip_key text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid;
  actor text;
  clip_duration integer;
  cooldown integer;
  seen text;
begin
  if target is null
     or (visitor is not null and visitor !~ '^[0-9a-f]{64}$')
     or (ip_key is not null and ip_key !~ '^[0-9a-f]{64}$') then
    return false;
  end if;
  if clerk_user_id is not null then
    select id into viewer
    from public.profiles
    where profiles.clerk_user_id = record_view_session.clerk_user_id
      and deletion_status = 'active';
  end if;
  actor := case
    when viewer is not null then 'u:' || viewer::text
    when visitor is not null then 'a:' || visitor
    else null
  end;
  if actor is null then
    return false;
  end if;
  if not public.clip_is_visible(target, viewer, true) then
    return false;
  end if;

  -- A new view needs one clip length since the last one that counted, between one and five minutes.
  select duration into clip_duration from public.clips where id = target;
  cooldown := least(greatest(coalesce(clip_duration, 60), 60), 300);
  seen := 'v:play:' || target::text || ':' || actor;
  -- Duplicates, refreshes and remounts are the usual case; answer them with a read and no write.
  if exists (
    select 1 from public.rate_limits r
    where r.bucket = seen and r.window_start > now() - make_interval(secs => cooldown)
  ) then
    return false;
  end if;

  -- The caps come before the viewer's own claim, so a view turned away for being over a cap does not start its cooldown.
  if not public.claim_rate_slot('v:actorview:' || actor, 300, 3600) then
    return false;
  end if;
  if ip_key is not null then
    if not public.claim_rate_slot('v:ipview:' || ip_key, 1500, 3600) then
      return false;
    end if;
    if not public.claim_rate_slot('v:ipclipview:' || ip_key || ':' || target::text, 300, 3600) then
      return false;
    end if;
  end if;
  if not public.claim_rate_slot('v:clipview:' || target::text, 3000, 3600) then
    return false;
  end if;
  if not public.claim_rate_slot(seen, 1, cooldown) then
    return false;
  end if;

  perform set_config('dawnclips.allow_counter_write', 'on', true);
  update public.clips
  set views_count = views_count + 1
  where id = target;
  if viewer is not null then
    -- Unique signed-in viewers, kept apart from the count above.
    insert into public.clip_views (clip_id, viewer_id)
    values (target, viewer)
    on conflict do nothing;
  end if;

  perform public.purge_visitor_slots();
  return true;
end;
$$;

create or replace function public.record_watch_session(target uuid, clerk_user_id text, visitor text, ip_key text, seconds integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid;
  actor text;
  clip_duration integer;
begin
  if seconds is null or seconds <= 0 or target is null
     or (visitor is not null and visitor !~ '^[0-9a-f]{64}$')
     or (ip_key is not null and ip_key !~ '^[0-9a-f]{64}$') then
    return false;
  end if;
  if clerk_user_id is not null then
    select id into viewer
    from public.profiles
    where profiles.clerk_user_id = record_watch_session.clerk_user_id
      and deletion_status = 'active';
  end if;
  actor := case
    when viewer is not null then 'u:' || viewer::text
    when visitor is not null then 'a:' || visitor
    else null
  end;
  if actor is null then
    return false;
  end if;
  if not public.clip_is_visible(target, viewer, true) then
    return false;
  end if;

  -- The viewer's own limits come first, so one viewer repeating itself cannot use up a shared address's allowance.
  if not public.claim_rate_slot('v:watch:' || target::text || ':' || actor, 30, 3600) then
    return false;
  end if;
  if not public.claim_rate_slot('v:actorwatch:' || actor, 600, 3600) then
    return false;
  end if;
  if ip_key is not null and not public.claim_rate_slot('v:ipwatch:' || ip_key, 1200, 3600) then
    return false;
  end if;
  if not public.claim_rate_slot('v:clipwatch:' || target::text, 3000, 3600) then
    return false;
  end if;

  select duration into clip_duration from public.clips where id = target;
  insert into public.clip_watch_events (clip_id, viewer_id, watch_seconds)
  values (target, viewer, least(seconds, 21600, coalesce(clip_duration * 10, 21600)));

  perform public.purge_visitor_slots();
  return true;
end;
$$;

-- The previous app version's paths. Signed-in behavior is unchanged; only the signed-out branch is bounded (see the header).
create or replace function public.record_clip_view(target uuid, clerk_user_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid;
  inserted integer;
begin
  if clerk_user_id is not null then
    select id into viewer
    from public.profiles
    where profiles.clerk_user_id = record_clip_view.clerk_user_id
      and deletion_status = 'active';
  end if;

  if not public.clip_is_visible(target, viewer, true) then
    return;
  end if;

  if viewer is not null then
    insert into public.clip_views (clip_id, viewer_id)
    values (target, viewer)
    on conflict do nothing;
    get diagnostics inserted = row_count;
    if inserted = 0 then
      return;
    end if;
  elsif not public.claim_rate_slot('v:legacyview:' || target::text, 1, 600) then
    return;
  end if;

  perform set_config('dawnclips.allow_counter_write', 'on', true);
  update public.clips
  set views_count = views_count + 1
  where id = target;
end;
$$;

create or replace function public.record_clip_watch(target uuid, clerk_user_id text, seconds integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid;
  clip_duration integer;
begin
  if seconds is null or seconds <= 0 then
    return;
  end if;
  if clerk_user_id is not null then
    select id into viewer
    from public.profiles
    where profiles.clerk_user_id = record_clip_watch.clerk_user_id
      and deletion_status = 'active';
  end if;
  if not public.clip_is_visible(target, viewer, true) then
    return;
  end if;
  if viewer is null and not public.claim_rate_slot('v:legacywatch:' || target::text, 30, 600) then
    return;
  end if;
  select duration into clip_duration from public.clips where id = target;
  insert into public.clip_watch_events (clip_id, viewer_id, watch_seconds)
  values (target, viewer, least(seconds, 21600, coalesce(clip_duration * 10, 21600)));
end;
$$;

create or replace function public.is_blocked_with(other uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select other is not null and exists (
    select 1
    from public.blocks b, (select public.requesting_profile_id() as me) who
    where (b.blocker_id = who.me and b.blocked_id = other)
       or (b.blocker_id = other and b.blocked_id = who.me)
  )
$$;

create or replace function public.profile_relationship(target uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
begin
  if viewer is null or target is null then
    return jsonb_build_object('following', false, 'followed_by', false, 'blocked', false, 'muted', false, 'restricted', false);
  end if;
  return jsonb_build_object(
    'following', exists (
      select 1 from public.follows where follower_id = viewer and following_id = target
    ),
    'followed_by', exists (
      select 1 from public.follows where follower_id = target and following_id = viewer
    ),
    -- Only a block the caller made. A block against the caller is never revealed.
    'blocked', exists (
      select 1 from public.blocks where blocker_id = viewer and blocked_id = target
    ),
    'muted', exists (
      select 1 from public.profile_controls where owner_id = viewer and target_id = target and kind = 'mute'
    ),
    'restricted', exists (
      select 1 from public.profile_controls where owner_id = viewer and target_id = target and kind = 'restrict'
    )
  );
end;
$$;

drop policy if exists clips_select_public on public.clips;
create policy clips_select_public on public.clips
  for select to anon, authenticated
  using (
    status = 'published'
    and visibility = 'public'
    and exists (
      select 1
      from public.profiles p
      join public.profile_settings s on s.profile_id = p.id
      where p.id = clips.user_id
        and p.deleted_at is null
        and p.deletion_status = 'active'
        and s.show_highlights
    )
    and (
      (select public.requesting_profile_id()) is null
      or not public.is_blocked_with(clips.user_id)
    )
  );

drop policy if exists likes_select on public.likes;
create policy likes_select on public.likes
  for select to authenticated
  using (
    user_id = (select public.requesting_profile_id())
    or (
      exists (
        select 1
        from public.clips c
        join public.profiles p on p.id = likes.user_id
        join public.profile_settings s on s.profile_id = p.id
        where c.id = likes.clip_id
          and c.status = 'published'
          and c.visibility = 'public'
          and p.deleted_at is null
          and s.show_likes
      )
      and not public.is_blocked_with(likes.user_id)
    )
  );

drop policy if exists likes_insert_own on public.likes;
create policy likes_insert_own on public.likes
  for insert to authenticated
  with check (
    user_id = (select public.requesting_profile_id())
    and exists (
      select 1 from public.clips c
      where c.id = likes.clip_id
        and not public.is_blocked_with(c.user_id)
        and (
          c.user_id = likes.user_id
          or (c.status = 'published' and c.visibility = 'public')
        )
    )
  );

drop policy if exists comments_select on public.comments;
create policy comments_select on public.comments
  for select to authenticated
  using (
    (
      deleted_at is null
      or user_id = (select public.requesting_profile_id())
    )
    and (
      user_id = (select public.requesting_profile_id())
      or (
        exists (
          select 1
          from public.clips c
          join public.profile_settings s on s.profile_id = comments.user_id
          where c.id = comments.clip_id
            and c.status = 'published'
            and c.visibility = 'public'
            and s.show_comments
        )
        and not public.is_blocked_with(comments.user_id)
      )
    )
  );

drop policy if exists follows_select on public.follows;
create policy follows_select on public.follows
  for select to authenticated
  using (
    follower_id = (select public.requesting_profile_id())
    or following_id = (select public.requesting_profile_id())
    or (
      exists (
        select 1
        from public.profile_settings follower_settings
        join public.profile_settings following_settings
          on following_settings.profile_id = follows.following_id
        where follower_settings.profile_id = follows.follower_id
          and follower_settings.show_following
          and following_settings.show_followers
      )
      and not public.is_blocked_with(follows.follower_id)
      and not public.is_blocked_with(follows.following_id)
    )
  );

drop policy if exists follows_insert_own on public.follows;
create policy follows_insert_own on public.follows
  for insert to authenticated
  with check (
    follower_id = (select public.requesting_profile_id())
    and follower_id <> following_id
    and not public.is_blocked_with(following_id)
  );

revoke all on function public.claim_rate_slot(text, integer, integer) from public, anon, authenticated;
revoke all on function public.purge_visitor_slots() from public, anon, authenticated;
revoke all on function public.record_view_session(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.record_view_session(uuid, text, text, text) to service_role;
revoke all on function public.record_watch_session(uuid, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.record_watch_session(uuid, text, text, text, integer) to service_role;
revoke all on function public.record_clip_view(uuid, text) from public, anon, authenticated;
grant execute on function public.record_clip_view(uuid, text) to service_role;
revoke all on function public.record_clip_watch(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.record_clip_watch(uuid, text, integer) to service_role;
revoke all on function public.is_blocked_with(uuid) from public, anon, authenticated;
grant execute on function public.is_blocked_with(uuid) to anon, authenticated;
revoke all on function public.users_are_blocked(uuid, uuid) from public, anon, authenticated;
revoke all on function public.profile_relationship(uuid) from public, anon, authenticated;
grant execute on function public.profile_relationship(uuid) to anon, authenticated;
