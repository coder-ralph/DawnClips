-- DawnClips schema for Supabase PostgreSQL.
-- Apply in the Supabase SQL editor as a single script.
--
-- Identity: Clerk is the only authentication provider. Policies compare
-- auth.jwt()->>'sub' (the Clerk user id) and never auth.uid(). With Clerk
-- third-party auth, auth.uid() is null, so an auth.uid() policy denies every
-- row or, worse, a "is not null" check does not prove ownership.
--
-- RLS limitations (enforced here, not only in the app):
-- 1. Row policies cannot hide columns. Email, Role ID, Zone ID, and Clerk ids
--    stay on profiles, which has no public SELECT policy. Public pages must
--    call get_public_profile(), which returns only safe fields.
-- 2. Unlisted clips are not selectable through the table API. A policy that
--    allowed unlisted SELECT would also allow listing every unlisted row.
--    Playback of unlisted clips must use a later id-scoped function.
-- 3. The postgres role and the Supabase service role bypass RLS. The SQL
--    editor's default role therefore does not prove a policy works. Test as
--    the Authenticated role. Service-role clients must not also forward a
--    user access token, or Supabase applies that user's RLS instead.
-- 4. A follow row is public only when the follower allows a public following
--    list AND the followee allows a public follower list.
-- 5. Webhook user.deleted must not hard-delete profiles. R2 object keys live
--    on clips, and a database transaction cannot delete Cloudflare objects.

create extension if not exists pgcrypto;

create or replace function public.requesting_clerk_id()
returns text
language sql
stable
as $$
  select nullif(auth.jwt() ->> 'sub', '')
$$;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.reject_reserved_username()
returns trigger
language plpgsql
as $$
begin
  new.username = lower(btrim(new.username));
  new.display_name = btrim(new.display_name);
  if new.username in (
    'admin', 'administrator', 'api', 'clip', 'clips', 'dawnclips', 'explore',
    'help', 'login', 'logout', 'mlbb', 'moderator', 'moonton', 'notifications',
    'official', 'profile', 'settings', 'signin', 'sign-in', 'signup', 'sign-up',
    'support', 'system', 'upload', 'user', 'users'
  ) then
    raise exception 'username reserved' using errcode = '23514';
  end if;
  return new;
end;
$$;

create table public.profiles (
  id uuid primary key default gen_random_uuid(),
  clerk_user_id text not null unique default nullif(auth.jwt() ->> 'sub', ''),
  email text,
  email_verified boolean not null default false,
  display_name text not null,
  username text not null unique,
  avatar_url text,
  avatar_source text not null default 'clerk' check (avatar_source in ('clerk', 'custom')),
  bio text not null default '',
  role_id text,
  zone_id text,
  country text not null default 'PH',
  language text not null default 'en',
  deletion_status text not null default 'active' check (deletion_status in ('active', 'pending_deletion', 'deleted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint profiles_display_name_len check (char_length(display_name) between 1 and 40),
  constraint profiles_username_format check (username ~ '^[a-z0-9_]{3,20}$'),
  constraint profiles_bio_len check (char_length(bio) <= 160),
  constraint profiles_role_id_format check (role_id is null or role_id ~ '^[0-9]{1,12}$'),
  constraint profiles_zone_id_format check (zone_id is null or zone_id ~ '^[0-9]{1,8}$'),
  constraint profiles_country_format check (country ~ '^[A-Z]{2}$'),
  constraint profiles_language_format check (language ~ '^[a-z]{2}(-[A-Z]{2})?$'),
  constraint profiles_avatar_url_len check (avatar_url is null or char_length(avatar_url) <= 500)
);

create table public.profile_settings (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  show_highlights boolean not null default true,
  show_following boolean not null default true,
  show_followers boolean not null default true,
  show_comments boolean not null default true,
  show_likes boolean not null default true,
  in_app_notifications boolean not null default true,
  notify_likes boolean not null default true,
  notify_comments boolean not null default true,
  notify_replies boolean not null default true,
  notify_follows boolean not null default true,
  web_push_enabled boolean not null default false,
  theme text not null default 'dark' check (theme in ('light', 'dark', 'system')),
  autoplay boolean not null default true,
  default_muted boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.clips (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete restrict,
  title text not null,
  description text not null default '',
  r2_object_key text unique,
  video_url text,
  thumbnail_url text,
  thumbnail_object_key text,
  hero_tags text[] not null default '{}',
  duration integer,
  file_size bigint,
  mime_type text,
  status text not null default 'pending' check (status in ('pending', 'processing', 'published', 'failed', 'removed')),
  visibility text not null default 'public' check (visibility in ('public', 'unlisted', 'private')),
  comments_mode text not null default 'everyone' check (comments_mode in ('everyone', 'followers', 'disabled')),
  views_count integer not null default 0,
  likes_count integer not null default 0,
  comments_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clips_title_len check (char_length(title) between 1 and 120),
  constraint clips_description_len check (char_length(description) <= 2000),
  constraint clips_duration_nonnegative check (duration is null or duration >= 0),
  constraint clips_file_size_nonnegative check (file_size is null or file_size >= 0),
  constraint clips_counts_nonnegative check (views_count >= 0 and likes_count >= 0 and comments_count >= 0)
);

create table public.likes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  clip_id uuid not null references public.clips (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (user_id, clip_id)
);

create table public.comments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  clip_id uuid not null references public.clips (id) on delete cascade,
  parent_id uuid references public.comments (id) on delete cascade,
  content text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint comments_content_len check (char_length(content) between 1 and 500)
);

create table public.follows (
  id uuid primary key default gen_random_uuid(),
  follower_id uuid not null references public.profiles (id) on delete cascade,
  following_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (follower_id, following_id),
  constraint follows_no_self check (follower_id <> following_id)
);

create table public.bookmarks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  clip_id uuid not null references public.clips (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (user_id, clip_id)
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  type text not null check (type in ('like', 'comment', 'reply', 'follow')),
  reference_id uuid,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  target_type text not null check (target_type in ('clip', 'comment', 'profile')),
  target_id uuid not null,
  reason text not null check (reason in ('spam', 'harassment', 'hate', 'violence', 'sexual', 'copyright', 'other')),
  description text not null default '',
  status text not null default 'open' check (status in ('open', 'reviewing', 'resolved', 'dismissed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint reports_description_len check (char_length(description) <= 1000)
);

create table public.blocks (
  id uuid primary key default gen_random_uuid(),
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (blocker_id, blocked_id),
  constraint blocks_no_self check (blocker_id <> blocked_id)
);

create table public.account_deletions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete restrict,
  clerk_user_id text not null,
  status text not null default 'pending' check (status in (
    'pending', 'collecting_objects', 'deleting_objects', 'deleting_records', 'deleting_clerk', 'completed', 'failed'
  )),
  r2_object_keys text[] not null default '{}',
  r2_deleted_keys text[] not null default '{}',
  r2_failed_keys text[] not null default '{}',
  last_error text,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create table public.rate_limits (
  bucket text primary key,
  window_start timestamptz not null,
  hit_count integer not null check (hit_count >= 0)
);

create index profiles_created_at_idx on public.profiles (created_at desc);
create index clips_owner_created_idx on public.clips (user_id, created_at desc);
create index clips_public_feed_idx on public.clips (created_at desc)
  where status = 'published' and visibility = 'public';
create index clips_hero_tags_gin on public.clips using gin (hero_tags);
create index likes_clip_idx on public.likes (clip_id);
create index comments_clip_created_idx on public.comments (clip_id, created_at);
create index comments_parent_idx on public.comments (parent_id);
create index follows_following_idx on public.follows (following_id);
create index bookmarks_user_idx on public.bookmarks (user_id, created_at desc);
create index notifications_recipient_idx on public.notifications (recipient_id, is_read, created_at desc);
create index reports_status_idx on public.reports (status, created_at desc);
create index blocks_blocked_idx on public.blocks (blocked_id);

create or replace function public.protect_profile_identity()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    new.clerk_user_id = old.clerk_user_id;
    new.email = old.email;
    new.email_verified = old.email_verified;
    new.deletion_status = old.deletion_status;
    new.deleted_at = old.deleted_at;
    new.created_at = old.created_at;
    if new.avatar_url is distinct from old.avatar_url then
      new.avatar_source = 'custom';
    else
      new.avatar_source = old.avatar_source;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.protect_engagement_counters()
returns trigger
language plpgsql
as $$
begin
  if current_setting('dawnclips.allow_counter_write', true) is distinct from 'on' then
    new.views_count = old.views_count;
    new.likes_count = old.likes_count;
    new.comments_count = old.comments_count;
  end if;
  return new;
end;
$$;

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
  end if;
  return new;
end;
$$;

create or replace function public.enforce_comment_thread()
returns trigger
language plpgsql
as $$
declare
  parent_clip uuid;
begin
  if new.parent_id is null then
    return new;
  end if;
  select clip_id into parent_clip from public.comments where id = new.parent_id;
  if parent_clip is null or parent_clip <> new.clip_id then
    raise exception 'reply must belong to the same clip' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.create_profile_settings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profile_settings (profile_id)
  values (new.id)
  on conflict (profile_id) do nothing;
  return new;
end;
$$;

create trigger profiles_username before insert or update of username, display_name on public.profiles
  for each row execute function public.reject_reserved_username();
create trigger profiles_identity before update on public.profiles
  for each row execute function public.protect_profile_identity();
create trigger profiles_updated before update on public.profiles
  for each row execute function public.set_updated_at();
create trigger profiles_settings after insert on public.profiles
  for each row execute function public.create_profile_settings();
create trigger profile_settings_updated before update on public.profile_settings
  for each row execute function public.set_updated_at();
create trigger clips_counters before update on public.clips
  for each row execute function public.protect_engagement_counters();
create trigger clips_updated before update on public.clips
  for each row execute function public.set_updated_at();
create trigger comments_thread before insert or update on public.comments
  for each row execute function public.enforce_comment_thread();
create trigger comments_updated before update on public.comments
  for each row execute function public.set_updated_at();
create trigger reports_updated before update on public.reports
  for each row execute function public.set_updated_at();
create trigger account_deletions_updated before update on public.account_deletions
  for each row execute function public.set_updated_at();
create trigger notifications_protect before update on public.notifications
  for each row execute function public.protect_notification_update();

create or replace function public.requesting_profile_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id
  from public.profiles
  where clerk_user_id = public.requesting_clerk_id()
    and deletion_status <> 'deleted'
  limit 1
$$;

create or replace function public.users_are_blocked(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.blocks
    where (blocker_id = a and blocked_id = b)
       or (blocker_id = b and blocked_id = a)
  )
$$;

create or replace function public.get_public_profile(lookup text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  row public.profiles;
  settings public.profile_settings;
  is_owner boolean;
  highlights_visible boolean;
  following_visible boolean;
  followers_visible boolean;
begin
  if lookup is null or char_length(lookup) > 40 then
    return null;
  end if;

  select * into row
  from public.profiles
  where deleted_at is null
    and deletion_status = 'active'
    and (id::text = lookup or username = lower(lookup))
  limit 1;

  if not found then
    return null;
  end if;

  if viewer is not null and viewer <> row.id and public.users_are_blocked(viewer, row.id) then
    return null;
  end if;

  select * into settings from public.profile_settings where profile_id = row.id;
  is_owner := viewer = row.id;
  highlights_visible := is_owner or coalesce(settings.show_highlights, true);
  following_visible := is_owner or coalesce(settings.show_following, true);
  followers_visible := is_owner or coalesce(settings.show_followers, true);

  return jsonb_build_object(
    'id', row.id,
    'display_name', row.display_name,
    'username', row.username,
    'avatar_url', row.avatar_url,
    'bio', row.bio,
    'country', row.country,
    'created_at', row.created_at,
    'is_own', is_owner,
    'show_highlights', highlights_visible,
    'show_following', following_visible,
    'show_followers', followers_visible,
    'show_comments', is_owner or coalesce(settings.show_comments, true),
    'show_likes', is_owner or coalesce(settings.show_likes, true),
    'clips_count', case when highlights_visible then (
      select count(*) from public.clips c
      where c.user_id = row.id and c.status = 'published' and c.visibility = 'public'
    ) else null end,
    'followers_count', case when followers_visible then (
      select count(*) from public.follows f where f.following_id = row.id
    ) else null end,
    'following_count', case when following_visible then (
      select count(*) from public.follows f where f.follower_id = row.id
    ) else null end
  );
end;
$$;

create or replace function public.consume_rate_limit(action text, max_hits integer, window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  actor text := public.requesting_clerk_id();
  key text;
  current_window timestamptz;
  current_hits integer;
begin
  if actor is null or action is null or max_hits < 1 or window_seconds < 1 then
    return false;
  end if;
  if char_length(action) > 40 then
    return false;
  end if;

  key := actor || ':' || action;
  select window_start, hit_count into current_window, current_hits
  from public.rate_limits
  where bucket = key
  for update;

  if not found then
    insert into public.rate_limits (bucket, window_start, hit_count)
    values (key, now(), 1);
    return true;
  end if;

  if current_window < now() - make_interval(secs => window_seconds) then
    update public.rate_limits
    set window_start = now(), hit_count = 1
    where bucket = key;
    return true;
  end if;

  if current_hits >= max_hits then
    return false;
  end if;

  update public.rate_limits
  set hit_count = hit_count + 1
  where bucket = key;
  return true;
end;
$$;

revoke all on function public.requesting_clerk_id() from public;
revoke all on function public.requesting_profile_id() from public;
revoke all on function public.users_are_blocked(uuid, uuid) from public;
revoke all on function public.get_public_profile(text) from public;
revoke all on function public.consume_rate_limit(text, integer, integer) from public;
revoke all on function public.create_profile_settings() from public;
revoke all on function public.protect_profile_identity() from public;
revoke all on function public.protect_engagement_counters() from public;
revoke all on function public.protect_notification_update() from public;
revoke all on function public.enforce_comment_thread() from public;
revoke all on function public.reject_reserved_username() from public;
revoke all on function public.set_updated_at() from public;

grant execute on function public.requesting_clerk_id() to anon, authenticated;
grant execute on function public.requesting_profile_id() to anon, authenticated;
grant execute on function public.users_are_blocked(uuid, uuid) to anon, authenticated;
grant execute on function public.get_public_profile(text) to anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to authenticated;

alter table public.profiles enable row level security;
alter table public.profile_settings enable row level security;
alter table public.clips enable row level security;
alter table public.likes enable row level security;
alter table public.comments enable row level security;
alter table public.follows enable row level security;
alter table public.bookmarks enable row level security;
alter table public.notifications enable row level security;
alter table public.reports enable row level security;
alter table public.blocks enable row level security;
alter table public.account_deletions enable row level security;
alter table public.rate_limits enable row level security;

grant usage on schema public to anon, authenticated;

grant select, insert, update on public.profiles to authenticated;
grant select, update on public.profile_settings to authenticated;
grant select on public.clips to anon;
grant select, insert, update on public.clips to authenticated;
grant select, insert, delete on public.likes to authenticated;
grant select, insert, update on public.comments to authenticated;
grant select, insert, delete on public.follows to authenticated;
grant select, insert, delete on public.bookmarks to authenticated;
grant select, update on public.notifications to authenticated;
grant select, insert on public.reports to authenticated;
grant select, insert, delete on public.blocks to authenticated;
grant select on public.account_deletions to authenticated;

create policy profiles_select_own on public.profiles
  for select to authenticated
  using ((select public.requesting_clerk_id()) = clerk_user_id);

create policy profiles_insert_own on public.profiles
  for insert to authenticated
  with check ((select public.requesting_clerk_id()) = clerk_user_id);

create policy profiles_update_own on public.profiles
  for update to authenticated
  using ((select public.requesting_clerk_id()) = clerk_user_id)
  with check ((select public.requesting_clerk_id()) = clerk_user_id);

create policy settings_select_own on public.profile_settings
  for select to authenticated
  using (profile_id = (select public.requesting_profile_id()));

create policy settings_update_own on public.profile_settings
  for update to authenticated
  using (profile_id = (select public.requesting_profile_id()))
  with check (profile_id = (select public.requesting_profile_id()));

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
      or not public.users_are_blocked(clips.user_id, (select public.requesting_profile_id()))
    )
  );

create policy clips_select_own on public.clips
  for select to authenticated
  using (user_id = (select public.requesting_profile_id()));

create policy clips_insert_own on public.clips
  for insert to authenticated
  with check (user_id = (select public.requesting_profile_id()));

create policy clips_update_own on public.clips
  for update to authenticated
  using (user_id = (select public.requesting_profile_id()))
  with check (user_id = (select public.requesting_profile_id()));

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
      and not public.users_are_blocked(likes.user_id, (select public.requesting_profile_id()))
    )
  );

create policy likes_insert_own on public.likes
  for insert to authenticated
  with check (
    user_id = (select public.requesting_profile_id())
    and exists (
      select 1 from public.clips c
      where c.id = likes.clip_id
        and not public.users_are_blocked(c.user_id, likes.user_id)
        and (
          c.user_id = likes.user_id
          or (c.status = 'published' and c.visibility = 'public')
        )
    )
  );

create policy likes_delete_own on public.likes
  for delete to authenticated
  using (user_id = (select public.requesting_profile_id()));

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
        and not public.users_are_blocked(comments.user_id, (select public.requesting_profile_id()))
      )
    )
  );

create policy comments_insert_own on public.comments
  for insert to authenticated
  with check (user_id = (select public.requesting_profile_id()));

create policy comments_update_own on public.comments
  for update to authenticated
  using (user_id = (select public.requesting_profile_id()))
  with check (user_id = (select public.requesting_profile_id()));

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
      and not public.users_are_blocked(follows.follower_id, (select public.requesting_profile_id()))
      and not public.users_are_blocked(follows.following_id, (select public.requesting_profile_id()))
    )
  );

create policy follows_insert_own on public.follows
  for insert to authenticated
  with check (
    follower_id = (select public.requesting_profile_id())
    and follower_id <> following_id
    and not public.users_are_blocked(follower_id, following_id)
  );

create policy follows_delete_own on public.follows
  for delete to authenticated
  using (follower_id = (select public.requesting_profile_id()));

create policy bookmarks_own on public.bookmarks
  for all to authenticated
  using (user_id = (select public.requesting_profile_id()))
  with check (user_id = (select public.requesting_profile_id()));

create policy notifications_select_own on public.notifications
  for select to authenticated
  using (recipient_id = (select public.requesting_profile_id()));

create policy notifications_update_own on public.notifications
  for update to authenticated
  using (recipient_id = (select public.requesting_profile_id()))
  with check (recipient_id = (select public.requesting_profile_id()));

create policy reports_select_own on public.reports
  for select to authenticated
  using (reporter_id = (select public.requesting_profile_id()));

create policy reports_insert_own on public.reports
  for insert to authenticated
  with check (reporter_id = (select public.requesting_profile_id()));

