/**
 * The owner's storage settings and the rules built on them. Pure (no database, no network), so every rule can be tested
 * on its own; the server side that stores the settings and sends the alerts is `storage-monitor.ts`.
 *
 *   limit      The most R2 storage the owner wants to use. Empty means "use the default", which is the free allowance from
 *              `R2_FREE_ALLOWANCE_GB`, so that variable stays in Vercel as the default while the dashboard can set a lower
 *              (or higher) limit on top of it.
 *   action     What happens when the limit is reached: alert only, or alert and pause new uploads.
 *   warning    An optional earlier level that sends a reminder before the limit.
 *   alert      Whether alerts are sent as a browser notification.
 *
 * Sizes are decimal (1 GB = 1 000 000 000 bytes), the same as the rest of the dashboard.
 */
import { formatBytes } from "@/lib/admin/format";

export type LimitAction = "alert" | "block_uploads";
export type SizeUnit = "MB" | "GB";

export type StorageSettings = {
  /** null = use the default (the free allowance). */
  limitBytes: number | null;
  action: LimitAction;
  alertBrowser: boolean;
  warningEnabled: boolean;
  /** Kept while the warning is off, so turning it on again remembers the value. */
  warningBytes: number | null;
};

export const defaultStorageSettings: StorageSettings = {
  limitBytes: null,
  action: "alert",
  alertBrowser: false,
  warningEnabled: false,
  warningBytes: null,
};

export const UNIT_BYTES: Record<SizeUnit, number> = { MB: 1_000_000, GB: 1_000_000_000 };
export const MIN_STORAGE_BYTES = 1_000_000;
export const MAX_STORAGE_BYTES = 100_000 * 1_000_000_000;

/** A byte count as the number and unit a person would type: whole GB from 1 GB up, otherwise MB. */
export function toInputSize(bytes: number): { value: string; unit: SizeUnit } {
  const unit: SizeUnit = bytes >= UNIT_BYTES.GB ? "GB" : "MB";
  const value = Math.round((bytes / UNIT_BYTES[unit]) * 1000) / 1000;
  return { value: String(value), unit };
}

/** "5 GB", "1.5 GB", "500 MB". */
export function formatLimit(bytes: number): string {
  const { value, unit } = toInputSize(bytes);
  return `${value} ${unit}`;
}

export const effectiveLimitBytes = (settings: StorageSettings, defaultLimitBytes: number) => settings.limitBytes ?? defaultLimitBytes;

/** The effective warning level, or null when the warning is off or has no usable value. */
export function effectiveWarningBytes(settings: StorageSettings, defaultLimitBytes: number): number | null {
  if (!settings.warningEnabled || settings.warningBytes === null) return null;
  return settings.warningBytes < effectiveLimitBytes(settings, defaultLimitBytes) ? settings.warningBytes : null;
}

type SizeInput = { value?: unknown; unit?: unknown };
export type SettingsInput = {
  limit?: SizeInput | null;
  action?: unknown;
  alertBrowser?: unknown;
  warningEnabled?: unknown;
  warning?: SizeInput | null;
};

export type ParsedSettings =
  | { ok: true; settings: StorageSettings }
  | { ok: false; field: "limit" | "action" | "warning" | "alert"; error: string };

/** Turns what the form typed into bytes. null = nothing typed; "invalid" = typed but not usable. */
function readSize(input: SizeInput | null | undefined): number | null | "invalid" {
  if (!input) return null;
  const unit = input.unit === "MB" || input.unit === "GB" ? input.unit : null;
  const raw = typeof input.value === "string" ? input.value.trim() : input.value;
  if (raw === "" || raw === null || raw === undefined) return null;
  const number = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+(\.\d{1,3})?$/.test(raw) ? Number(raw) : Number.NaN;
  if (!unit || !Number.isFinite(number) || number <= 0) return "invalid";
  const bytes = Math.round(number * UNIT_BYTES[unit]);
  return bytes >= MIN_STORAGE_BYTES && bytes <= MAX_STORAGE_BYTES ? bytes : "invalid";
}

/** Checks the form on the server (the browser's checks are only for convenience) and returns settings that are safe to store. */
export function parseStorageSettings(raw: unknown, defaultLimitBytes: number): ParsedSettings {
  const input = (raw && typeof raw === "object" ? raw : {}) as SettingsInput;

  const limit = readSize(input.limit);
  if (limit === "invalid") return { ok: false, field: "limit", error: "Enter a limit between 1 MB and 100,000 GB, or leave it empty to use the default." };

  if (input.action !== "alert" && input.action !== "block_uploads") return { ok: false, field: "action", error: "Choose what happens when the limit is reached." };
  if (typeof input.alertBrowser !== "boolean" || typeof input.warningEnabled !== "boolean") {
    return { ok: false, field: "alert", error: "Invalid settings." };
  }

  const warning = readSize(input.warning);
  if (input.warningEnabled) {
    if (warning === null) return { ok: false, field: "warning", error: "Enter the storage level for the warning." };
    if (warning === "invalid") return { ok: false, field: "warning", error: "Enter a warning level between 1 MB and 100,000 GB." };
    if (warning >= (limit ?? defaultLimitBytes)) {
      return { ok: false, field: "warning", error: `The warning level must be lower than the limit (${formatLimit(limit ?? defaultLimitBytes)}).` };
    }
  }
  return {
    ok: true,
    settings: {
      limitBytes: limit,
      action: input.action,
      alertBrowser: input.alertBrowser,
      warningEnabled: input.warningEnabled,
      warningBytes: typeof warning === "number" ? warning : null,
    },
  };
}

