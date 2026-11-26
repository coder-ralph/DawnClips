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