create policy blocks_select_own on public.blocks
  for select to authenticated
  using (blocker_id = (select public.requesting_profile_id()));

create policy blocks_insert_own on public.blocks
  for insert to authenticated
  with check (
    blocker_id = (select public.requesting_profile_id())
    and blocker_id <> blocked_id
  );

create policy blocks_delete_own on public.blocks
  for delete to authenticated
  using (blocker_id = (select public.requesting_profile_id()));

create policy deletions_select_own on public.account_deletions
  for select to authenticated
  using (profile_id = (select public.requesting_profile_id()));

create table public.clip_views (
  clip_id uuid not null references public.clips (id) on delete cascade,
  viewer_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (clip_id, viewer_id)
);

alter table public.clip_views enable row level security;

create or replace function public.clip_is_visible(target uuid, viewer uuid, allow_unlisted boolean)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.id = target
      and c.status = 'published'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (
        (viewer is not null and c.user_id = viewer)
        or (
          s.show_highlights
          and (
            c.visibility = 'public'
            or (allow_unlisted and c.visibility = 'unlisted')
          )
          and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
        )
      )
  )
$$;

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
security invoker
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  lim integer := least(greatest(coalesce(page_limit, 8), 1), 20);
  items jsonb := '[]'::jsonb;
  next_cursor jsonb := null;
  seen integer := 0;
  rec record;
begin
  if feed not in ('foryou', 'following', 'trending', 'latest') then
    raise exception 'invalid feed' using errcode = '22023';
  end if;

  if feed = 'following' and viewer is null then
    return jsonb_build_object('clips', '[]'::jsonb, 'next_cursor', null);
  end if;

  for rec in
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
      c.user_id,
      p.username,
      p.display_name,
      p.avatar_url,
      case
        when feed in ('foryou', 'trending') then
          (c.likes_count * 3 + c.comments_count * 5 + c.views_count)::numeric
          / power(extract(epoch from (now() - c.created_at)) / 3600 + 2, 1.2)
        else null
      end as score
    from public.clips c
    join public.profiles p on p.id = c.user_id
    where c.status = 'published'
      and c.visibility = 'public'
      and exists (
        select 1 from public.profile_settings s
        where s.profile_id = c.user_id and s.show_highlights
      )
      and (feed <> 'trending' or c.created_at > now() - interval '7 days')
      and (
        feed <> 'following'
        or c.user_id in (select following_id from public.follows where follower_id = viewer)
      )
      and (
        case
          when feed in ('foryou', 'trending') then
            cursor_score is null
            or (
              (c.likes_count * 3 + c.comments_count * 5 + c.views_count)::numeric
              / power(extract(epoch from (now() - c.created_at)) / 3600 + 2, 1.2)
            ) < cursor_score
            or (
              (
                (c.likes_count * 3 + c.comments_count * 5 + c.views_count)::numeric
                / power(extract(epoch from (now() - c.created_at)) / 3600 + 2, 1.2)
              ) = cursor_score
              and c.id < cursor_id
            )
          else
            cursor_at is null
            or c.created_at < cursor_at
            or (c.created_at = cursor_at and c.id < cursor_id)
        end
      )
    order by
      case when feed in ('foryou', 'trending') then
        (c.likes_count * 3 + c.comments_count * 5 + c.views_count)::numeric
        / power(extract(epoch from (now() - c.created_at)) / 3600 + 2, 1.2)
      end desc nulls last,
      case when feed in ('latest', 'following') then c.created_at end desc nulls last,
      c.id desc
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
        'user_id', rec.user_id,
        'username', rec.username,
        'display_name', rec.display_name,
        'avatar_url', rec.avatar_url,
        'score', rec.score
      ));
    else
      next_cursor := jsonb_build_object(
        'created_at', rec.created_at,
        'id', rec.id,
        'score', rec.score
      );
    end if;
  end loop;

  return jsonb_build_object('clips', items, 'next_cursor', next_cursor);
end;
$$;

create or replace function public.related_clips(target uuid, page_limit integer default 6)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  tags text[];
  lim integer := least(greatest(coalesce(page_limit, 6), 1), 12);
  items jsonb := '[]'::jsonb;
  rec record;
begin
  select hero_tags into tags from public.clips where id = target;
  for rec in
    select
      c.id,
      c.title,
      c.hero_tags,
      c.views_count,
      c.created_at,
      p.username,
      p.display_name,
      p.avatar_url
    from public.clips c
    join public.profiles p on p.id = c.user_id
    where c.id <> target
      and c.status = 'published'
      and c.visibility = 'public'
      and exists (
        select 1 from public.profile_settings s
        where s.profile_id = c.user_id and s.show_highlights
      )
    order by
      case when tags is not null and c.hero_tags && tags then 0 else 1 end,
      c.created_at desc
    limit lim
  loop
    items := items || jsonb_build_array(jsonb_build_object(
      'id', rec.id,
      'title', rec.title,
      'hero_tags', rec.hero_tags,
      'views_count', rec.views_count,
      'created_at', rec.created_at,
      'username', rec.username,
      'display_name', rec.display_name,
      'avatar_url', rec.avatar_url
    ));
  end loop;
  return items;
end;
$$;

create or replace function public.trending_sidebar()
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  heroes jsonb;
  creators jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(h)), '[]'::jsonb) into heroes
  from (
    select tag as hero_id, count(*) as clip_count
    from public.clips c, unnest(c.hero_tags) as tag
    where c.status = 'published'
      and c.visibility = 'public'
      and c.created_at > now() - interval '7 days'
    group by tag
    order by count(*) desc, tag
    limit 8
  ) h;

  select coalesce(jsonb_agg(row_to_json(cr)), '[]'::jsonb) into creators
  from (
    select p.username, p.display_name, p.avatar_url, count(*) as clip_count
    from public.clips c
    join public.profiles p on p.id = c.user_id
    where c.status = 'published'
      and c.visibility = 'public'
      and c.created_at > now() - interval '7 days'
    group by p.username, p.display_name, p.avatar_url
    order by count(*) desc, p.username
    limit 5
  ) cr;

  return jsonb_build_object('heroes', heroes, 'creators', creators);
end;
$$;

create or replace function public.authorize_clip_playback(target uuid, clerk_user_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid;
  found_clip public.clips;
begin
  if clerk_user_id is not null then
    select id into viewer
    from public.profiles
    where profiles.clerk_user_id = authorize_clip_playback.clerk_user_id
      and deletion_status <> 'deleted';
  end if;

  select * into found_clip from public.clips where id = target;
  if not found or found_clip.r2_object_key is null or found_clip.status = 'removed' then
    return null;
  end if;

  if not (
    (viewer is not null and found_clip.user_id = viewer)
    or public.clip_is_visible(target, viewer, true)
  ) then
    return null;
  end if;

  return (
    select jsonb_build_object(
      'object_key', found_clip.r2_object_key,
      'thumbnail_key', found_clip.thumbnail_object_key,
      'visibility', found_clip.visibility,
      'status', found_clip.status,
      'id', found_clip.id,
      'title', found_clip.title,
      'description', found_clip.description,
      'hero_tags', found_clip.hero_tags,
      'duration', found_clip.duration,
      'thumbnail_url', found_clip.thumbnail_url,
      'views_count', found_clip.views_count,
      'likes_count', found_clip.likes_count,
      'comments_count', found_clip.comments_count,
      'created_at', found_clip.created_at,
      'user_id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url
    )
    from public.profiles p
    where p.id = found_clip.user_id
  );
end;
$$;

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
  end if;

  perform set_config('dawnclips.allow_counter_write', 'on', true);
  update public.clips
  set views_count = views_count + 1
  where id = target;
end;
$$;

revoke all on function public.clip_is_visible(uuid, uuid, boolean) from public;
revoke all on function public.list_feed(text, timestamptz, uuid, numeric, integer) from public;
revoke all on function public.related_clips(uuid, integer) from public;
revoke all on function public.trending_sidebar() from public;
revoke all on function public.authorize_clip_playback(uuid, text) from public;
revoke all on function public.record_clip_view(uuid, text) from public;

grant execute on function public.list_feed(text, timestamptz, uuid, numeric, integer) to anon, authenticated;
grant execute on function public.related_clips(uuid, integer) to anon, authenticated;
grant execute on function public.trending_sidebar() to anon, authenticated;
grant execute on function public.authorize_clip_playback(uuid, text) to service_role;
grant execute on function public.record_clip_view(uuid, text) to service_role;
grant execute on function public.clip_is_visible(uuid, uuid, boolean) to service_role;

-- Phase 3 social actions. Run after schema.sql. Safe to re-run.

create or replace function public.clean_comment(input text)
returns text
language sql
immutable
as $$
  select nullif(btrim(regexp_replace(coalesce(input, ''), '<[^>]*>', '', 'g')), '')
$$;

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
  if kind not in ('like', 'comment', 'reply', 'follow') then
    return;
  end if;
  if public.users_are_blocked(recipient, actor) then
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
  if kind = 'like' and not coalesce(settings.notify_likes, true) then return; end if;
  if kind = 'comment' and not coalesce(settings.notify_comments, true) then return; end if;
  if kind = 'reply' and not coalesce(settings.notify_replies, true) then return; end if;
  if kind = 'follow' and not coalesce(settings.notify_follows, true) then return; end if;

  insert into public.notifications (recipient_id, actor_id, type, reference_id)
  values (recipient, actor, kind, reference);
end;
$$;

create or replace function public.clip_interaction_allowed(target uuid, viewer uuid, for_comment boolean)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  clip public.clips;
begin
  if viewer is null then
    return false;
  end if;
  select * into clip from public.clips where id = target;
  if not found or clip.status = 'removed' or clip.status <> 'published' then
    return false;
  end if;
  if public.users_are_blocked(clip.user_id, viewer) then
    return false;
  end if;
  if clip.user_id <> viewer and not public.clip_is_visible(target, viewer, true) then
    return false;
  end if;
  if for_comment and clip.comments_mode = 'disabled' then
    return false;
  end if;
  if for_comment and clip.comments_mode = 'followers' and clip.user_id <> viewer and not exists (
    select 1 from public.follows
    where follower_id = viewer and following_id = clip.user_id
  ) then
    return false;
  end if;
  return true;
end;
$$;

create or replace function public.set_like(target uuid, should_like boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  changed integer;
  total integer;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if not public.clip_interaction_allowed(target, viewer, false) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  if should_like then
    insert into public.likes (user_id, clip_id)
    values (viewer, target)
    on conflict (user_id, clip_id) do nothing;
    get diagnostics changed = row_count;
    if changed = 1 then
      perform set_config('dawnclips.allow_counter_write', 'on', true);
      update public.clips set likes_count = likes_count + 1 where id = target returning likes_count into total;
      perform public.notify_user((select user_id from public.clips where id = target), viewer, 'like', target);
    else
      select likes_count into total from public.clips where id = target;
    end if;
    return jsonb_build_object('liked', true, 'likes_count', total);
  end if;

  delete from public.likes where user_id = viewer and clip_id = target;
  get diagnostics changed = row_count;
  if changed = 1 then
    perform set_config('dawnclips.allow_counter_write', 'on', true);
    update public.clips set likes_count = greatest(likes_count - 1, 0) where id = target returning likes_count into total;
  else
    select likes_count into total from public.clips where id = target;
  end if;
  return jsonb_build_object('liked', false, 'likes_count', total);
end;
$$;

create or replace function public.set_bookmark(target uuid, should_save boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  changed integer;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if not public.clip_interaction_allowed(target, viewer, false) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  if should_save then
    insert into public.bookmarks (user_id, clip_id)
    values (viewer, target)
    on conflict (user_id, clip_id) do nothing;
    return jsonb_build_object('saved', true);
  end if;

  delete from public.bookmarks where user_id = viewer and clip_id = target;
  get diagnostics changed = row_count;
  return jsonb_build_object('saved', false);
end;
$$;

create or replace function public.set_follow(target uuid, should_follow boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  changed integer;
  total integer;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if target = viewer then
    raise exception 'self follow' using errcode = '23514';
  end if;
  if not exists (
    select 1 from public.profiles
    where id = target and deleted_at is null and deletion_status = 'active'
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if public.users_are_blocked(viewer, target) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  if should_follow then
    insert into public.follows (follower_id, following_id)
    values (viewer, target)
    on conflict (follower_id, following_id) do nothing;
    get diagnostics changed = row_count;
    if changed = 1 then
      perform public.notify_user(target, viewer, 'follow', viewer);
    end if;
  else
    delete from public.follows where follower_id = viewer and following_id = target;
  end if;

  select count(*) into total from public.follows where following_id = target;
  return jsonb_build_object('following', should_follow, 'followers_count', total);
end;
$$;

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

  return jsonb_build_object(
    'id', created.id,
    'content', created.content,
    'parent_id', created.parent_id,
    'created_at', created.created_at,
    'comments_count', total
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

  update public.comments
  set content = clean
  where id = target and user_id = viewer and deleted_at is null
  returning * into updated;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return jsonb_build_object('id', updated.id, 'content', updated.content, 'updated_at', updated.updated_at);
end;
$$;

create or replace function public.delete_comment(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  clip uuid;
  total integer;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;

  update public.comments
  set deleted_at = now(), content = '[deleted]'
  where id = target and user_id = viewer and deleted_at is null
  returning clip_id into clip;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  perform set_config('dawnclips.allow_counter_write', 'on', true);
  update public.clips
  set comments_count = greatest(comments_count - 1, 0)
  where id = clip
  returning comments_count into total;
  return jsonb_build_object('deleted', true, 'comments_count', total);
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
      'deleted', c.deleted_at is not null,
      'is_own', c.user_id = viewer,
      'user_id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url
    ) order by c.created_at)
    from public.comments c
    join public.profiles p on p.id = c.user_id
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
  ), '[]'::jsonb);
end;
$$;

create or replace function public.viewer_clip_flags(ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
begin
  if viewer is null or ids is null then
    return '{}'::jsonb;
  end if;
  return coalesce((
    select jsonb_object_agg(id, jsonb_build_object(
      'liked', exists (select 1 from public.likes where user_id = viewer and clip_id = id),
      'bookmarked', exists (select 1 from public.bookmarks where user_id = viewer and clip_id = id),
      'following', exists (
        select 1 from public.follows f
        join public.clips c on c.user_id = f.following_id
        where f.follower_id = viewer and c.id = id
      )
    ))
    from unnest(ids[1:50]) as id
  ), '{}'::jsonb);
end;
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
    return jsonb_build_object('following', false, 'blocked', false);
  end if;
  return jsonb_build_object(
    'following', exists (
      select 1 from public.follows where follower_id = viewer and following_id = target
    ),
    'blocked', public.users_are_blocked(viewer, target)
  );
end;
$$;

create or replace function public.list_saved_clips(page_limit integer default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  lim integer := least(greatest(coalesce(page_limit, 20), 1), 50);
begin
  if viewer is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id,
      'title', c.title,
      'hero_tags', c.hero_tags,
      'views_count', c.views_count,
      'likes_count', c.likes_count,
      'comments_count', c.comments_count,
      'created_at', c.created_at,
      'saved_at', b.created_at,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url
    ) order by b.created_at desc)
    from public.bookmarks b
    join public.clips c on c.id = b.clip_id
    join public.profiles p on p.id = c.user_id
    where b.user_id = viewer
      and c.status = 'published'
      and (c.user_id = viewer or public.clip_is_visible(c.id, viewer, true))
    limit lim
  ), '[]'::jsonb);
end;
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
      'reference_id', n.reference_id,
      'is_read', n.is_read,
      'created_at', n.created_at,
      'actor_id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url
    ) order by n.created_at desc)
    from (
      select * from public.notifications
      where recipient_id = viewer
      order by created_at desc
      limit lim
    ) n
    left join public.profiles p on p.id = n.actor_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.unread_notification_count()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer
  from public.notifications
  where recipient_id = public.requesting_profile_id()
    and is_read = false
$$;

