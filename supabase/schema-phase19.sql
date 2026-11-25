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