export type StorageLevel = "ok" | "warning" | "limit";

/**
 * Where the storage stands. A partial listing is a lower bound: reaching a level is then certain, staying below one is
 * only "not seen yet", so a partial result can raise a level but never prove it is safe.
 */
export function storageLevel(usedBytes: number, settings: StorageSettings, defaultLimitBytes: number): StorageLevel {
  if (usedBytes >= effectiveLimitBytes(settings, defaultLimitBytes)) return "limit";
  const warning = effectiveWarningBytes(settings, defaultLimitBytes);
  return warning !== null && usedBytes >= warning ? "warning" : "ok";
}

/**
 * Whether a new upload must be refused. Only when the owner chose "alert and block new uploads", and only when the
 * limit is already reached or this upload would take the storage past it, so a big file cannot overshoot a limit that a
 * small one would still fit under.
 */
export function uploadsPaused(input: { settings: StorageSettings; defaultLimitBytes: number; usedBytes: number; incomingBytes: number }): boolean {
  if (input.settings.action !== "block_uploads") return false;
  const limit = effectiveLimitBytes(input.settings, input.defaultLimitBytes);
  const incoming = Number.isFinite(input.incomingBytes) && input.incomingBytes > 0 ? input.incomingBytes : 0;
  return input.usedBytes >= limit || input.usedBytes + incoming > limit;
}

export type AlertKind = "warning" | "limit";
export type Notified = { warning: boolean; limit: boolean };

/**
 * One alert per time a level is crossed. `send` is what to notify now (at most one, and the limit takes the place of the
 * warning when both are crossed together), `remember` is what to mark as notified, and `forget` is what to clear because
 * the level is no longer reached, so crossing it again notifies again.
 */
export function alertPlan(level: StorageLevel, notified: Notified, warningEnabled: boolean) {
  const crossedLimit = level === "limit";
  const crossedWarning = warningEnabled && (level === "warning" || crossedLimit);
  const send: AlertKind[] = [];
  if (crossedLimit && !notified.limit) send.push("limit");
  else if (crossedWarning && !crossedLimit && !notified.warning) send.push("warning");
  const remember: AlertKind[] = [];
  if (crossedLimit) remember.push("limit");
  if (crossedWarning) remember.push("warning");
  const forget: AlertKind[] = [];
  if (!crossedLimit && notified.limit) forget.push("limit");
  if (!crossedWarning && notified.warning) forget.push("warning");
  return { send, remember, forget };
}

export type AlertMessage = { title: string; body: string; url: string; tag: string };

export function alertMessage(kind: AlertKind, settings: StorageSettings, defaultLimitBytes: number): AlertMessage {
  if (kind === "limit") {
    const limit = formatLimit(effectiveLimitBytes(settings, defaultLimitBytes));
    return {
      title: "DawnClips storage",
      body: `Your R2 storage has reached ${limit}.${settings.action === "block_uploads" ? " New uploads are paused." : ""}`,
      url: "/admin",
      tag: "admin-storage-limit",
    };
  }
  const warning = formatLimit(effectiveWarningBytes(settings, defaultLimitBytes) ?? settings.warningBytes ?? 0);
  return { title: "DawnClips storage", body: `Your R2 storage has reached ${warning}, your warning level.`, url: "/admin", tag: "admin-storage-warning" };
}

/**
 * How old the stored measurement may be before an upload asks for a new one. Listing the bucket costs one Class A
 * operation per 1000 objects, so a bigger bucket is measured less often; close to the limit the measurement is kept
 * fresher, because that is when a stale number could let an upload through.
 */
export function measurementMaxAgeMs(input: { objectCount: number; usedBytes: number; limitBytes: number }): number {
  const relaxed = Math.min(3_600_000, 120_000 + 30_000 * Math.ceil(Math.max(0, input.objectCount) / 1000));
  const near = input.limitBytes > 0 && input.usedBytes / input.limitBytes >= 0.9;
  return near ? Math.min(relaxed, 30_000) : relaxed;
}

/** After an upload has finished the stored number is already out of date, but listing twice in a few seconds is wasted. */
export const AFTER_UPLOAD_MAX_AGE_MS = 15_000;

/** One line for the Settings page: where the storage stands against what the owner set. */
export function describeStanding(usedBytes: number, settings: StorageSettings, defaultLimitBytes: number): string {
  const limit = effectiveLimitBytes(settings, defaultLimitBytes);
  return `${formatBytes(usedBytes)} of ${formatLimit(limit)}`;
}