create or replace function public.mark_notification_read(target uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  update public.notifications
  set is_read = true
  where id = target and recipient_id = viewer;
end;
$$;

create or replace function public.mark_all_notifications_read()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  update public.notifications
  set is_read = true
  where recipient_id = viewer and is_read = false;
end;
$$;

revoke all on function public.clean_comment(text) from public;
revoke all on function public.notify_user(uuid, uuid, text, uuid) from public;
revoke all on function public.clip_interaction_allowed(uuid, uuid, boolean) from public;
revoke all on function public.set_like(uuid, boolean) from public;
revoke all on function public.set_bookmark(uuid, boolean) from public;
revoke all on function public.set_follow(uuid, boolean) from public;
revoke all on function public.add_comment(uuid, uuid, text) from public;
revoke all on function public.edit_comment(uuid, text) from public;
revoke all on function public.delete_comment(uuid) from public;
revoke all on function public.list_comments(uuid) from public;
revoke all on function public.viewer_clip_flags(uuid[]) from public;
revoke all on function public.profile_relationship(uuid) from public;
revoke all on function public.list_saved_clips(integer) from public;
revoke all on function public.list_notifications(integer) from public;
revoke all on function public.unread_notification_count() from public;
revoke all on function public.mark_notification_read(uuid) from public;
revoke all on function public.mark_all_notifications_read() from public;

grant execute on function public.set_like(uuid, boolean) to authenticated;
grant execute on function public.set_bookmark(uuid, boolean) to authenticated;
grant execute on function public.set_follow(uuid, boolean) to authenticated;
grant execute on function public.add_comment(uuid, uuid, text) to authenticated;
grant execute on function public.edit_comment(uuid, text) to authenticated;
grant execute on function public.delete_comment(uuid) to authenticated;
grant execute on function public.list_comments(uuid) to anon, authenticated;
grant execute on function public.viewer_clip_flags(uuid[]) to authenticated;
grant execute on function public.profile_relationship(uuid) to anon, authenticated;
grant execute on function public.list_saved_clips(integer) to authenticated;
grant execute on function public.list_notifications(integer) to authenticated;
grant execute on function public.unread_notification_count() to authenticated;
grant execute on function public.mark_notification_read(uuid) to authenticated;
grant execute on function public.mark_all_notifications_read() to authenticated;

revoke insert, update, delete on public.likes from anon, authenticated;
revoke insert, update, delete on public.comments from anon, authenticated;
revoke insert, update, delete on public.follows from anon, authenticated;
revoke insert, update, delete on public.bookmarks from anon, authenticated;
revoke insert, delete on public.notifications from anon, authenticated;

-- Phase 4 discovery, profile tabs, and settings guards. Run after schema-phase3.sql.

create or replace function public.protect_settings_update()
returns trigger
language plpgsql
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    new.profile_id = old.profile_id;
    new.web_push_enabled = false;
    new.created_at = old.created_at;
  end if;
  return new;
end;
$$;

drop trigger if exists settings_protect on public.profile_settings;
create trigger settings_protect before update on public.profile_settings
  for each row execute function public.protect_settings_update();

create or replace function public.search_explore(
  query text default null,
  hero text default null,
  kind text default 'clips',
  page_limit integer default 12
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  needle text := nullif(left(btrim(coalesce(query, '')), 80), '');
  hero_id text := nullif(lower(btrim(coalesce(hero, ''))), '');
  lim integer := least(greatest(coalesce(page_limit, 12), 1), 24);
begin
  if kind not in ('clips', 'players', 'heroes') then
    raise exception 'invalid search' using errcode = '22023';
  end if;
  if hero_id is not null and hero_id !~ '^[a-z0-9-]{1,40}$' then
    raise exception 'invalid search' using errcode = '22023';
  end if;
  if needle is not null then
    needle := replace(replace(needle, '%', ''), '_', '');
  end if;

  if kind = 'players' then
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'username', p.username,
        'display_name', p.display_name,
        'avatar_url', p.avatar_url,
        'bio', p.bio
      ) order by p.username)
      from (
        select * from public.profiles p
        where p.deleted_at is null
          and p.deletion_status = 'active'
          and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
          and (
            needle is null
            or p.username ilike '%' || needle || '%'
            or p.display_name ilike '%' || needle || '%'
          )
        order by p.username
        limit lim
      ) p
    ), '[]'::jsonb);
  end if;

  if kind = 'heroes' then
    return coalesce((
      select jsonb_agg(jsonb_build_object('hero_id', h.tag, 'clip_count', h.clip_count) order by h.clip_count desc, h.tag)
      from (
        select tag, count(*) as clip_count
        from public.clips c
        join public.profile_settings s on s.profile_id = c.user_id
        cross join lateral unnest(c.hero_tags) as tag
        where c.status = 'published'
          and c.visibility = 'public'
          and s.show_highlights
          and (hero_id is null or tag = hero_id)
          and (needle is null or tag ilike '%' || needle || '%')
          and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
        group by tag
        order by count(*) desc, tag
        limit lim
      ) h
    ), '[]'::jsonb);
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id,
      'title', c.title,
      'hero_tags', c.hero_tags,
      'views_count', c.views_count,
      'likes_count', c.likes_count,
      'created_at', c.created_at,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url
    ) order by c.created_at desc)
    from (
      select c.*
      from public.clips c
      join public.profiles p on p.id = c.user_id
      join public.profile_settings s on s.profile_id = p.id
      where c.status = 'published'
        and c.visibility = 'public'
        and p.deleted_at is null
        and p.deletion_status = 'active'
        and s.show_highlights
        and (hero_id is null or hero_id = any(c.hero_tags))
        and (
          needle is null
          or c.title ilike '%' || needle || '%'
          or p.username ilike '%' || needle || '%'
        )
        and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
      order by c.created_at desc
      limit lim
    ) c
    join public.profiles p on p.id = c.user_id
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
        'id', c.id, 'clip_id', c.clip_id, 'content', c.content, 'created_at', c.created_at, 'title', cl.title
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

revoke all on function public.protect_settings_update() from public;
revoke all on function public.search_explore(text, text, text, integer) from public;
revoke all on function public.profile_activity(uuid, text, integer) from public;
grant execute on function public.search_explore(text, text, text, integer) to anon, authenticated;
grant execute on function public.profile_activity(uuid, text, integer) to anon, authenticated;

-- Phase 5. Run after schema-phase4.sql.

create or replace function public.requesting_profile_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id
  from public.profiles
  where clerk_user_id = public.requesting_clerk_id()
    and deletion_status = 'active'
  limit 1
$$;

create unique index if not exists account_deletions_profile_id_key on public.account_deletions (profile_id);

create or replace function public.public_index()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'clips', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'updated_at', c.updated_at))
      from (
        select c.id, c.updated_at
        from public.clips c
        join public.profiles p on p.id = c.user_id
        join public.profile_settings s on s.profile_id = p.id
        where c.status = 'published'
          and c.visibility = 'public'
          and p.deleted_at is null
          and p.deletion_status = 'active'
          and s.show_highlights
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

revoke all on function public.public_index() from public;
grant execute on function public.public_index() to anon, authenticated;

-- Phase 6. Run after schema-phase5.sql. Safe to re-run.
--
-- Additive only: new nullable columns on public.clips, new tables, new and
-- replaced functions. No existing table, RLS policy or grant is removed or
-- loosened. Adds:
--   * 15-minute clip edit window (enforced in the database)
--   * Pin to profile (one pinned clip per creator)
--   * Clip moments (timestamp tags such as "Savage" or "Lord steal")
--   * Per-clip insights (watch events + engagement series)
--   * A For You ranking that includes your own and followed creators' clips
--   * Feed-shaped rows for Saved, profile tabs and Explore
--   * Public Role ID on profiles (Zone ID stays private)

alter table public.clips add column if not exists published_at timestamptz;
alter table public.clips add column if not exists edited_at timestamptz;
alter table public.clips add column if not exists pinned_at timestamptz;

update public.clips set published_at = created_at where status = 'published' and published_at is null;

create unique index if not exists clips_one_pinned_per_user on public.clips (user_id) where pinned_at is not null;

-- Guards: owners cannot move publication/edit/pin markers by hand, never reset
-- the publication time, and cannot change clip text after the 15-minute window.
-- Security-definer functions (edit_clip, set_clip_pinned) run as the table owner
-- and are exempt, so they are the only supported write path for those columns.
create or replace function public.guard_clip_changes()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' then
    if new.status = 'published' and old.status is distinct from 'published' then
      new.published_at = coalesce(old.published_at, now());
    end if;
    if current_user not in ('service_role', 'postgres', 'supabase_admin') then
      new.published_at = case
        when new.status = 'published' and old.status is distinct from 'published' then coalesce(old.published_at, now())
        else old.published_at
      end;
      new.edited_at = old.edited_at;
      new.pinned_at = old.pinned_at;
      if (
        new.title is distinct from old.title
        or new.description is distinct from old.description
        or new.hero_tags is distinct from old.hero_tags
      ) and old.published_at is not null
        and now() > old.published_at + interval '15 minutes' then
        raise exception 'edit window closed' using errcode = '42501';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_clip_changes on public.clips;
create trigger guard_clip_changes
  before update on public.clips
  for each row execute function public.guard_clip_changes();

-- ---------------------------------------------------------------------------
-- Edit + pin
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
  if char_length(clean_title) not between 1 and 120 or char_length(clean_description) > 2000 then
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
  if now() > coalesce(clip.published_at, clip.created_at) + interval '15 minutes' then
    raise exception 'edit window closed' using errcode = '42501';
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
    'editable_until', coalesce(clip.published_at, clip.created_at) + interval '15 minutes'
  );
end;
$$;

create or replace function public.set_clip_pinned(target uuid, should_pin boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  clip public.clips;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  select * into clip from public.clips where id = target and user_id = viewer for update;
  if not found or clip.status <> 'published' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if should_pin and clip.visibility <> 'public' then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  update public.clips set pinned_at = null where user_id = viewer and pinned_at is not null and id <> target;
  update public.clips set pinned_at = case when should_pin then now() else null end where id = target;
  return jsonb_build_object('pinned', should_pin);
end;
$$;

-- ---------------------------------------------------------------------------
-- Row formatter shared by Saved, profile tabs and Explore
-- ---------------------------------------------------------------------------

create or replace function public.clip_row_json(c public.clips, p public.profiles)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'id', c.id,
    'title', c.title,
    'description', c.description,
    'hero_tags', c.hero_tags,
    'duration', c.duration,
    'thumbnail_url', c.thumbnail_url,
    'views_count', c.views_count,
    'likes_count', c.likes_count,
    'comments_count', c.comments_count,
    'created_at', c.created_at,
    'edited_at', c.edited_at,
    'editable_until', coalesce(c.published_at, c.created_at) + interval '15 minutes',
    'pinned_at', c.pinned_at,
    'visibility', c.visibility,
    'comments_mode', c.comments_mode,
    'user_id', c.user_id,
    'username', p.username,
    'display_name', p.display_name,
    'avatar_url', p.avatar_url
  )
$$;

-- ---------------------------------------------------------------------------
-- NOTE: list_feed, related_clips and trending_sidebar used to run as the caller.
-- clips_select_public joins profiles/profile_settings, whose own RLS only shows
-- the caller's row, so viewers only ever saw their own clips. They now run as
-- definer and apply the visibility, deletion and block rules explicitly.
--
-- For You: everyone, with a freshness base and a boost for your own clips and
-- creators you follow, so new posts are not buried under older viral ones.
-- ---------------------------------------------------------------------------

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
  items jsonb := '[]'::jsonb;
  next_cursor jsonb := null;
  seen integer := 0;
  rec record;
begin
  if feed not in ('foryou', 'following', 'trending', 'latest') then
    raise exception 'invalid feed' using errcode = '22023';
  end if;

  if feed = 'following' and viewer is null then
    return jsonb_build_object('clips', '[]'::jsonb, 'next_cursor', null);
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
        p.username,
        p.display_name,
        p.avatar_url,
        case
          when feed in ('foryou', 'trending') then
            (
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
            / power(extract(epoch from (now() - c.created_at)) / 3600 + 2, 1.2)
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
          where s.profile_id = c.user_id and s.show_highlights
        )
        and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
        and (feed <> 'trending' or c.created_at > now() - interval '7 days')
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
        'username', rec.username,
        'display_name', rec.display_name,
        'avatar_url', rec.avatar_url,
        'score', rec.score
      ));
    else
      next_cursor := jsonb_build_object(
        'created_at', rec.created_at,
        'id', rec.id,
        'score', rec.score
      );
    end if;
  end loop;

  return jsonb_build_object('clips', items, 'next_cursor', next_cursor);
end;
$$;

create or replace function public.related_clips(target uuid, page_limit integer default 6)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  tags text[];
  lim integer := least(greatest(coalesce(page_limit, 6), 1), 12);
  items jsonb := '[]'::jsonb;
  rec record;
begin
  select hero_tags into tags from public.clips where id = target;
  for rec in
    select
      c.id,
      c.title,
      c.hero_tags,
      c.views_count,
      c.created_at,
      p.username,
      p.display_name,
      p.avatar_url
    from public.clips c
    join public.profiles p on p.id = c.user_id
    where c.id <> target
      and c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and exists (
        select 1 from public.profile_settings s
        where s.profile_id = c.user_id and s.show_highlights
      )
    order by
      case when tags is not null and c.hero_tags && tags then 0 else 1 end,
      c.created_at desc
    limit lim
  loop
    items := items || jsonb_build_array(jsonb_build_object(
      'id', rec.id,
      'title', rec.title,
      'hero_tags', rec.hero_tags,
      'views_count', rec.views_count,
      'created_at', rec.created_at,
      'username', rec.username,
      'display_name', rec.display_name,
      'avatar_url', rec.avatar_url
    ));
  end loop;
  return items;
end;
$$;

create or replace function public.trending_sidebar()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  heroes jsonb;
  creators jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(h)), '[]'::jsonb) into heroes
  from (
    select tag as hero_id, count(*) as clip_count
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    cross join lateral unnest(c.hero_tags) as tag
    where c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and c.created_at > now() - interval '7 days'
    group by tag
    order by count(*) desc, tag
    limit 8
  ) h;

  select coalesce(jsonb_agg(row_to_json(cr)), '[]'::jsonb) into creators
  from (
    select p.username, p.display_name, p.avatar_url, count(*) as clip_count
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and c.created_at > now() - interval '7 days'
    group by p.username, p.display_name, p.avatar_url
    order by count(*) desc, p.username
    limit 5
  ) cr;

  return jsonb_build_object('heroes', heroes, 'creators', creators);
end;
$$;

-- ---------------------------------------------------------------------------
-- Saved: full feed-shaped rows so posts can be played in place
-- ---------------------------------------------------------------------------

create or replace function public.list_saved_clips(page_limit integer default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  lim integer := least(greatest(coalesce(page_limit, 20), 1), 50);
begin
  if viewer is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(public.clip_row_json(c, p) || jsonb_build_object('saved_at', b.created_at) order by b.created_at desc)
    from (
      select b.*
      from public.bookmarks b
      where b.user_id = viewer
      order by b.created_at desc
      limit lim
    ) b
    join public.clips c on c.id = b.clip_id
    join public.profiles p on p.id = c.user_id
    where c.status = 'published'
      and (c.user_id = viewer or public.clip_is_visible(c.id, viewer, true))
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- Profile tabs as feed-shaped rows (pinned clip first on Highlights)
-- ---------------------------------------------------------------------------

create or replace function public.profile_clips(target uuid, tab text, page_limit integer default 12)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  owner boolean := viewer is not null and viewer = target;
  settings public.profile_settings;
  lim integer := least(greatest(coalesce(page_limit, 12), 1), 24);
begin
  if tab not in ('highlights', 'liked') then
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

  if tab = 'highlights' then
    return coalesce((
      select jsonb_agg(public.clip_row_json(c, p) order by r.ord)
      from (
        select c.id, row_number() over (order by (c.pinned_at is not null) desc, c.created_at desc) as ord
        from public.clips c
        where c.user_id = target
          and c.status = 'published'
          and (owner or (c.visibility = 'public' and (viewer is null or not public.users_are_blocked(viewer, c.user_id))))
        order by (c.pinned_at is not null) desc, c.created_at desc
        limit lim
      ) r
      join public.clips c on c.id = r.id
      join public.profiles p on p.id = c.user_id
    ), '[]'::jsonb);
  end if;

  return coalesce((
    select jsonb_agg(public.clip_row_json(c, p) order by l.created_at desc)
    from (
      select * from public.likes l
      where l.user_id = target
      order by l.created_at desc
      limit lim * 2
    ) l
    join public.clips c on c.id = l.clip_id
    join public.profiles p on p.id = c.user_id
    where c.status = 'published'
      and (
        c.user_id = viewer
        or (c.visibility = 'public' and (viewer is null or not public.users_are_blocked(viewer, c.user_id)))
      )
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- Explore: one search for clips and players. `tags` are hero ids that the
-- client resolved from a hero name, role or lane typed into the search box.
-- ---------------------------------------------------------------------------

create or replace function public.explore_search(query text default null, tags text[] default null, page_limit integer default 18)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  needle text := nullif(left(btrim(coalesce(query, '')), 80), '');
  safe_tags text[] := coalesce((
    select array_agg(u.t) from (
      select distinct x.t from unnest(coalesce(tags, '{}'::text[])) as x(t)
      where x.t ~ '^[a-z0-9-]{1,40}$'
      limit 60
    ) u
  ), '{}'::text[]);
  has_query boolean;
  lim integer := least(greatest(coalesce(page_limit, 18), 1), 30);
  found_clips jsonb;
  found_players jsonb := '[]'::jsonb;
begin
  if needle is not null then
    needle := replace(replace(needle, '%', ''), '_', '');
    needle := nullif(needle, '');
  end if;
  has_query := needle is not null or array_length(safe_tags, 1) is not null;

  select coalesce(jsonb_agg(public.clip_row_json(c, p) order by r.ord), '[]'::jsonb)
  into found_clips
  from (
    select
      c.id,
      row_number() over (
        order by (c.hero_tags && safe_tags) desc,
          case when has_query then null else (c.likes_count * 3 + c.comments_count * 5 + c.views_count) end desc nulls last,
          c.created_at desc
      ) as ord
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
      and (
        not has_query
        or (c.hero_tags && safe_tags)
        or (
          needle is not null and (
            c.title ilike '%' || needle || '%'
            or c.description ilike '%' || needle || '%'
            or p.username ilike '%' || needle || '%'
            or p.display_name ilike '%' || needle || '%'
          )
        )
      )
    order by 2
    limit lim
  ) r
  join public.clips c on c.id = r.id
  join public.profiles p on p.id = c.user_id;

  if needle is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url,
      'bio', p.bio
    ) order by p.username), '[]'::jsonb)
    into found_players
    from (
      select * from public.profiles p
      where p.deleted_at is null
        and p.deletion_status = 'active'
        and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
        and (p.username ilike '%' || needle || '%' or p.display_name ilike '%' || needle || '%')
      order by p.username
      limit 6
    ) p;
  end if;

  return jsonb_build_object('clips', found_clips, 'players', found_players);
end;
$$;

-- ---------------------------------------------------------------------------
-- Public profile now exposes Role ID. Zone ID is intentionally not returned.
-- ---------------------------------------------------------------------------

