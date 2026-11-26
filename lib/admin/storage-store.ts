import "server-only";
import type { StorageStore, StoredState } from "@/lib/admin/storage-monitor-core";
import { defaultStorageSettings, type AlertKind, type LimitAction, type StorageSettings } from "@/lib/admin/storage-settings";
import type { BucketUsage, PrefixName } from "@/lib/admin/usage";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

const PREFIXES: PrefixName[] = ["clips", "posts", "comment-images", "other"];
const notifiedColumn = { warning: "warning_notified_at", limit: "limit_notified_at" } as const;

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** The stored measurement is our own data, but it is read back as untrusted JSON: anything not shaped right counts as "no measurement". */
export function parseUsage(value: unknown): BucketUsage | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const by = raw.byPrefix as Record<string, { objects?: unknown; bytes?: unknown }> | undefined;
  if (!isCount(raw.totalBytes) || !isCount(raw.objectCount) || !isCount(raw.pages) || typeof raw.complete !== "boolean" || !by) return null;
  const byPrefix = {} as BucketUsage["byPrefix"];
  for (const name of PREFIXES) {
    const entry = by[name];
    if (!entry || !isCount(entry.objects) || !isCount(entry.bytes)) return null;
    byPrefix[name] = { objects: entry.objects, bytes: entry.bytes };
  }
  return { totalBytes: raw.totalBytes, objectCount: raw.objectCount, pages: raw.pages, complete: raw.complete, byPrefix };
}

function client() {
  const admin = createAdminSupabaseClient();
  if (!admin) throw new Error("Database is not configured.");
  return admin;
}

/** The one-row `admin_settings` table (supabase/schema-phase20.sql), read and written with the service role only. */
export const supabaseStorageStore: StorageStore = {
  async read(): Promise<StoredState> {
    const { data, error } = await client().from("admin_settings").select("*").eq("id", true).maybeSingle();
    if (error) throw new Error(`admin_settings: ${error.code ?? "error"}`);
    if (!data) return { settings: defaultStorageSettings, snapshot: null, notified: { warning: false, limit: false } };
    const usage = parseUsage(data.usage);
    const checked = typeof data.usage_checked_at === "string" ? data.usage_checked_at : null;
    const action: LimitAction = data.limit_action === "block_uploads" ? "block_uploads" : "alert";
    const settings: StorageSettings = {
      limitBytes: isCount(data.storage_limit_bytes) ? data.storage_limit_bytes : null,
      action,
      alertBrowser: data.alert_browser === true,
      warningEnabled: data.warning_enabled === true,
      warningBytes: isCount(data.warning_bytes) ? data.warning_bytes : null,
    };
    return {
      settings,
      snapshot: usage && checked && Number.isFinite(Date.parse(checked)) ? { usage, checkedAt: new Date(checked).toISOString() } : null,
      notified: { warning: Boolean(data.warning_notified_at), limit: Boolean(data.limit_notified_at) },
    };
  },

  async writeSnapshot(usage, checkedAt) {
    const { error } = await client().from("admin_settings").upsert({ id: true, usage, usage_checked_at: checkedAt }, { onConflict: "id" });
    if (error) throw new Error(`admin_settings: ${error.code ?? "error"}`);
  },

  async writeSettings(settings) {
    const { error } = await client().from("admin_settings").upsert(
      {
        id: true,
        storage_limit_bytes: settings.limitBytes,
        limit_action: settings.action,
        alert_browser: settings.alertBrowser,
        warning_enabled: settings.warningEnabled,
        warning_bytes: settings.warningBytes,
        warning_notified_at: null,
        limit_notified_at: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" },
    );
    if (error) throw new Error(`admin_settings: ${error.code ?? "error"}`);
  },

  async claimAlert(kind: AlertKind, at: string) {
    const column = notifiedColumn[kind];
    const { data, error } = await client().from("admin_settings").update({ [column]: at }).eq("id", true).is(column, null).select("id");
    if (error) throw new Error(`admin_settings: ${error.code ?? "error"}`);
    return (data ?? []).length > 0;
  },

  async releaseAlert(kind: AlertKind) {
    const { error } = await client().from("admin_settings").update({ [notifiedColumn[kind]]: null }).eq("id", true);
    if (error) throw new Error(`admin_settings: ${error.code ?? "error"}`);
  },

  async clearAlerts(kinds: AlertKind[]) {
    if (kinds.length === 0) return;
    const patch = Object.fromEntries(kinds.map((kind) => [notifiedColumn[kind], null]));
    const { error } = await client().from("admin_settings").update(patch).eq("id", true);
    if (error) throw new Error(`admin_settings: ${error.code ?? "error"}`);
  },
};