create or replace function public.get_public_profile(lookup text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  row public.profiles;
  settings public.profile_settings;
  is_owner boolean;
  highlights_visible boolean;
  following_visible boolean;
  followers_visible boolean;
begin
  if lookup is null or char_length(lookup) > 40 then
    return null;
  end if;

  select * into row
  from public.profiles
  where deleted_at is null
    and deletion_status = 'active'
    and (id::text = lookup or username = lower(lookup))
  limit 1;

  if not found then
    return null;
  end if;

  if viewer is not null and viewer <> row.id and public.users_are_blocked(viewer, row.id) then
    return null;
  end if;

  select * into settings from public.profile_settings where profile_id = row.id;
  is_owner := viewer = row.id;
  highlights_visible := is_owner or coalesce(settings.show_highlights, true);
  following_visible := is_owner or coalesce(settings.show_following, true);
  followers_visible := is_owner or coalesce(settings.show_followers, true);

  return jsonb_build_object(
    'id', row.id,
    'display_name', row.display_name,
    'username', row.username,
    'avatar_url', row.avatar_url,
    'bio', row.bio,
    'role_id', row.role_id,
    'country', row.country,
    'created_at', row.created_at,
    'is_own', is_owner,
    'show_highlights', highlights_visible,
    'show_following', following_visible,
    'show_followers', followers_visible,
    'show_comments', is_owner or coalesce(settings.show_comments, true),
    'show_likes', is_owner or coalesce(settings.show_likes, true),
    'clips_count', case when highlights_visible then (
      select count(*) from public.clips c
      where c.user_id = row.id and c.status = 'published' and c.visibility = 'public'
    ) else null end,
    'followers_count', case when followers_visible then (
      select count(*) from public.follows f where f.following_id = row.id
    ) else null end,
    'following_count', case when following_visible then (
      select count(*) from public.follows f where f.follower_id = row.id
    ) else null end
  );
end;
$$;

-- Clip detail now carries comment mode and edit/pin markers.

create or replace function public.authorize_clip_playback(target uuid, clerk_user_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid;
  found_clip public.clips;
begin
  if clerk_user_id is not null then
    select id into viewer
    from public.profiles
    where profiles.clerk_user_id = authorize_clip_playback.clerk_user_id
      and deletion_status <> 'deleted';
  end if;

  select * into found_clip from public.clips where id = target;
  if not found or found_clip.r2_object_key is null or found_clip.status = 'removed' then
    return null;
  end if;

  if not (
    (viewer is not null and found_clip.user_id = viewer)
    or public.clip_is_visible(target, viewer, true)
  ) then
    return null;
  end if;

  return (
    select jsonb_build_object(
      'object_key', found_clip.r2_object_key,
      'thumbnail_key', found_clip.thumbnail_object_key,
      'visibility', found_clip.visibility,
      'status', found_clip.status,
      'id', found_clip.id,
      'title', found_clip.title,
      'description', found_clip.description,
      'hero_tags', found_clip.hero_tags,
      'duration', found_clip.duration,
      'thumbnail_url', found_clip.thumbnail_url,
      'views_count', found_clip.views_count,
      'likes_count', found_clip.likes_count,
      'comments_count', found_clip.comments_count,
      'comments_mode', found_clip.comments_mode,
      'edited_at', found_clip.edited_at,
      'editable_until', coalesce(found_clip.published_at, found_clip.created_at) + interval '15 minutes',
      'pinned_at', found_clip.pinned_at,
      'created_at', found_clip.created_at,
      'user_id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url
    )
    from public.profiles p
    where p.id = found_clip.user_id
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Moments (timestamp tags)
-- ---------------------------------------------------------------------------

create table if not exists public.clip_moments (
  id uuid primary key default gen_random_uuid(),
  clip_id uuid not null references public.clips (id) on delete cascade,
  at_seconds integer not null check (at_seconds between 0 and 86400),
  label text not null check (char_length(label) between 1 and 24),
  created_at timestamptz not null default now()
);

create index if not exists clip_moments_clip_idx on public.clip_moments (clip_id, at_seconds);
alter table public.clip_moments enable row level security;
revoke all on table public.clip_moments from anon, authenticated;

create or replace function public.list_clip_moments(target uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
begin
  if not (
    public.clip_is_visible(target, viewer, true)
    or exists (select 1 from public.clips where id = target and user_id = viewer and status = 'published')
  ) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', m.id, 'at', m.at_seconds, 'label', m.label) order by m.at_seconds, m.created_at)
    from public.clip_moments m
    where m.clip_id = target
  ), '[]'::jsonb);
end;
$$;

create or replace function public.set_clip_moments(target uuid, moments jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  item jsonb;
  at_value integer;
  label_value text;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if not exists (select 1 from public.clips where id = target and user_id = viewer and status = 'published') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if moments is null or jsonb_typeof(moments) <> 'array' or jsonb_array_length(moments) > 8 then
    raise exception 'invalid clip' using errcode = '22023';
  end if;

  delete from public.clip_moments where clip_id = target;
  for item in select * from jsonb_array_elements(moments) loop
    at_value := (item ->> 'at')::integer;
    label_value := btrim(coalesce(item ->> 'label', ''));
    if at_value is null or at_value < 0 or at_value > 86400 or char_length(label_value) not between 1 and 24 then
      raise exception 'invalid clip' using errcode = '22023';
    end if;
    insert into public.clip_moments (clip_id, at_seconds, label) values (target, at_value, label_value);
  end loop;
  return public.list_clip_moments(target);
end;
$$;

-- ---------------------------------------------------------------------------
-- Insights
-- ---------------------------------------------------------------------------

create table if not exists public.clip_watch_events (
  id bigint generated always as identity primary key,
  clip_id uuid not null references public.clips (id) on delete cascade,
  viewer_id uuid references public.profiles (id) on delete set null,
  watch_seconds integer not null check (watch_seconds between 0 and 21600),
  created_at timestamptz not null default now()
);

create index if not exists clip_watch_events_clip_idx on public.clip_watch_events (clip_id, created_at);
alter table public.clip_watch_events enable row level security;
revoke all on table public.clip_watch_events from anon, authenticated;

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
  select duration into clip_duration from public.clips where id = target;
  insert into public.clip_watch_events (clip_id, viewer_id, watch_seconds)
  values (target, viewer, least(seconds, 21600, coalesce(clip_duration * 10, 21600)));
end;
$$;

create or replace function public.clip_insights(target uuid, days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  span integer := case when days in (7, 30, 90) then days else 30 end;
  today timestamptz := date_trunc('day', now());
  since timestamptz;
  prev_since timestamptz;
  clip public.clips;
  published timestamptz;
  cur jsonb;
  prev jsonb;
  daily jsonb;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  select * into clip from public.clips where id = target and user_id = viewer;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  since := today - ((span - 1) * interval '1 day');
  prev_since := since - (span * interval '1 day');
  published := coalesce(clip.published_at, clip.created_at);

  select jsonb_build_object(
    'plays', (select count(*) from public.clip_watch_events w where w.clip_id = target and w.created_at >= since),
    'viewers', (select count(distinct w.viewer_id) from public.clip_watch_events w where w.clip_id = target and w.created_at >= since),
    'watch_seconds', (select coalesce(sum(w.watch_seconds), 0) from public.clip_watch_events w where w.clip_id = target and w.created_at >= since),
    'likes', (select count(*) from public.likes l where l.clip_id = target and l.created_at >= since),
    'comments', (select count(*) from public.comments m where m.clip_id = target and m.deleted_at is null and m.created_at >= since),
    'saves', (select count(*) from public.bookmarks b where b.clip_id = target and b.created_at >= since)
  ) into cur;

  select jsonb_build_object(
    'plays', (select count(*) from public.clip_watch_events w where w.clip_id = target and w.created_at >= prev_since and w.created_at < since),
    'watch_seconds', (select coalesce(sum(w.watch_seconds), 0) from public.clip_watch_events w where w.clip_id = target and w.created_at >= prev_since and w.created_at < since),
    'likes', (select count(*) from public.likes l where l.clip_id = target and l.created_at >= prev_since and l.created_at < since),
    'comments', (select count(*) from public.comments m where m.clip_id = target and m.deleted_at is null and m.created_at >= prev_since and m.created_at < since),
    'saves', (select count(*) from public.bookmarks b where b.clip_id = target and b.created_at >= prev_since and b.created_at < since)
  ) into prev;

  select coalesce(jsonb_agg(jsonb_build_object(
    'day', d.day::date,
    'plays', (select count(*) from public.clip_watch_events w where w.clip_id = target and w.created_at >= d.day and w.created_at < d.day + interval '1 day'),
    'engagements',
      (select count(*) from public.likes l where l.clip_id = target and l.created_at >= d.day and l.created_at < d.day + interval '1 day')
      + (select count(*) from public.comments m where m.clip_id = target and m.deleted_at is null and m.created_at >= d.day and m.created_at < d.day + interval '1 day')
      + (select count(*) from public.bookmarks b where b.clip_id = target and b.created_at >= d.day and b.created_at < d.day + interval '1 day')
  ) order by d.day), '[]'::jsonb)
  into daily
  from generate_series(since, today, interval '1 day') as d(day);

  return jsonb_build_object(
    'days', span,
    'current', cur,
    'previous', prev,
    'daily', daily,
    'lifetime_views', clip.views_count,
    'lifetime_likes', clip.likes_count,
    'lifetime_comments', clip.comments_count,
    'first_hour', (
      (select count(*) from public.likes l where l.clip_id = target and l.created_at < published + interval '1 hour')
      + (select count(*) from public.comments m where m.clip_id = target and m.deleted_at is null and m.created_at < published + interval '1 hour')
      + (select count(*) from public.bookmarks b where b.clip_id = target and b.created_at < published + interval '1 hour')
    ),
    'first_day', (
      (select count(*) from public.likes l where l.clip_id = target and l.created_at < published + interval '1 day')
      + (select count(*) from public.comments m where m.clip_id = target and m.deleted_at is null and m.created_at < published + interval '1 day')
      + (select count(*) from public.bookmarks b where b.clip_id = target and b.created_at < published + interval '1 day')
    ),
    'tracking_started', (select min(w.created_at) from public.clip_watch_events w where w.clip_id = target)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.guard_clip_changes() from public;
revoke all on function public.edit_clip(uuid, text, text, text[]) from public;
revoke all on function public.set_clip_pinned(uuid, boolean) from public;
revoke all on function public.clip_row_json(public.clips, public.profiles) from public;
revoke all on function public.profile_clips(uuid, text, integer) from public;
revoke all on function public.explore_search(text, text[], integer) from public;
revoke all on function public.list_clip_moments(uuid) from public;
revoke all on function public.set_clip_moments(uuid, jsonb) from public;
revoke all on function public.record_clip_watch(uuid, text, integer) from public;
revoke all on function public.clip_insights(uuid, integer) from public;

grant execute on function public.list_feed(text, timestamptz, uuid, numeric, integer) to anon, authenticated;
grant execute on function public.related_clips(uuid, integer) to anon, authenticated;
grant execute on function public.trending_sidebar() to anon, authenticated;
grant execute on function public.edit_clip(uuid, text, text, text[]) to authenticated;
grant execute on function public.set_clip_pinned(uuid, boolean) to authenticated;
grant execute on function public.profile_clips(uuid, text, integer) to anon, authenticated;
grant execute on function public.explore_search(text, text[], integer) to anon, authenticated;
grant execute on function public.list_clip_moments(uuid) to anon, authenticated;
grant execute on function public.set_clip_moments(uuid, jsonb) to authenticated;
grant execute on function public.record_clip_watch(uuid, text, integer) to service_role;
grant execute on function public.clip_insights(uuid, integer) to authenticated;

-- DawnClips Phase 7: fix viewer_clip_flags.
-- In the earlier definition the unnest alias was called "id", which collided with the "id" column of
-- likes / bookmarks / follows / clips. "clip_id = id" compared a row with its own id, so liked and
-- bookmarked were always false after a refresh (and following was always true).
-- Safe to run more than once. Grants on the function are preserved.

create or replace function public.viewer_clip_flags(ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
begin
  if viewer is null or ids is null then
    return '{}'::jsonb;
  end if;
  return coalesce((
    select jsonb_object_agg(q.cid, jsonb_build_object(
      'liked', exists (select 1 from public.likes l where l.user_id = viewer and l.clip_id = q.cid),
      'bookmarked', exists (select 1 from public.bookmarks b where b.user_id = viewer and b.clip_id = q.cid),
      'following', exists (
        select 1
        from public.clips c
        join public.follows f on f.following_id = c.user_id
        where f.follower_id = viewer and c.id = q.cid
      )
    ))
    from unnest(ids[1:50]) as q(cid)
  ), '{}'::jsonb);
end;
$$;

revoke all on function public.viewer_clip_flags(uuid[]) from public;
grant execute on function public.viewer_clip_flags(uuid[]) to authenticated;

-- DawnClips Phase 8.
-- 1) Custom tags: explore_search also matches part of any tag, so a clip tagged "exp-lane" shows up for "exp".
-- 2) moments_for_clips: moment chips for a page of clips in one call (feed cards show them under the text).
-- Safe to run more than once.

create or replace function public.explore_search(query text default null, tags text[] default null, page_limit integer default 18)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  needle text := nullif(left(btrim(coalesce(query, '')), 80), '');
  safe_tags text[] := coalesce((
    select array_agg(u.t) from (
      select distinct x.t from unnest(coalesce(tags, '{}'::text[])) as x(t)
      where x.t ~ '^[a-z0-9-]{1,40}$'
      limit 60
    ) u
  ), '{}'::text[]);
  tag_needle text := nullif(left(btrim(regexp_replace(lower(coalesce(query, '')), '[^a-z0-9]+', '-', 'g'), '-'), 40), '');
  has_query boolean;
  lim integer := least(greatest(coalesce(page_limit, 18), 1), 30);
  found_clips jsonb;
  found_players jsonb := '[]'::jsonb;
begin
  if needle is not null then
    needle := replace(replace(needle, '%', ''), '_', '');
    needle := nullif(needle, '');
  end if;
  has_query := needle is not null or array_length(safe_tags, 1) is not null;

  select coalesce(jsonb_agg(public.clip_row_json(c, p) order by r.ord), '[]'::jsonb)
  into found_clips
  from (
    select
      c.id,
      row_number() over (
        order by (c.hero_tags && safe_tags) desc,
          case when has_query then null else (c.likes_count * 3 + c.comments_count * 5 + c.views_count) end desc nulls last,
          c.created_at desc
      ) as ord
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
      and (
        not has_query
        or (c.hero_tags && safe_tags)
        or (
          tag_needle is not null and exists (
            select 1 from unnest(c.hero_tags) as x(t) where x.t like '%' || tag_needle || '%'
          )
        )
        or (
          needle is not null and (
            c.title ilike '%' || needle || '%'
            or c.description ilike '%' || needle || '%'
            or p.username ilike '%' || needle || '%'
            or p.display_name ilike '%' || needle || '%'
          )
        )
      )
    order by 2
    limit lim
  ) r
  join public.clips c on c.id = r.id
  join public.profiles p on p.id = c.user_id;

  if needle is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url,
      'bio', p.bio
    ) order by p.username), '[]'::jsonb)
    into found_players
    from (
      select * from public.profiles p
      where p.deleted_at is null
        and p.deletion_status = 'active'
        and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
        and (p.username ilike '%' || needle || '%' or p.display_name ilike '%' || needle || '%')
      order by p.username
      limit 6
    ) p;
  end if;

  return jsonb_build_object('clips', found_clips, 'players', found_players);
end;
$$;

create or replace function public.moments_for_clips(ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
begin
  if ids is null then
    return '{}'::jsonb;
  end if;
  return coalesce((
    select jsonb_object_agg(g.clip_id, g.items)
    from (
      select m.clip_id,
        jsonb_agg(jsonb_build_object('id', m.id, 'at', m.at_seconds, 'label', m.label) order by m.at_seconds, m.created_at) as items
      from public.clip_moments m
      join public.clips c on c.id = m.clip_id
      where m.clip_id = any (ids[1:50])
        and c.status = 'published'
        and (c.visibility = 'public' or c.user_id = viewer)
      group by m.clip_id
    ) g
  ), '{}'::jsonb);
end;
$$;

revoke all on function public.explore_search(text, text[], integer) from public;
revoke all on function public.moments_for_clips(uuid[]) from public;
grant execute on function public.explore_search(text, text[], integer) to anon, authenticated;
grant execute on function public.moments_for_clips(uuid[]) to anon, authenticated;

-- DawnClips Phase 9: let the server (service_role) read and write the tables it uses directly.
-- The app's server routes (delete clip, moderation queue, account deletion) use the service-role key
-- with table queries such as admin.from("clips"). Earlier phases granted table access only to anon and
-- authenticated and granted service_role access to functions only. On projects where the Data API does
-- not grant privileges to new tables automatically, those queries fail with "permission denied for table",
-- which the delete route used to report as "Clip not found".
-- service_role bypasses RLS, so this does not widen what anon or authenticated users can do.
-- Safe to run more than once.

grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Tables created later by the same role get the same access.
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;

-- DawnClips Phase 10: protect clip storage columns from direct writes (R2 storage security patch).
--
-- Why: signed-in users hold a database role (authenticated) with table-level insert and update on public.clips, and
-- the row policies only check ownership of the row. Nothing stopped an owner from writing r2_object_key,
-- thumbnail_object_key, thumbnail_url, file_size, mime_type, user_id or status themselves through the Data API. A
-- hand-edited thumbnail_object_key could point at another user's object, which the server would then sign for
-- playback or delete together with the clip, and a hand-edited status skipped the upload checks.
--
-- What this does:
--   1. Signed-in users can no longer insert clips. The upload routes now insert and update clip rows with the
--      service role (scoped to the verified owner), so the normal upload flow is unchanged.
--   2. guard_clip_storage() runs before every insert and update on public.clips:
--        - For every role, a storage key that is being written must be the key derived from the clip's own owner and
--          id: clips/<user_id>/<id>.mp4 for the video and clips/<user_id>/<id>.jpg for the poster.
--        - For signed-in users (anything but service_role, postgres and supabase_admin), user_id, r2_object_key,
--          thumbnail_object_key, thumbnail_url, file_size, mime_type and status cannot change, and an insert must
--          be a pending clip with no thumbnail_url.
--      Title, description, tags, comments_mode, visibility and the existing edit window are unchanged.
--      Security-definer functions (edit_clip, set_clip_pinned, ...) run as the table owner and are exempt.
--   3. Existing rows are never rewritten. The key rule only applies to a key that is being written, so a legacy row
--      whose keys differ from the derived ones keeps working until its keys are touched. The notice below reports them.
--
-- Run it in the Supabase SQL editor after schema-phase9.sql. Safe to run more than once. Nothing here changes
-- Row Level Security policies, Cloudflare R2 or any environment variable.
--
-- Optional pre-flight (read-only), expect zero rows. Any row listed has stored keys that are not the derived ones:
--   select id, user_id, r2_object_key, thumbnail_object_key
--   from public.clips c
--   where (c.r2_object_key is not null and c.r2_object_key <> 'clips/' || c.user_id || '/' || c.id || '.mp4')
--      or (c.thumbnail_object_key is not null and c.thumbnail_object_key <> 'clips/' || c.user_id || '/' || c.id || '.jpg');

create or replace function public.guard_clip_storage()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  privileged boolean := current_user in ('service_role', 'postgres', 'supabase_admin');
  expected_video text := 'clips/' || new.user_id::text || '/' || new.id::text || '.mp4';
  expected_poster text := 'clips/' || new.user_id::text || '/' || new.id::text || '.jpg';
begin
  if tg_op = 'INSERT' then
    if new.r2_object_key is not null and new.r2_object_key <> expected_video then
      raise exception 'invalid clip storage key' using errcode = '42501';
    end if;
    if new.thumbnail_object_key is not null and new.thumbnail_object_key <> expected_poster then
      raise exception 'invalid clip storage key' using errcode = '42501';
    end if;
    if not privileged and (new.status is distinct from 'pending' or new.thumbnail_url is not null) then
      raise exception 'clip storage fields are managed by the server' using errcode = '42501';
    end if;
    return new;
  end if;

  -- A key may only change to the clip's own derived key (or be cleared), whoever writes it.
  if new.r2_object_key is distinct from old.r2_object_key
     and new.r2_object_key is not null and new.r2_object_key <> expected_video then
    raise exception 'invalid clip storage key' using errcode = '42501';
  end if;
  if new.thumbnail_object_key is distinct from old.thumbnail_object_key
     and new.thumbnail_object_key is not null and new.thumbnail_object_key <> expected_poster then
    raise exception 'invalid clip storage key' using errcode = '42501';
  end if;

  if not privileged and (
    new.user_id is distinct from old.user_id
    or new.r2_object_key is distinct from old.r2_object_key
    or new.thumbnail_object_key is distinct from old.thumbnail_object_key
    or new.thumbnail_url is distinct from old.thumbnail_url
    or new.file_size is distinct from old.file_size
    or new.mime_type is distinct from old.mime_type
    or new.status is distinct from old.status
  ) then
    raise exception 'clip storage fields are managed by the server' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_clip_storage on public.clips;
create trigger guard_clip_storage
  before insert or update on public.clips
  for each row execute function public.guard_clip_storage();

-- Clips are created by the upload route with the service role (service_role keeps its table access from Phase 9).
revoke insert on public.clips from authenticated;

-- Report existing rows whose stored keys are not the derived ones. They are left as they are.
do $$
declare
  mismatched integer;
begin
  select count(*) into mismatched
  from public.clips c
  where (c.r2_object_key is not null and c.r2_object_key <> 'clips/' || c.user_id || '/' || c.id || '.mp4')
     or (c.thumbnail_object_key is not null and c.thumbnail_object_key <> 'clips/' || c.user_id || '/' || c.id || '.jpg');
  if mismatched > 0 then
    raise warning 'DawnClips Phase 10: % clip row(s) store an object key that is not the derived key for their owner and id. The app will not play or delete those objects. Review them with the pre-flight query at the top of this file.', mismatched;
  else
    raise notice 'DawnClips Phase 10: every stored clip object key matches its owner and id.';
  end if;
end;
$$;

-- DawnClips Phase 11: delete comments for real.
--
-- Why: delete_comment() only marked a comment as deleted (deleted_at set, content replaced by '[deleted]'). The row
-- stayed in public.comments, list_comments() kept returning it to its author, and the UI showed a "Comment deleted"
-- tombstone. Replies under a deleted comment were counted but could not be shown to other people.
--
-- What this does:
--   1. delete_comment(target) now deletes the row. Only the author of the comment can delete it (unchanged: there is
--      no moderator or clip-owner path for comments). Replies are removed with it, which is what the existing
--      foreign key already declares (comments.parent_id references comments on delete cascade). Siblings, comments
--      on other clips and every other comment are untouched.
--   2. clips.comments_count drops by the number of live comments removed (the comment and all its replies), not by
--      one. The result also lists the ids that were removed so the UI can drop exactly those.
--   3. One-time clean-up of tombstones created before this change: every row with deleted_at set is deleted, with
--      its replies, and clips.comments_count is reduced by the live replies that go with them. Tombstones were
--      already subtracted from the count when they were created.
--
-- Comments have no files in Cloudflare R2, so nothing outside the database is touched. Run it in the Supabase SQL
-- editor after schema-phase10.sql. Safe to run more than once. Row Level Security, grants and the function signature
-- are unchanged.
--
-- Optional pre-flight (read-only). "tombstones" is how many rows step 3 deletes, "live_replies" how many visible
-- replies are deleted with them:
--   with recursive doomed as (
--     select id, deleted_at from public.comments where deleted_at is not null
--     union
--     select c.id, c.deleted_at from public.comments c join doomed d on c.parent_id = d.id
--   )
--   select count(*) filter (where deleted_at is not null) as tombstones,
--          count(*) filter (where deleted_at is null) as live_replies
--   from doomed;

create or replace function public.delete_comment(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  clip uuid;
  doomed uuid[];
  removed integer;
  total integer;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;

  -- Only the author can delete a comment. A missing comment and someone else's comment look the same to the caller.
  select c.clip_id into clip
  from public.comments c
  where c.id = target and c.user_id = viewer
  for update;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  -- The comment and every reply beneath it, however deep.
  with recursive tree as (
    select id, deleted_at from public.comments where id = target
    union
    select c.id, c.deleted_at from public.comments c join tree t on c.parent_id = t.id
  )
  select array_agg(id), (count(*) filter (where deleted_at is null))::integer
  into doomed, removed
  from tree;

  delete from public.comments where id = any(doomed);

  perform set_config('dawnclips.allow_counter_write', 'on', true);
  update public.clips
  set comments_count = greatest(comments_count - removed, 0)
  where id = clip
  returning comments_count into total;

  return jsonb_build_object('deleted', true, 'comments_count', total, 'removed_ids', to_jsonb(doomed));
end;
$$;

-- One-time clean-up of comments that were only marked as deleted.
do $$
declare
  purged integer;
begin
  perform set_config('dawnclips.allow_counter_write', 'on', true);

  with recursive doomed as (
    select id, clip_id, deleted_at from public.comments where deleted_at is not null
    union
    select c.id, c.clip_id, c.deleted_at from public.comments c join doomed d on c.parent_id = d.id
  ),
  live as (
    select clip_id, (count(*))::integer as n from doomed where deleted_at is null group by clip_id
  )
  update public.clips cl
  set comments_count = greatest(cl.comments_count - live.n, 0)
  from live
  where cl.id = live.clip_id;

  delete from public.comments where deleted_at is not null;
  get diagnostics purged = row_count;
  raise notice 'DawnClips Phase 11: removed % comment(s) that were only marked as deleted.', purged;
end;
$$;

-- DawnClips Phase 12: likes on comments.
--
-- What this adds:
--   1. public.comment_likes: one row per (person, comment). The primary key makes a second like from the same person
--      impossible. Rows are removed automatically with the comment (so deleting a comment, or a whole reply chain,
--      deletes its likes) and with the person's profile.
--   2. public.set_comment_like(target, should_like): the only way to like or unlike. SECURITY DEFINER like set_like():
--      the viewer comes from the verified session, never from the request. It refuses when the comment does not exist
--      or was deleted, when the clip is not one the viewer may interact with (unpublished, private, blocked), when the
--      comment's author and the viewer have blocked each other, and when the comment is not one the viewer can see
--      (author hides comments on their profile). Liking twice, or unliking something not liked, changes nothing.
--      Returns { liked, likes_count }.
--   3. list_comments(target) now also returns likes_count and liked for each comment. Counts are counted from
--      comment_likes, not stored in a counter column, so they cannot drift and need no trigger.
--
-- Row Level Security: enabled on comment_likes. Signed-in people can read only their own rows; nobody can insert,
-- update or delete rows directly (privileges revoked), exactly like public.likes. Anonymous visitors have no access
-- to the table. Run it in the Supabase SQL editor after schema-phase11.sql. Safe to run more than once. Nothing
-- existing is dropped or changed besides the list_comments result (two extra fields).

create table if not exists public.comment_likes (
  user_id uuid not null references public.profiles (id) on delete cascade,
  comment_id uuid not null references public.comments (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, comment_id)
);

create index if not exists comment_likes_comment_idx on public.comment_likes (comment_id);

alter table public.comment_likes enable row level security;

revoke all on public.comment_likes from anon, authenticated;
grant select on public.comment_likes to authenticated;

drop policy if exists comment_likes_select_own on public.comment_likes;
create policy comment_likes_select_own on public.comment_likes
  for select to authenticated
  using (user_id = (select public.requesting_profile_id()));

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
  else
    delete from public.comment_likes where user_id = viewer and comment_id = target;
  end if;

  select count(*)::integer into total from public.comment_likes where comment_id = target;
  return jsonb_build_object('liked', should_like, 'likes_count', total);
end;
$$;

revoke all on function public.set_comment_like(uuid, boolean) from public;
grant execute on function public.set_comment_like(uuid, boolean) to authenticated;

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
      'deleted', c.deleted_at is not null,
      'is_own', c.user_id = viewer,
      'user_id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url,
      'likes_count', (select count(*) from public.comment_likes l where l.comment_id = c.id),
      'liked', viewer is not null and exists (
        select 1 from public.comment_likes l where l.comment_id = c.id and l.user_id = viewer
      )
    ) order by c.created_at)
    from public.comments c
    join public.profiles p on p.id = c.user_id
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
  ), '[]'::jsonb);
end;
$$;

-- DawnClips Phase 13: highest rank (with stars) and favorite roles on the profile.
--
-- What this adds to public.profiles (all three are optional, so every existing profile stays as it is):
--   highest_rank   text      one of the 10 MLBB ranks, stored as a lower-case key:
--                            warrior, elite, master, grandmaster, epic, legend,
--                            mythic, mythical_honor, mythical_glory, mythical_immortal
--   rank_stars     integer   cumulative stars. MLBB only counts them from Mythic up:
--                              mythic 0-24, mythical_honor 25-49, mythical_glory 50-99, mythical_immortal 100-9999.
--                            Must be empty for the lower ranks and when no rank is set.
--   favorite_roles text[]    up to 2 of: tank, fighter, assassin, mage, marksman, support, all_rounder.
--                            No repeats, and all_rounder is always on its own.
--
-- The rules are CHECK constraints, not only form validation: profiles allows signed-in people to update their own row
-- directly, so the database is what actually enforces them. If MLBB changes the star ranges, replace
-- profiles_rank_stars_range in a new phase file.
--
-- get_public_profile() now also returns highest_rank, rank_stars and favorite_roles (public on purpose, like the
-- country). Everything else it returns, and every check it makes, is unchanged. Its grants stay as they were.
--
-- Run it in the Supabase SQL editor BEFORE deploying the code that reads these columns, after schema-phase12.sql.
-- Safe to run more than once. Nothing existing is dropped or changed.

alter table public.profiles add column if not exists highest_rank text;
alter table public.profiles add column if not exists rank_stars integer;
alter table public.profiles add column if not exists favorite_roles text[] not null default '{}';

alter table public.profiles drop constraint if exists profiles_highest_rank_valid;
alter table public.profiles add constraint profiles_highest_rank_valid check (
  highest_rank is null or highest_rank in (
    'warrior', 'elite', 'master', 'grandmaster', 'epic', 'legend',
    'mythic', 'mythical_honor', 'mythical_glory', 'mythical_immortal'
  )
);

alter table public.profiles drop constraint if exists profiles_rank_stars_range;
alter table public.profiles add constraint profiles_rank_stars_range check (
  rank_stars is null or (
    highest_rank is not null and (
      case highest_rank
        when 'mythic' then rank_stars between 0 and 24
        when 'mythical_honor' then rank_stars between 25 and 49
        when 'mythical_glory' then rank_stars between 50 and 99
        when 'mythical_immortal' then rank_stars between 100 and 9999
        else false
      end
    )
  )
);

alter table public.profiles drop constraint if exists profiles_favorite_roles_valid;
alter table public.profiles add constraint profiles_favorite_roles_valid check (
  coalesce(array_ndims(favorite_roles), 1) = 1
  and cardinality(favorite_roles) <= 2
  and favorite_roles <@ array['tank', 'fighter', 'assassin', 'mage', 'marksman', 'support', 'all_rounder']::text[]
  and (cardinality(favorite_roles) < 2 or favorite_roles[1] <> favorite_roles[2])
  and (cardinality(favorite_roles) < 2 or not ('all_rounder' = any (favorite_roles)))
);

create or replace function public.get_public_profile(lookup text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  row public.profiles;
  settings public.profile_settings;
  is_owner boolean;
  highlights_visible boolean;
  following_visible boolean;
  followers_visible boolean;
begin
  if lookup is null or char_length(lookup) > 40 then
    return null;
  end if;

  select * into row
  from public.profiles
  where deleted_at is null
    and deletion_status = 'active'
    and (id::text = lookup or username = lower(lookup))
  limit 1;

  if not found then
    return null;
  end if;

  if viewer is not null and viewer <> row.id and public.users_are_blocked(viewer, row.id) then
    return null;
  end if;

  select * into settings from public.profile_settings where profile_id = row.id;
  is_owner := viewer = row.id;
  highlights_visible := is_owner or coalesce(settings.show_highlights, true);
  following_visible := is_owner or coalesce(settings.show_following, true);
  followers_visible := is_owner or coalesce(settings.show_followers, true);

  return jsonb_build_object(
    'id', row.id,
    'display_name', row.display_name,
    'username', row.username,
    'avatar_url', row.avatar_url,
    'bio', row.bio,
    'role_id', row.role_id,
    'country', row.country,
    'highest_rank', row.highest_rank,
    'rank_stars', row.rank_stars,
    'favorite_roles', to_jsonb(row.favorite_roles),
    'created_at', row.created_at,
    'is_own', is_owner,
    'show_highlights', highlights_visible,
    'show_following', following_visible,
    'show_followers', followers_visible,
    'show_comments', is_owner or coalesce(settings.show_comments, true),
    'show_likes', is_owner or coalesce(settings.show_likes, true),
    'clips_count', case when highlights_visible then (
      select count(*) from public.clips c
      where c.user_id = row.id and c.status = 'published' and c.visibility = 'public'
    ) else null end,
    'followers_count', case when followers_visible then (
      select count(*) from public.follows f where f.following_id = row.id
    ) else null end,
    'following_count', case when following_visible then (
      select count(*) from public.follows f where f.follower_id = row.id
    ) else null end
  );
end;
$$;

-- DawnClips Phase 14: mute, restrict, remove follower, and the follower / following lists.
--
-- Reuses what exists: public.follows (follow / unfollow / remove follower) and public.blocks (block). The only new table
-- is public.profile_controls, one row per (owner, target, kind) with kind 'mute' or 'restrict'. The primary key makes
-- a duplicate row impossible, and a CHECK stops anyone from muting or restricting themselves.
--
-- What each action does (they are NOT interchangeable):
--
--   MUTE      "I do not want to see this person's clips."  Affects only the muter's own view.
--             - Their clips leave the muter's feeds (For you, Following, Trending, Latest), the "related clips" list on a
--               clip page and the suggested creators in the sidebar.
--             - Unchanged: the follow (a muted person can stay followed), their profile, search, direct links, saved and
--               liked lists, comments, and notifications. They are not told.
--
--   RESTRICT  "Limit what this person can do around me, without blocking or unfollowing."  Affects what the restricted
--             person does to the restricter, not what the restricter sees.
--             - Their comments and replies on the restricter's clips, and their replies to the restricter's comments, are
--               visible only to them and to the restricter. Everyone else does not see them. (The comment still counts in
--               comments_count; the person who wrote it is not told that it is hidden.)
--             - Their likes, comments, replies and follows no longer notify the restricter.
--             - Unchanged: follows in both directions, the restricter's feeds, profile visibility, and what the restricted
--               person can see.
--
--   BLOCK     Already existed: neither person sees the other's clips, comments or profile, and neither can follow.
--             New in this phase: blocking also removes follows in BOTH directions and the blocker's own mute / restrict of
--             that person (a trigger on public.blocks, so it holds for every way a block is created). Unblocking does not
--             bring those back. Before this phase a block left old follow rows behind, which kept counting in the totals.
--
--   REMOVE FOLLOWER  Deletes the follow row where someone follows YOU. It does not block or restrict them, does not notify
--             them, and they can follow again. You can only ever remove a follower of your own account.
--
-- Writes go through SECURITY DEFINER functions that identify the caller from the Clerk token (requesting_profile_id), so
-- nobody can change another person's relationships. profile_controls has no INSERT / UPDATE / DELETE grants at all, and its
-- SELECT policy shows a person only their own rows.
--
-- Also here: list_profile_people (followers / following with pagination and the viewer's own follow state, which the
-- Follow back / Following buttons need), list_relationship_profiles (the Blocked / Restricted / Muted settings lists),
-- profile_relationship and viewer_clip_flags now also report followed_by, muted and restricted, and notify_user,
-- list_feed, related_clips, trending_sidebar and list_comments are replaced with versions that honour mute / restrict.
-- Each replacement is the current definition plus the one condition described above.
--
-- Run it in the Supabase SQL editor BEFORE deploying the code that calls these functions, after schema-phase13.sql.
-- Safe to run more than once. No existing row is changed or deleted. (Follow rows that already exist between two people
-- where one blocked the other are left alone; they are cleaned up only when a new block is created.)

create table if not exists public.profile_controls (
  owner_id uuid not null references public.profiles (id) on delete cascade,
  target_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  created_at timestamptz not null default now(),
  primary key (owner_id, target_id, kind),
  constraint profile_controls_kind_valid check (kind in ('mute', 'restrict')),
  constraint profile_controls_no_self check (owner_id <> target_id)
);

create index if not exists profile_controls_target_idx on public.profile_controls (target_id);

alter table public.profile_controls enable row level security;

revoke all on public.profile_controls from anon, authenticated;
grant select on public.profile_controls to authenticated;

drop policy if exists profile_controls_select_own on public.profile_controls;
create policy profile_controls_select_own on public.profile_controls
  for select to authenticated
  using (owner_id = (select public.requesting_profile_id()));

-- A block ends every follow between the two people and the blocker's own mute / restrict of the other person.
create or replace function public.blocks_after_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.follows
  where (follower_id = new.blocker_id and following_id = new.blocked_id)
     or (follower_id = new.blocked_id and following_id = new.blocker_id);
  delete from public.profile_controls
  where owner_id = new.blocker_id and target_id = new.blocked_id;
  return null;
end;
$$;

revoke all on function public.blocks_after_insert() from public;

drop trigger if exists blocks_cleanup on public.blocks;
create trigger blocks_cleanup
  after insert on public.blocks
  for each row execute function public.blocks_after_insert();

create or replace function public.set_profile_control(target uuid, control text, enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if control is null or control not in ('mute', 'restrict') or enabled is null or target is null then
    raise exception 'invalid control' using errcode = '22023';
  end if;
  if target = viewer then
    raise exception 'self action' using errcode = '23514';
  end if;

  if enabled then
    if not exists (
      select 1 from public.profiles
      where id = target and deleted_at is null and deletion_status = 'active'
    ) then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    if public.users_are_blocked(viewer, target) then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    insert into public.profile_controls (owner_id, target_id, kind)
    values (viewer, target, control)
    on conflict (owner_id, target_id, kind) do nothing;
  else
    delete from public.profile_controls
    where owner_id = viewer and target_id = target and kind = control;
  end if;

  return jsonb_build_object('control', control, 'enabled', enabled);
end;
$$;

create or replace function public.remove_follower(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  changed integer;
  total integer;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if target is null or target = viewer then
    raise exception 'self action' using errcode = '23514';
  end if;

  -- Only a follow of the caller's own account can be removed: following_id is always the caller.
  delete from public.follows where follower_id = target and following_id = viewer;
  get diagnostics changed = row_count;

  select count(*) into total from public.follows where following_id = viewer;
  return jsonb_build_object('removed', changed = 1, 'followers_count', total);
end;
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
    'blocked', public.users_are_blocked(viewer, target),
    'muted', exists (
      select 1 from public.profile_controls where owner_id = viewer and target_id = target and kind = 'mute'
    ),
    'restricted', exists (
      select 1 from public.profile_controls where owner_id = viewer and target_id = target and kind = 'restrict'
    )
  );
end;
$$;

create or replace function public.viewer_clip_flags(ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
begin
  if viewer is null or ids is null then
    return '{}'::jsonb;
  end if;
  return coalesce((
    select jsonb_object_agg(q.cid, jsonb_build_object(
      'liked', exists (select 1 from public.likes l where l.user_id = viewer and l.clip_id = q.cid),
      'bookmarked', exists (select 1 from public.bookmarks b where b.user_id = viewer and b.clip_id = q.cid),
      'following', exists (
        select 1
        from public.clips c
        join public.follows f on f.following_id = c.user_id
        where f.follower_id = viewer and c.id = q.cid
      ),
      'muted', exists (
        select 1
        from public.clips c
        join public.profile_controls pc on pc.target_id = c.user_id
        where pc.owner_id = viewer and pc.kind = 'mute' and c.id = q.cid
      ),
      'restricted', exists (
        select 1
        from public.clips c
        join public.profile_controls pc on pc.target_id = c.user_id
        where pc.owner_id = viewer and pc.kind = 'restrict' and c.id = q.cid
      )
    ))
    from unnest(ids[1:50]) as q(cid)
  ), '{}'::jsonb);
end;
$$;

-- Followers / following of a profile, newest first, with the viewer's own follow state per row. Same privacy rules as
-- profile_activity (the person's show_followers / show_following settings, blocks, deleted accounts); the owner always
-- sees their own lists. The cursor is the (created_at, id) of the last row returned.
create or replace function public.list_profile_people(
  target uuid,
  list_kind text,
  cursor_at timestamptz default null,
  cursor_id uuid default null,
  page_limit integer default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  owner boolean := viewer is not null and viewer = target;
  settings public.profile_settings;
  lim integer := least(greatest(coalesce(page_limit, 30), 1), 50);
  people jsonb := '[]'::jsonb;
  next_cursor jsonb := null;
  seen integer := 0;
  last_at timestamptz;
  last_id uuid;
  rec record;
begin
  if list_kind is null or list_kind not in ('followers', 'following') then
    raise exception 'invalid kind' using errcode = '22023';
  end if;
  if target is null or not exists (
    select 1 from public.profiles
    where id = target and deleted_at is null and deletion_status = 'active'
  ) then
    return jsonb_build_object('people', people, 'next_cursor', null);
  end if;
  if viewer is not null and not owner and public.users_are_blocked(viewer, target) then
    return jsonb_build_object('people', people, 'next_cursor', null);
  end if;

  select * into settings from public.profile_settings where profile_id = target;
  if not owner and list_kind = 'following' and not coalesce(settings.show_following, true) then
    return jsonb_build_object('people', people, 'next_cursor', null);
  end if;
  if not owner and list_kind = 'followers' and not coalesce(settings.show_followers, true) then
    return jsonb_build_object('people', people, 'next_cursor', null);
  end if;

  for rec in
    select
      p.id,
      p.username,
      p.display_name,
      p.avatar_url,
      f.created_at as followed_at,
      (viewer is not null and exists (
        select 1 from public.follows v where v.follower_id = viewer and v.following_id = p.id
      )) as following
    from public.follows f
    join public.profiles p on p.id = case when list_kind = 'followers' then f.follower_id else f.following_id end
    where case when list_kind = 'followers' then f.following_id = target else f.follower_id = target end
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
      and (
        cursor_at is null
        or f.created_at < cursor_at
        or (f.created_at = cursor_at and p.id < cursor_id)
      )
    order by f.created_at desc, p.id desc
    limit lim + 1
  loop
    seen := seen + 1;
    if seen <= lim then
      people := people || jsonb_build_array(jsonb_build_object(
        'id', rec.id,
        'username', rec.username,
        'display_name', rec.display_name,
        'avatar_url', rec.avatar_url,
        'following', rec.following,
        'is_self', viewer is not null and rec.id = viewer
      ));
      last_at := rec.followed_at;
      last_id := rec.id;
    else
      next_cursor := jsonb_build_object('created_at', last_at, 'id', last_id);
    end if;
  end loop;

  return jsonb_build_object('people', people, 'next_cursor', next_cursor);
end;
$$;

-- The caller's own Blocked / Muted / Restricted profiles for the settings pages, newest first. Accounts that are deleted
-- or being deleted are not listed. The cursor is the (created_at, id) of the last row returned.
create or replace function public.list_relationship_profiles(
  list_kind text,
  cursor_at timestamptz default null,
  cursor_id uuid default null,
  page_limit integer default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  lim integer := least(greatest(coalesce(page_limit, 30), 1), 50);
  people jsonb := '[]'::jsonb;
  next_cursor jsonb := null;
  seen integer := 0;
  last_at timestamptz;
  last_id uuid;
  rec record;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  if list_kind is null or list_kind not in ('blocked', 'muted', 'restricted') then
    raise exception 'invalid kind' using errcode = '22023';
  end if;

  for rec in
    select p.id, p.username, p.display_name, p.avatar_url, x.created_at as since
    from (
      select b.blocked_id as pid, b.created_at
      from public.blocks b
      where list_kind = 'blocked' and b.blocker_id = viewer
      union all
      select c.target_id as pid, c.created_at
      from public.profile_controls c
      where c.owner_id = viewer
        and c.kind = case list_kind when 'muted' then 'mute' when 'restricted' then 'restrict' else '' end
    ) x
    join public.profiles p on p.id = x.pid
    where p.deleted_at is null
      and p.deletion_status = 'active'
      and (
        cursor_at is null
        or x.created_at < cursor_at
        or (x.created_at = cursor_at and p.id < cursor_id)
      )
    order by x.created_at desc, p.id desc
    limit lim + 1
  loop
    seen := seen + 1;
    if seen <= lim then
      people := people || jsonb_build_array(jsonb_build_object(
        'id', rec.id,
        'username', rec.username,
        'display_name', rec.display_name,
        'avatar_url', rec.avatar_url
      ));
      last_at := rec.since;
      last_id := rec.id;
    else
      next_cursor := jsonb_build_object('created_at', last_at, 'id', last_id);
    end if;
  end loop;

  return jsonb_build_object('people', people, 'next_cursor', next_cursor);
end;
$$;

-- Replacements: the current definition plus the mute / restrict condition described at the top.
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
  if kind not in ('like', 'comment', 'reply', 'follow') then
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
  if kind = 'like' and not coalesce(settings.notify_likes, true) then return; end if;
  if kind = 'comment' and not coalesce(settings.notify_comments, true) then return; end if;
  if kind = 'reply' and not coalesce(settings.notify_replies, true) then return; end if;
  if kind = 'follow' and not coalesce(settings.notify_follows, true) then return; end if;

  insert into public.notifications (recipient_id, actor_id, type, reference_id)
  values (recipient, actor, kind, reference);
end;
$$;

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
  items jsonb := '[]'::jsonb;
  next_cursor jsonb := null;
  seen integer := 0;
  rec record;
begin
  if feed not in ('foryou', 'following', 'trending', 'latest') then
    raise exception 'invalid feed' using errcode = '22023';
  end if;

  if feed = 'following' and viewer is null then
    return jsonb_build_object('clips', '[]'::jsonb, 'next_cursor', null);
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
        p.username,
        p.display_name,
        p.avatar_url,
        case
          when feed in ('foryou', 'trending') then
            (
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
            / power(extract(epoch from (now() - c.created_at)) / 3600 + 2, 1.2)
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
          where s.profile_id = c.user_id and s.show_highlights
        )
        and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
        and (viewer is null or not exists (
          select 1 from public.profile_controls pc
          where pc.owner_id = viewer and pc.target_id = c.user_id and pc.kind = 'mute'
        ))
        and (feed <> 'trending' or c.created_at > now() - interval '7 days')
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
        'username', rec.username,
        'display_name', rec.display_name,
        'avatar_url', rec.avatar_url,
        'score', rec.score
      ));
    else
      next_cursor := jsonb_build_object(
        'created_at', rec.created_at,
        'id', rec.id,
        'score', rec.score
      );
    end if;
  end loop;

  return jsonb_build_object('clips', items, 'next_cursor', next_cursor);
end;
$$;

create or replace function public.related_clips(target uuid, page_limit integer default 6)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  tags text[];
  lim integer := least(greatest(coalesce(page_limit, 6), 1), 12);
  items jsonb := '[]'::jsonb;
  rec record;
begin
  select hero_tags into tags from public.clips where id = target;
  for rec in
    select
      c.id,
      c.title,
      c.hero_tags,
      c.views_count,
      c.created_at,
      p.username,
      p.display_name,
      p.avatar_url
    from public.clips c
    join public.profiles p on p.id = c.user_id
    where c.id <> target
      and c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and (viewer is null or not exists (
        select 1 from public.profile_controls pc
        where pc.owner_id = viewer and pc.target_id = c.user_id and pc.kind = 'mute'
      ))
      and exists (
        select 1 from public.profile_settings s
        where s.profile_id = c.user_id and s.show_highlights
      )
    order by
      case when tags is not null and c.hero_tags && tags then 0 else 1 end,
      c.created_at desc
    limit lim
  loop
    items := items || jsonb_build_array(jsonb_build_object(
      'id', rec.id,
      'title', rec.title,
      'hero_tags', rec.hero_tags,
      'views_count', rec.views_count,
      'created_at', rec.created_at,
      'username', rec.username,
      'display_name', rec.display_name,
      'avatar_url', rec.avatar_url
    ));
  end loop;
  return items;
end;
$$;

create or replace function public.trending_sidebar()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  heroes jsonb;
  creators jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(h)), '[]'::jsonb) into heroes
  from (
    select tag as hero_id, count(*) as clip_count
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    cross join lateral unnest(c.hero_tags) as tag
    where c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and c.created_at > now() - interval '7 days'
    group by tag
    order by count(*) desc, tag
    limit 8
  ) h;

  select coalesce(jsonb_agg(row_to_json(cr)), '[]'::jsonb) into creators
  from (
    select p.username, p.display_name, p.avatar_url, count(*) as clip_count
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and (viewer is null or not exists (
        select 1 from public.profile_controls pc
        where pc.owner_id = viewer and pc.target_id = c.user_id and pc.kind = 'mute'
      ))
      and c.created_at > now() - interval '7 days'
    group by p.username, p.display_name, p.avatar_url
    order by count(*) desc, p.username
    limit 5
  ) cr;

  return jsonb_build_object('heroes', heroes, 'creators', creators);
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
      'deleted', c.deleted_at is not null,
      'is_own', c.user_id = viewer,
      'user_id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url,
      'likes_count', (select count(*) from public.comment_likes l where l.comment_id = c.id),
      'liked', viewer is not null and exists (
        select 1 from public.comment_likes l where l.comment_id = c.id and l.user_id = viewer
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

revoke all on function public.set_profile_control(uuid, text, boolean) from public;
revoke all on function public.remove_follower(uuid) from public;
revoke all on function public.list_profile_people(uuid, text, timestamptz, uuid, integer) from public;
revoke all on function public.list_relationship_profiles(text, timestamptz, uuid, integer) from public;
grant execute on function public.set_profile_control(uuid, text, boolean) to authenticated;
grant execute on function public.remove_follower(uuid) to authenticated;
grant execute on function public.list_profile_people(uuid, text, timestamptz, uuid, integer) to anon, authenticated;
grant execute on function public.list_relationship_profiles(text, timestamptz, uuid, integer) to authenticated;

-- DawnClips Phase 15: photo posts and photo attachments on comments.
--
-- Photo posts are stored in the SAME table as video clips (public.clips) with a new `kind` column ('video' by default,
-- or 'photo'). Likes, comments, bookmarks, notifications, reports, visibility, blocks, mutes, the feed ranking and the
-- viewer all already hang off clips.id, so a second posts table would mean duplicating or forking every one of them.
-- Existing rows become kind = 'video' and nothing else about them changes.
--
-- New tables (no direct access for signed-in users; the server writes with the service role and reads through the
-- SECURITY DEFINER functions below):
--   post_media     the images of a photo post: up to 20, ordered by `position` (0..19, unique per post), with the
--                  declared type, size and pixel size. The R2 key is never stored: it is derived from the owner, the post
--                  and the image id (posts/<owner>/<post>/<image>.<jpg|png|webp>), the same rule as Phase 10 for clips.
--   comment_media  one image per comment (<= 5 MB). A row starts 'pending' when the upload URL is issued, becomes
--                  'verified' when the server has read the uploaded bytes, and 'attached' when add_comment_with_media
--                  links it to the new comment (comment-images/<owner>/<image>.<jpg|png|webp>). Deleting a comment deletes
--                  this row too (on delete cascade); the server deletes the R2 object first (comment_tree_ids lists the
--                  comment and its replies, because delete_comment removes the whole thread).
--
-- Other changes:
--   clips.kind                  guarded: only the server can change it (guard_clip_kind). A photo post has no video key.
--   clips.title                 may be empty for a photo post (the caption is optional); videos still need 1..120.
--   comments.content            may be empty only when the comment has an image (deferred constraint trigger).
--   profile_settings.show_posts new privacy switch for the Posts tab (default on). Photo posts follow show_posts; videos
--                               keep following show_highlights.
--   Replaced, each = the current definition plus the condition described:
--     clip_is_visible, explore_search, public_index, search_explore   kind-aware privacy switch
--     list_feed                   kind-aware switch, kind/cover in the rows, and the page cursor now continues after the
--                                 last clip RETURNED (it used the extra look-ahead row, which skipped one clip per page)
--     related_clips, trending_sidebar, profile_activity               video only
--     authorize_clip_playback     photo posts are authorised too, and the media list is returned
--     clip_row_json               kind, media_count, cover
--     profile_clips               new 'posts' tab; 'highlights' is video only
--     get_public_profile          show_posts, posts_count; clips_count counts videos
--     set_clip_pinned             only videos can be pinned
--     list_comments               returns each comment's image
--   New: add_comment_with_media, comment_tree_ids (service role only).
--
-- Run it in the Supabase SQL editor BEFORE deploying the code that uses it, after schema-phase14.sql. Safe to run more
-- than once. No existing row is changed or deleted. R2 needs no change: the bucket stays private and the new prefixes
-- (posts/, comment-images/) live beside clips/.

-- ---------------------------------------------------------------------------
-- 1. clips.kind
-- ---------------------------------------------------------------------------

alter table public.clips add column if not exists kind text not null default 'video';

alter table public.clips drop constraint if exists clips_kind_valid;
alter table public.clips add constraint clips_kind_valid check (kind in ('video', 'photo'));

-- A photo post has no video or poster object of its own.
alter table public.clips drop constraint if exists clips_kind_storage;
alter table public.clips add constraint clips_kind_storage
  check (kind = 'video' or (r2_object_key is null and thumbnail_object_key is null and video_url is null));

-- The caption of a photo post is optional, so its title (the first line) may be empty. Videos still need 1..120.
alter table public.clips drop constraint if exists clips_title_len;
alter table public.clips add constraint clips_title_len
  check (char_length(title) <= 120 and (kind = 'photo' or char_length(title) >= 1));

create index if not exists clips_owner_kind_idx on public.clips (user_id, kind, created_at desc) where status = 'published';

create or replace function public.guard_clip_kind()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE'
     and new.kind is distinct from old.kind
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'clip kind is managed by the server' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_clip_kind on public.clips;
create trigger guard_clip_kind
  before update on public.clips
  for each row execute function public.guard_clip_kind();

alter table public.profile_settings add column if not exists show_posts boolean not null default true;

-- ---------------------------------------------------------------------------
-- 2. post_media: up to 20 ordered images per photo post
-- ---------------------------------------------------------------------------

create table if not exists public.post_media (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.clips (id) on delete cascade,
  position smallint not null,
  mime_type text not null,
  file_size bigint not null,
  width integer not null,
  height integer not null,
  created_at timestamptz not null default now(),
  constraint post_media_position_range check (position between 0 and 19),
  constraint post_media_mime_valid check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  constraint post_media_size_valid check (file_size > 0 and file_size <= 104857600),
  constraint post_media_dimensions_valid check (width between 1 and 16384 and height between 1 and 16384),
  constraint post_media_unique_position unique (post_id, position)
);

alter table public.post_media enable row level security;
revoke all on public.post_media from anon, authenticated;
grant select, insert, update, delete on public.post_media to service_role;

-- ---------------------------------------------------------------------------
-- 3. comment_media: one image per comment
-- ---------------------------------------------------------------------------

create table if not exists public.comment_media (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  comment_id uuid unique references public.comments (id) on delete cascade,
  status text not null default 'pending',
  mime_type text not null,
  file_size bigint not null,
  width integer not null,
  height integer not null,
  created_at timestamptz not null default now(),
  constraint comment_media_status_valid check (status in ('pending', 'verified', 'attached')),
  constraint comment_media_attached_link check ((status = 'attached') = (comment_id is not null)),
  constraint comment_media_mime_valid check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  constraint comment_media_size_valid check (file_size > 0 and file_size <= 5242880),
  constraint comment_media_dimensions_valid check (width between 1 and 16384 and height between 1 and 16384)
);

create index if not exists comment_media_unattached_idx on public.comment_media (owner_id, created_at) where status <> 'attached';

alter table public.comment_media enable row level security;
revoke all on public.comment_media from anon, authenticated;
grant select, insert, update, delete on public.comment_media to service_role;

-- A comment may have no text only when it carries an image. Checked at commit, because the image is linked right after
-- the comment is inserted (add_comment_with_media).
alter table public.comments drop constraint if exists comments_content_len;
alter table public.comments add constraint comments_content_len check (char_length(content) <= 500);

create or replace function public.check_comment_content()
returns trigger
language plpgsql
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

drop trigger if exists comments_content_required on public.comments;
create constraint trigger comments_content_required
  after insert or update of content on public.comments
  deferrable initially deferred
  for each row execute function public.check_comment_content();

-- ---------------------------------------------------------------------------
-- 4. Helpers (internal: no grants for signed-in users)
-- ---------------------------------------------------------------------------

create or replace function public.clip_media_count(clip uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer from public.post_media where post_id = clip
$$;

create or replace function public.clip_cover_json(clip uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('id', m.id, 'width', m.width, 'height', m.height, 'mime_type', m.mime_type)
  from public.post_media m
  where m.post_id = clip
  order by m.position
  limit 1
$$;

create or replace function public.clip_media_json(clip uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object('id', m.id, 'position', m.position, 'width', m.width, 'height', m.height, 'mime_type', m.mime_type)
    order by m.position
  ), '[]'::jsonb)
  from public.post_media m
  where m.post_id = clip
$$;

-- The comment and every reply beneath it: delete_comment removes them all, so the server needs their ids first to delete
-- the images attached to them from R2. Service role only (the route has already checked that the caller wrote `target`).
create or replace function public.comment_tree_ids(target uuid)
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  with recursive tree as (
    select id from public.comments where id = target
    union
    select c.id from public.comments c join tree t on c.parent_id = t.id
  )
  select coalesce(array_agg(id), '{}'::uuid[]) from tree;
$$;

-- ---------------------------------------------------------------------------
-- 5. Comment with an image
-- ---------------------------------------------------------------------------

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

-- ---------------------------------------------------------------------------
-- 6. Replaced functions (current definition plus the one change listed in the header)
-- ---------------------------------------------------------------------------

create or replace function public.clip_is_visible(target uuid, viewer uuid, allow_unlisted boolean)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.id = target
      and c.status = 'published'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (
        (viewer is not null and c.user_id = viewer)
        or (
          (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
          and (
            c.visibility = 'public'
            or (allow_unlisted and c.visibility = 'unlisted')
          )
          and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
        )
      )
  )
$$;

create or replace function public.clip_row_json(c public.clips, p public.profiles)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'id', c.id,
    'title', c.title,
    'description', c.description,
    'hero_tags', c.hero_tags,
    'duration', c.duration,
    'thumbnail_url', c.thumbnail_url,
    'views_count', c.views_count,
    'likes_count', c.likes_count,
    'comments_count', c.comments_count,
    'created_at', c.created_at,
    'edited_at', c.edited_at,
    'editable_until', coalesce(c.published_at, c.created_at) + interval '15 minutes',
    'pinned_at', c.pinned_at,
    'kind', c.kind,
    'media_count', case when c.kind = 'photo' then public.clip_media_count(c.id) else 0 end,
    'cover', case when c.kind = 'photo' then public.clip_cover_json(c.id) else null end,
    'visibility', c.visibility,
    'comments_mode', c.comments_mode,
    'user_id', c.user_id,
    'username', p.username,
    'display_name', p.display_name,
    'avatar_url', p.avatar_url
  )
$$;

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
            (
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
            / power(extract(epoch from (now() - c.created_at)) / 3600 + 2, 1.2)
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
        and (feed <> 'trending' or c.created_at > now() - interval '7 days')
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
        'created_at', last_at,
        'id', last_id,
        'score', last_score
      );
    end if;
  end loop;

  return jsonb_build_object('clips', items, 'next_cursor', next_cursor);
end;
$$;

create or replace function public.related_clips(target uuid, page_limit integer default 6)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  tags text[];
  lim integer := least(greatest(coalesce(page_limit, 6), 1), 12);
  items jsonb := '[]'::jsonb;
  rec record;
begin
  select hero_tags into tags from public.clips where id = target;
  for rec in
    select
      c.id,
      c.title,
      c.hero_tags,
      c.views_count,
      c.created_at,
      p.username,
      p.display_name,
      p.avatar_url
    from public.clips c
    join public.profiles p on p.id = c.user_id
    where c.id <> target
      and c.kind = 'video'
      and c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and (viewer is null or not exists (
        select 1 from public.profile_controls pc
        where pc.owner_id = viewer and pc.target_id = c.user_id and pc.kind = 'mute'
      ))
      and exists (
        select 1 from public.profile_settings s
        where s.profile_id = c.user_id and s.show_highlights
      )
    order by
      case when tags is not null and c.hero_tags && tags then 0 else 1 end,
      c.created_at desc
    limit lim
  loop
    items := items || jsonb_build_array(jsonb_build_object(
      'id', rec.id,
      'title', rec.title,
      'hero_tags', rec.hero_tags,
      'views_count', rec.views_count,
      'created_at', rec.created_at,
      'username', rec.username,
      'display_name', rec.display_name,
      'avatar_url', rec.avatar_url
    ));
  end loop;
  return items;
end;
$$;

create or replace function public.trending_sidebar()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  heroes jsonb;
  creators jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(h)), '[]'::jsonb) into heroes
  from (
    select tag as hero_id, count(*) as clip_count
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    cross join lateral unnest(c.hero_tags) as tag
    where c.status = 'published'
      and c.kind = 'video'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and c.created_at > now() - interval '7 days'
    group by tag
    order by count(*) desc, tag
    limit 8
  ) h;

  select coalesce(jsonb_agg(row_to_json(cr)), '[]'::jsonb) into creators
  from (
    select p.username, p.display_name, p.avatar_url, count(*) as clip_count
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.status = 'published'
      and c.kind = 'video'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and (viewer is null or not exists (
        select 1 from public.profile_controls pc
        where pc.owner_id = viewer and pc.target_id = c.user_id and pc.kind = 'mute'
      ))
      and c.created_at > now() - interval '7 days'
    group by p.username, p.display_name, p.avatar_url
    order by count(*) desc, p.username
    limit 5
  ) cr;

  return jsonb_build_object('heroes', heroes, 'creators', creators);
end;
$$;

create or replace function public.authorize_clip_playback(target uuid, clerk_user_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid;
  found_clip public.clips;
begin
  if clerk_user_id is not null then
    select id into viewer
    from public.profiles
    where profiles.clerk_user_id = authorize_clip_playback.clerk_user_id
      and deletion_status <> 'deleted';
  end if;

  select * into found_clip from public.clips where id = target;
  if not found or (found_clip.r2_object_key is null and found_clip.kind = 'video') or found_clip.status = 'removed' then
    return null;
  end if;

  if not (
    (viewer is not null and found_clip.user_id = viewer)
    or public.clip_is_visible(target, viewer, true)
  ) then
    return null;
  end if;

  return (
    select jsonb_build_object(
      'kind', found_clip.kind,
      'media', case when found_clip.kind = 'photo' then public.clip_media_json(found_clip.id) else '[]'::jsonb end,
      'object_key', found_clip.r2_object_key,
      'thumbnail_key', found_clip.thumbnail_object_key,
      'visibility', found_clip.visibility,
      'status', found_clip.status,
      'id', found_clip.id,
      'title', found_clip.title,
      'description', found_clip.description,
      'hero_tags', found_clip.hero_tags,
      'duration', found_clip.duration,
      'thumbnail_url', found_clip.thumbnail_url,
      'views_count', found_clip.views_count,
      'likes_count', found_clip.likes_count,
      'comments_count', found_clip.comments_count,
      'comments_mode', found_clip.comments_mode,
      'edited_at', found_clip.edited_at,
      'editable_until', coalesce(found_clip.published_at, found_clip.created_at) + interval '15 minutes',
      'pinned_at', found_clip.pinned_at,
      'created_at', found_clip.created_at,
      'user_id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url
    )
    from public.profiles p
    where p.id = found_clip.user_id
  );
end;
$$;

create or replace function public.profile_clips(target uuid, tab text, page_limit integer default 12)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  owner boolean := viewer is not null and viewer = target;
  settings public.profile_settings;
  lim integer := least(greatest(coalesce(page_limit, 12), 1), 24);
begin
  if tab not in ('highlights', 'posts', 'liked') then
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
  if tab = 'posts' and not owner and not coalesce(settings.show_posts, true) then
    return '[]'::jsonb;
  end if;
  if tab = 'liked' and not owner and not coalesce(settings.show_likes, true) then
    return '[]'::jsonb;
  end if;

  if tab = 'highlights' then
    return coalesce((
      select jsonb_agg(public.clip_row_json(c, p) order by r.ord)
      from (
        select c.id, row_number() over (order by (c.pinned_at is not null) desc, c.created_at desc) as ord
        from public.clips c
        where c.user_id = target
          and c.kind = 'video'
          and c.status = 'published'
          and (owner or (c.visibility = 'public' and (viewer is null or not public.users_are_blocked(viewer, c.user_id))))
        order by (c.pinned_at is not null) desc, c.created_at desc
        limit lim
      ) r
      join public.clips c on c.id = r.id
      join public.profiles p on p.id = c.user_id
    ), '[]'::jsonb);
  end if;

  if tab = 'posts' then
    return coalesce((
      select jsonb_agg(public.clip_row_json(c, p) order by r.ord)
      from (
        select c.id, row_number() over (order by c.created_at desc) as ord
        from public.clips c
        where c.user_id = target
          and c.kind = 'photo'
          and c.status = 'published'
          and (owner or (c.visibility = 'public' and (viewer is null or not public.users_are_blocked(viewer, c.user_id))))
        order by c.created_at desc
        limit lim
      ) r
      join public.clips c on c.id = r.id
      join public.profiles p on p.id = c.user_id
    ), '[]'::jsonb);
  end if;

  return coalesce((
    select jsonb_agg(public.clip_row_json(c, p) order by l.created_at desc)
    from (
      select * from public.likes l
      where l.user_id = target
      order by l.created_at desc
      limit lim * 2
    ) l
    join public.clips c on c.id = l.clip_id
    join public.profiles p on p.id = c.user_id
    where c.status = 'published'
      and (
        c.user_id = viewer
        or (c.visibility = 'public' and (viewer is null or not public.users_are_blocked(viewer, c.user_id)))
      )
  ), '[]'::jsonb);
end;
$$;

create or replace function public.explore_search(query text default null, tags text[] default null, page_limit integer default 18)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  needle text := nullif(left(btrim(coalesce(query, '')), 80), '');
  safe_tags text[] := coalesce((
    select array_agg(u.t) from (
      select distinct x.t from unnest(coalesce(tags, '{}'::text[])) as x(t)
      where x.t ~ '^[a-z0-9-]{1,40}$'
      limit 60
    ) u
  ), '{}'::text[]);
  tag_needle text := nullif(left(btrim(regexp_replace(lower(coalesce(query, '')), '[^a-z0-9]+', '-', 'g'), '-'), 40), '');
  has_query boolean;
  lim integer := least(greatest(coalesce(page_limit, 18), 1), 30);
  found_clips jsonb;
  found_players jsonb := '[]'::jsonb;
begin
  if needle is not null then
    needle := replace(replace(needle, '%', ''), '_', '');
    needle := nullif(needle, '');
  end if;
  has_query := needle is not null or array_length(safe_tags, 1) is not null;

  select coalesce(jsonb_agg(public.clip_row_json(c, p) order by r.ord), '[]'::jsonb)
  into found_clips
  from (
    select
      c.id,
      row_number() over (
        order by (c.hero_tags && safe_tags) desc,
          case when has_query then null else (c.likes_count * 3 + c.comments_count * 5 + c.views_count) end desc nulls last,
          c.created_at desc
      ) as ord
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
      and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
      and (
        not has_query
        or (c.hero_tags && safe_tags)
        or (
          tag_needle is not null and exists (
            select 1 from unnest(c.hero_tags) as x(t) where x.t like '%' || tag_needle || '%'
          )
        )
        or (
          needle is not null and (
            c.title ilike '%' || needle || '%'
            or c.description ilike '%' || needle || '%'
            or p.username ilike '%' || needle || '%'
            or p.display_name ilike '%' || needle || '%'
          )
        )
      )
    order by 2
    limit lim
  ) r
  join public.clips c on c.id = r.id
  join public.profiles p on p.id = c.user_id;

  if needle is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url,
      'bio', p.bio
    ) order by p.username), '[]'::jsonb)
    into found_players
    from (
      select * from public.profiles p
      where p.deleted_at is null
        and p.deletion_status = 'active'
        and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
        and (p.username ilike '%' || needle || '%' or p.display_name ilike '%' || needle || '%')
      order by p.username
      limit 6
    ) p;
  end if;

  return jsonb_build_object('clips', found_clips, 'players', found_players);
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
      select jsonb_agg(jsonb_build_object('id', c.id, 'updated_at', c.updated_at))
      from (
        select c.id, c.updated_at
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

create or replace function public.search_explore(
  query text default null,
  hero text default null,
  kind text default 'clips',
  page_limit integer default 12
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  needle text := nullif(left(btrim(coalesce(query, '')), 80), '');
  hero_id text := nullif(lower(btrim(coalesce(hero, ''))), '');
  lim integer := least(greatest(coalesce(page_limit, 12), 1), 24);
begin
  if kind not in ('clips', 'players', 'heroes') then
    raise exception 'invalid search' using errcode = '22023';
  end if;
  if hero_id is not null and hero_id !~ '^[a-z0-9-]{1,40}$' then
    raise exception 'invalid search' using errcode = '22023';
  end if;
  if needle is not null then
    needle := replace(replace(needle, '%', ''), '_', '');
  end if;

  if kind = 'players' then
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'username', p.username,
        'display_name', p.display_name,
        'avatar_url', p.avatar_url,
        'bio', p.bio
      ) order by p.username)
      from (
        select * from public.profiles p
        where p.deleted_at is null
          and p.deletion_status = 'active'
          and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
          and (
            needle is null
            or p.username ilike '%' || needle || '%'
            or p.display_name ilike '%' || needle || '%'
          )
        order by p.username
        limit lim
      ) p
    ), '[]'::jsonb);
  end if;

  if kind = 'heroes' then
    return coalesce((
      select jsonb_agg(jsonb_build_object('hero_id', h.tag, 'clip_count', h.clip_count) order by h.clip_count desc, h.tag)
      from (
        select tag, count(*) as clip_count
        from public.clips c
        join public.profile_settings s on s.profile_id = c.user_id
        cross join lateral unnest(c.hero_tags) as tag
        where c.status = 'published'
          and c.visibility = 'public'
          and (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
          and (hero_id is null or tag = hero_id)
          and (needle is null or tag ilike '%' || needle || '%')
          and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
        group by tag
        order by count(*) desc, tag
        limit lim
      ) h
    ), '[]'::jsonb);
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id,
      'title', c.title,
      'hero_tags', c.hero_tags,
      'views_count', c.views_count,
      'likes_count', c.likes_count,
      'created_at', c.created_at,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url
    ) order by c.created_at desc)
    from (
      select c.*
      from public.clips c
      join public.profiles p on p.id = c.user_id
      join public.profile_settings s on s.profile_id = p.id
      where c.status = 'published'
        and c.visibility = 'public'
        and p.deleted_at is null
        and p.deletion_status = 'active'
        and (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
        and (hero_id is null or hero_id = any(c.hero_tags))
        and (
          needle is null
          or c.title ilike '%' || needle || '%'
          or p.username ilike '%' || needle || '%'
        )
        and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
      order by c.created_at desc
      limit lim
    ) c
    join public.profiles p on p.id = c.user_id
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
        'id', c.id, 'clip_id', c.clip_id, 'content', c.content, 'created_at', c.created_at, 'title', cl.title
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

create or replace function public.get_public_profile(lookup text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  row public.profiles;
  settings public.profile_settings;
  is_owner boolean;
  highlights_visible boolean;
  following_visible boolean;
  followers_visible boolean;
  posts_visible boolean;
begin
  if lookup is null or char_length(lookup) > 40 then
    return null;
  end if;

  select * into row
  from public.profiles
  where deleted_at is null
    and deletion_status = 'active'
    and (id::text = lookup or username = lower(lookup))
  limit 1;

  if not found then
    return null;
  end if;

  if viewer is not null and viewer <> row.id and public.users_are_blocked(viewer, row.id) then
    return null;
  end if;

  select * into settings from public.profile_settings where profile_id = row.id;
  is_owner := viewer = row.id;
  highlights_visible := is_owner or coalesce(settings.show_highlights, true);
  following_visible := is_owner or coalesce(settings.show_following, true);
  followers_visible := is_owner or coalesce(settings.show_followers, true);
  posts_visible := is_owner or coalesce(settings.show_posts, true);

  return jsonb_build_object(
    'id', row.id,
    'display_name', row.display_name,
    'username', row.username,
    'avatar_url', row.avatar_url,
    'bio', row.bio,
    'role_id', row.role_id,
    'country', row.country,
    'highest_rank', row.highest_rank,
    'rank_stars', row.rank_stars,
    'favorite_roles', to_jsonb(row.favorite_roles),
    'created_at', row.created_at,
    'is_own', is_owner,
    'show_highlights', highlights_visible,
    'show_following', following_visible,
    'show_followers', followers_visible,
    'show_posts', posts_visible,
    'show_comments', is_owner or coalesce(settings.show_comments, true),
    'show_likes', is_owner or coalesce(settings.show_likes, true),
    'clips_count', case when highlights_visible then (
      select count(*) from public.clips c
      where c.user_id = row.id and c.kind = 'video' and c.status = 'published' and c.visibility = 'public'
    ) else null end,
    'posts_count', case when posts_visible then (
      select count(*) from public.clips c
      where c.user_id = row.id and c.kind = 'photo' and c.status = 'published' and c.visibility = 'public'
    ) else null end,
    'followers_count', case when followers_visible then (
      select count(*) from public.follows f where f.following_id = row.id
    ) else null end,
    'following_count', case when following_visible then (
      select count(*) from public.follows f where f.follower_id = row.id
    ) else null end
  );
end;
$$;

create or replace function public.set_clip_pinned(target uuid, should_pin boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  clip public.clips;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  select * into clip from public.clips where id = target and user_id = viewer for update;
  if not found or clip.status <> 'published' or clip.kind <> 'video' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if should_pin and clip.visibility <> 'public' then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  update public.clips set pinned_at = null where user_id = viewer and pinned_at is not null and id <> target;
  update public.clips set pinned_at = case when should_pin then now() else null end where id = target;
  return jsonb_build_object('pinned', should_pin);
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

revoke all on function public.clip_media_count(uuid) from public;
revoke all on function public.clip_cover_json(uuid) from public;
revoke all on function public.clip_media_json(uuid) from public;
revoke all on function public.add_comment_with_media(uuid, uuid, text, uuid) from public;
revoke all on function public.comment_tree_ids(uuid) from public;
revoke all on function public.guard_clip_kind() from public;
revoke all on function public.check_comment_content() from public;
grant execute on function public.add_comment_with_media(uuid, uuid, text, uuid) to authenticated;
grant execute on function public.comment_tree_ids(uuid) to service_role;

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

-- Phase 19: real-time comments and notifications.
-- Run after schema-phase18.sql. Safe to run more than once. No table, column, policy or row is changed.
--
-- Open pages keep comments and notifications in step across devices: a change made on a phone shows up on a laptop
-- signed in to the same account (and a new comment appears for everyone reading the clip) without a refresh. The page
-- listens with Supabase Realtime ("Postgres changes") and, when something changes, loads the data again through the
-- same API as before, so what each person sees is still decided by the existing functions and row-level security.
--
-- Realtime only reports changes to tables that are in the `supabase_realtime` publication. This adds the two it needs:
--   public.comments        new and edited comments (the page filters by clip)
--   public.notifications   a new notification, or one marked as read (the page filters by recipient)
-- Row-level security still applies to every change that is sent: a person only receives rows they could select.
--
-- Nothing breaks if this is not run: the pages fall back to checking again every few seconds. It does nothing when the
-- publication does not exist (Realtime not enabled on this database) or already covers every table.

do $$
declare
  wanted text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'supabase_realtime does not exist: Realtime is not enabled here, nothing to add.';
    return;
  end if;
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and puballtables) then
    return;
  end if;
  foreach wanted in array array['comments', 'notifications'] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = wanted
    ) then
      execute format('alter publication supabase_realtime add table public.%I', wanted);
    end if;
  end loop;
end;
$$;

-- Phase 20: owner-only admin settings (storage limit, alerts, upload pause).
-- Run after schema-phase19.sql. Safe to run more than once. Adds one table and one row; nothing existing is changed.
--
-- The admin dashboard (/admin, owner only) lets the owner set their own R2 storage limit on top of the free allowance
-- from R2_FREE_ALLOWANCE_GB, choose what happens when it is reached (alert only, or alert and pause new uploads), and
-- turn on a warning level and browser alerts. One row holds all of it:
--
--   admin_settings   a single row (id is always true).
--     storage_limit_bytes   null = use the default (R2_FREE_ALLOWANCE_GB).
--     limit_action          'alert' or 'block_uploads'.
--     alert_browser         send alerts as a browser notification (Web Push to the owner's subscribed browsers).
--     warning_enabled / warning_bytes   an earlier level that sends a reminder; the value is kept while it is off.
--     usage / usage_checked_at   the last bucket measurement the server took (totals only, no object names). The upload
--                           check, the alerts and the dashboard all read this one measurement, so they always agree.
--     warning_notified_at / limit_notified_at   set once when a level is crossed and cleared when usage drops below it,
--                           which is what stops the same alert being sent again and again.
--
-- Server only: row-level security is on, there is no policy, and neither anon nor authenticated has any grant, so the
-- browser can never read or change it. The server (service role) checks that the caller is the owner before touching it.

create table if not exists public.admin_settings (
  id boolean primary key default true,
  storage_limit_bytes bigint,
  limit_action text not null default 'alert',
  alert_browser boolean not null default false,
  warning_enabled boolean not null default false,
  warning_bytes bigint,
  usage jsonb,
  usage_checked_at timestamptz,
  warning_notified_at timestamptz,
  limit_notified_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint admin_settings_single_row check (id),
  constraint admin_settings_action check (limit_action in ('alert', 'block_uploads')),
  constraint admin_settings_limit_range check (storage_limit_bytes is null or storage_limit_bytes between 1000000 and 100000000000000),
  constraint admin_settings_warning_range check (warning_bytes is null or warning_bytes between 1000000 and 100000000000000)
);

insert into public.admin_settings (id) values (true) on conflict (id) do nothing;

alter table public.admin_settings enable row level security;
revoke all on public.admin_settings from anon, authenticated;
grant select, insert, update on public.admin_settings to service_role;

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

-- ---------------------------------------------------------------------------
-- DawnClips Phase 22: tags keep the capitalisation and spacing they were written with
--
-- Until now a custom tag was stored as a lowercase slug ("MLBBMemories" -> "mlbbmemories") and shown title-cased with
-- spaces ("Dawnclips Update"). From now on clips.hero_tags holds the text exactly as written ("MLBBMemories",
-- "Dawn Clips Update", "Dawn-Clips-Update"); hero tags are still the hero id ("terizla", "lapu-lapu").
--
--   * clips.hero_tag_keys is the same list lower-cased (generated, so it can never drift). Everything that matches or
--     counts tags (related clips, trending, explore search and filters) uses it, so "FanArt" and "fanart" are one tag.
--   * edit_clip accepts letters, numbers, spaces and hyphens, and rejects two tags that differ only by case.
--   * Tags saved before this phase are rewritten ONCE, to the text they were already shown as ("exp-lane" ->
--     "Exp Lane"); hero ids are left alone. Their original capitalisation was never stored, so it cannot be restored:
--     editing the post and typing the tag again keeps the exact text from then on.
--
-- Additive and safe to run again (the rewrite only runs the first time, while hero_tag_keys does not exist yet).
-- Run it in the Supabase SQL editor BEFORE deploying the code that goes with it.
-- ---------------------------------------------------------------------------

create or replace function public.tag_keys(tags text[])
returns text[]
language sql
immutable
parallel safe
set search_path = public
as $$
  select coalesce(array_agg(lower(x.t) order by x.ord), '{}'::text[])
  from unnest(tags) with ordinality as x(t, ord)
$$;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'clips' and column_name = 'hero_tag_keys'
  ) then
    update public.clips c
    set hero_tags = (
      select array_agg(
        case
          when x.t = any (array[
    'tigreal', 'akai', 'franco', 'minotaur', 'lolita', 'johnson', 'grock', 'hylos',
    'uranus', 'belerick', 'khufra', 'baxia', 'atlas', 'gloo', 'edith', 'fredrinn',
    'chip', 'balmond', 'alucard', 'bane', 'zilong', 'freya', 'chou', 'sun',
    'alpha', 'ruby', 'hilda', 'lapu-lapu', 'jawhead', 'martis', 'aldous', 'leomord',
    'thamuz', 'minsitthar', 'badang', 'guinevere', 'terizla', 'x-borg', 'dyroth', 'silvanna',
    'yu-zhong', 'khaleed', 'paquito', 'phoveus', 'aulus', 'yin', 'julian', 'arlott',
    'cici', 'saber', 'karina', 'fanny', 'hayabusa', 'natalia', 'lancelot', 'gusion',
    'helcurt', 'selena', 'hanzo', 'kadita', 'ling', 'benedetta', 'aamon', 'joy',
    'nolan', 'alice', 'nana', 'eudora', 'gord', 'kagura', 'cyclops', 'vexana',
    'aurora', 'harley', 'odette', 'zhask', 'pharsa', 'valir', 'change', 'lunox',
    'harith', 'esmeralda', 'lylia', 'cecilion', 'luo-yi', 'yve', 'xavier', 'novaria',
    'miya', 'bruno', 'clint', 'layla', 'moskov', 'yi-sun-shin', 'lesley', 'karrie',
    'irithel', 'hanabi', 'claude', 'granger', 'wanwan', 'brody', 'beatrix', 'natan',
    'melissa', 'ixia', 'rafaela', 'diggie', 'estes', 'angela', 'faramis', 'mathilda',
    'floryn', 'carmilla', 'kaja'
          ]) then x.t
          else initcap(replace(x.t, '-', ' '))
        end
        order by x.ord
      )
      from unnest(c.hero_tags) with ordinality as x(t, ord)
    )
    where exists (
      select 1 from unnest(c.hero_tags) as y(t) where y.t ~ '^[a-z0-9-]+$'
    );

    alter table public.clips
      add column hero_tag_keys text[] generated always as (public.tag_keys(hero_tags)) stored;
  end if;
end;
$$;

create index if not exists clips_hero_tag_keys_gin on public.clips using gin (hero_tag_keys);

create or replace function public.related_clips(target uuid, page_limit integer default 6)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  tags text[];
  lim integer := least(greatest(coalesce(page_limit, 6), 1), 12);
  items jsonb := '[]'::jsonb;
  rec record;
begin
  select hero_tag_keys into tags from public.clips where id = target;
  for rec in
    select
      c.id,
      c.title,
      c.hero_tags,
      c.views_count,
      c.created_at,
      p.username,
      p.display_name,
      p.avatar_url
    from public.clips c
    join public.profiles p on p.id = c.user_id
    where c.id <> target
      and c.kind = 'video'
      and c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and (viewer is null or not exists (
        select 1 from public.profile_controls pc
        where pc.owner_id = viewer and pc.target_id = c.user_id and pc.kind = 'mute'
      ))
      and exists (
        select 1 from public.profile_settings s
        where s.profile_id = c.user_id and s.show_highlights
      )
    order by
      case when tags is not null and c.hero_tag_keys && tags then 0 else 1 end,
      c.created_at desc
    limit lim
  loop
    items := items || jsonb_build_array(jsonb_build_object(
      'id', rec.id,
      'title', rec.title,
      'hero_tags', rec.hero_tags,
      'views_count', rec.views_count,
      'created_at', rec.created_at,
      'username', rec.username,
      'display_name', rec.display_name,
      'avatar_url', rec.avatar_url
    ));
  end loop;
  return items;
end;
$$;

create or replace function public.trending_sidebar()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  heroes jsonb;
  creators jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(h)), '[]'::jsonb) into heroes
  from (
    select mode() within group (order by tag) as hero_id, count(*) as clip_count
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    cross join lateral unnest(c.hero_tags) as tag
    where c.status = 'published'
      and c.kind = 'video'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and c.created_at > now() - interval '7 days'
    group by lower(tag)
    order by count(*) desc, lower(tag)
    limit 8
  ) h;

  select coalesce(jsonb_agg(row_to_json(cr)), '[]'::jsonb) into creators
  from (
    select p.username, p.display_name, p.avatar_url, count(*) as clip_count
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.status = 'published'
      and c.kind = 'video'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and (viewer is null or not exists (
        select 1 from public.profile_controls pc
        where pc.owner_id = viewer and pc.target_id = c.user_id and pc.kind = 'mute'
      ))
      and c.created_at > now() - interval '7 days'
    group by p.username, p.display_name, p.avatar_url
    order by count(*) desc, p.username
    limit 5
  ) cr;

  return jsonb_build_object('heroes', heroes, 'creators', creators);
end;
$$;

create or replace function public.explore_search(query text default null, tags text[] default null, page_limit integer default 18)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  needle text := nullif(left(btrim(coalesce(query, '')), 80), '');
  safe_tags text[] := coalesce((
    select array_agg(u.t) from (
      select distinct lower(x.t) as t from unnest(coalesce(tags, '{}'::text[])) as x(t)
      where lower(x.t) ~ '^[a-z0-9 -]{1,40}$'
      limit 60
    ) u
  ), '{}'::text[]);
  tag_needle text := nullif(left(regexp_replace(lower(coalesce(query, '')), '[^a-z0-9]+', '', 'g'), 40), '');
  has_query boolean;
  lim integer := least(greatest(coalesce(page_limit, 18), 1), 30);
  found_clips jsonb;
  found_players jsonb := '[]'::jsonb;
begin
  if needle is not null then
    needle := replace(replace(needle, '%', ''), '_', '');
    needle := nullif(needle, '');
  end if;
  has_query := needle is not null or array_length(safe_tags, 1) is not null;

  select coalesce(jsonb_agg(public.clip_row_json(c, p) order by r.ord), '[]'::jsonb)
  into found_clips
  from (
    select
      c.id,
      row_number() over (
        order by (c.hero_tag_keys && safe_tags) desc,
          case when has_query then null else (c.likes_count * 3 + c.comments_count * 5 + c.views_count) end desc nulls last,
          c.created_at desc
      ) as ord
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
      and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
      and (
        not has_query
        or (c.hero_tag_keys && safe_tags)
        or (
          tag_needle is not null and exists (
            select 1 from unnest(c.hero_tags) as x(t) where regexp_replace(lower(x.t), '[^a-z0-9]+', '', 'g') like '%' || tag_needle || '%'
          )
        )
        or (
          needle is not null and (
            c.title ilike '%' || needle || '%'
            or c.description ilike '%' || needle || '%'
            or p.username ilike '%' || needle || '%'
            or p.display_name ilike '%' || needle || '%'
          )
        )
      )
    order by 2
    limit lim
  ) r
  join public.clips c on c.id = r.id
  join public.profiles p on p.id = c.user_id;

  if needle is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url,
      'bio', p.bio
    ) order by p.username), '[]'::jsonb)
    into found_players
    from (
      select * from public.profiles p
      where p.deleted_at is null
        and p.deletion_status = 'active'
        and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
        and (p.username ilike '%' || needle || '%' or p.display_name ilike '%' || needle || '%')
      order by p.username
      limit 6
    ) p;
  end if;

  return jsonb_build_object('clips', found_clips, 'players', found_players);
end;
$$;

create or replace function public.search_explore(
  query text default null,
  hero text default null,
  kind text default 'clips',
  page_limit integer default 12
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  needle text := nullif(left(btrim(coalesce(query, '')), 80), '');
  hero_id text := nullif(lower(btrim(coalesce(hero, ''))), '');
  lim integer := least(greatest(coalesce(page_limit, 12), 1), 24);
begin
  if kind not in ('clips', 'players', 'heroes') then
    raise exception 'invalid search' using errcode = '22023';
  end if;
  if hero_id is not null and hero_id !~ '^[a-z0-9 -]{1,40}$' then
    raise exception 'invalid search' using errcode = '22023';
  end if;
  if needle is not null then
    needle := replace(replace(needle, '%', ''), '_', '');
  end if;

  if kind = 'players' then
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'username', p.username,
        'display_name', p.display_name,
        'avatar_url', p.avatar_url,
        'bio', p.bio
      ) order by p.username)
      from (
        select * from public.profiles p
        where p.deleted_at is null
          and p.deletion_status = 'active'
          and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
          and (
            needle is null
            or p.username ilike '%' || needle || '%'
            or p.display_name ilike '%' || needle || '%'
          )
        order by p.username
        limit lim
      ) p
    ), '[]'::jsonb);
  end if;

  if kind = 'heroes' then
    return coalesce((
      select jsonb_agg(jsonb_build_object('hero_id', h.label, 'clip_count', h.clip_count) order by h.clip_count desc, lower(h.label))
      from (
        select mode() within group (order by tag) as label, count(*) as clip_count
        from public.clips c
        join public.profile_settings s on s.profile_id = c.user_id
        cross join lateral unnest(c.hero_tags) as tag
        where c.status = 'published'
          and c.visibility = 'public'
          and (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
          and (hero_id is null or lower(tag) = hero_id)
          and (needle is null or tag ilike '%' || needle || '%')
          and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
        group by lower(tag)
        order by count(*) desc, lower(tag)
        limit lim
      ) h
    ), '[]'::jsonb);
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id,
      'title', c.title,
      'hero_tags', c.hero_tags,
      'views_count', c.views_count,
      'likes_count', c.likes_count,
      'created_at', c.created_at,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url
    ) order by c.created_at desc)
    from (
      select c.*
      from public.clips c
      join public.profiles p on p.id = c.user_id
      join public.profile_settings s on s.profile_id = p.id
      where c.status = 'published'
        and c.visibility = 'public'
        and p.deleted_at is null
        and p.deletion_status = 'active'
        and (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
        and (hero_id is null or hero_id = any(c.hero_tag_keys))
        and (
          needle is null
          or c.title ilike '%' || needle || '%'
          or p.username ilike '%' || needle || '%'
        )
        and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
      order by c.created_at desc
      limit lim
    ) c
    join public.profiles p on p.id = c.user_id
  ), '[]'::jsonb);
end;
$$;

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
  -- A tag is kept exactly as written: letters, numbers, spaces and hyphens (any capitalisation), and no two tags may
  -- differ only by capital letters.
  foreach tag in array clean_tags loop
    if tag !~ '^[A-Za-z0-9]([A-Za-z0-9 -]{0,38}[A-Za-z0-9])?$' or tag ~ '  ' then
      raise exception 'invalid clip' using errcode = '22023';
    end if;
  end loop;
  if (select count(distinct lower(t)) from unnest(clean_tags) as x(t)) <> coalesce(array_length(clean_tags, 1), 0) then
    raise exception 'invalid clip' using errcode = '22023';
  end if;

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

-- Phase 24: "Players to follow" (4 in the Home and Explore right-hand rails) and "Discover players" (up to 30, /explore/players).
-- Run after schema-phase23.sql, BEFORE deploying this version (the rail calls suggest_profiles). Safe to run more than
-- once. No table is changed and no row is changed or deleted: one new function, read only.
--
--   suggest_profiles(page_limit) returns up to page_limit (default 4, at most 30) people the signed-in person may want to
--   follow, as a jsonb array of { id, username, display_name, avatar_url, reason, via_name }. It works for people who have
--   not published anything yet (before this, a new account was only reachable by search, a mention or a direct link, since
--   "Popular creators" counts clips from the last 7 days).
--
--   Who is left out: the viewer, everyone the viewer already follows, deleted or being-deleted accounts, anyone either side
--   has blocked, and anyone the viewer muted or restricted. Signed out gets an empty list. Only what a public profile
--   already shows is returned (name, username, avatar), plus the display name of one person the viewer follows who follows
--   them (via_name), never a count or an id of anybody else.
--
--   Order: people who follow the viewer first, then people followed by people the viewer follows (the more, the higher),
--   then accounts that joined in the last 14 days, then accounts that have something public. Ties are broken by a hash of
--   (viewer, person, today), so the same four are shown all day and the list rotates daily instead of being fixed forever.
--
--   reason is one of: follows_you, followed_by (via_name says who), new, suggested.
--
--   The candidate pool is bounded (the 100 newest accounts, up to 100 followers of the viewer, up to 200 people followed by
--   the viewer's follows) so the cost does not grow with the number of accounts.

create or replace function public.suggest_profiles(page_limit integer default 4)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  lim integer := least(greatest(coalesce(page_limit, 4), 1), 30);
begin
  if viewer is null then
    return '[]'::jsonb;
  end if;

  return coalesce((
    with mine as (
      select following_id from public.follows where follower_id = viewer
    ),
    pool as (
      (select p.id from public.profiles p
        where p.deleted_at is null and p.deletion_status = 'active' and p.id <> viewer
        order by p.created_at desc limit 100)
      union
      (select f.follower_id from public.follows f where f.following_id = viewer limit 100)
      union
      (select f.following_id from public.follows f
        where f.follower_id in (select following_id from mine) limit 200)
    ),
    scored as (
      select
        p.id, p.username, p.display_name, p.avatar_url,
        exists (
          select 1 from public.follows f where f.follower_id = p.id and f.following_id = viewer
        ) as follows_you,
        (
          select count(*) from public.follows f
          join mine m on m.following_id = f.follower_id
          where f.following_id = p.id
        ) as via_count,
        (
          select vp.display_name from public.follows f
          join mine m on m.following_id = f.follower_id
          join public.profiles vp on vp.id = f.follower_id
          where f.following_id = p.id and vp.deleted_at is null and vp.deletion_status = 'active'
          order by f.created_at desc
          limit 1
        ) as via_name,
        p.created_at > now() - interval '14 days' as is_new,
        exists (
          select 1 from public.clips c
          where c.user_id = p.id and c.status = 'published' and c.visibility = 'public'
        ) as has_posts
      from pool
      join public.profiles p on p.id = pool.id
      where p.deleted_at is null
        and p.deletion_status = 'active'
        and p.id <> viewer
        and not exists (select 1 from mine where mine.following_id = p.id)
        and not public.users_are_blocked(viewer, p.id)
        and not exists (
          select 1 from public.profile_controls pc
          where pc.owner_id = viewer and pc.target_id = p.id and pc.kind in ('mute', 'restrict')
        )
    ),
    ranked as (
      select s.*,
        (case when s.follows_you then 4 else 0 end)
          + least(s.via_count, 3) * 2
          + (case when s.is_new then 2 else 0 end)
          + (case when s.has_posts then 1 else 0 end) as score
      from scored s
      order by score desc, md5(viewer::text || s.id::text || current_date::text)
      limit lim
    )
    select jsonb_agg(jsonb_build_object(
      'id', r.id,
      'username', r.username,
      'display_name', r.display_name,
      'avatar_url', r.avatar_url,
      'reason', case
        when r.follows_you then 'follows_you'
        when r.via_count > 0 then 'followed_by'
        when r.is_new then 'new'
        else 'suggested'
      end,
      'via_name', case when r.via_count > 0 and not r.follows_you then r.via_name else null end
    ) order by r.score desc, md5(viewer::text || r.id::text || current_date::text))
    from ranked r
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.suggest_profiles(integer) from public;
grant execute on function public.suggest_profiles(integer) to authenticated;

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

