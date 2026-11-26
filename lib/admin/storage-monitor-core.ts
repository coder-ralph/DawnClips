/**
 * Measuring the bucket, sending the storage alerts and deciding whether an upload may start. All the logic lives here
 * with its collaborators passed in (the settings store, the bucket listing, the notification sender, the clock), so it can
 * be tested without a database, a bucket or a browser. `storage-monitor.ts` wires in the real ones.
 *
 * One measurement feeds everything. Each time the bucket is listed the totals are stored with the time, and the
 * dashboard, the alerts and the upload check all read that stored measurement, so they can never disagree. A measurement
 * is only taken when the stored one is too old for the job at hand (see `measurementMaxAgeMs`), and at most one runs at a
 * time per server instance.
 */
import {
  AFTER_UPLOAD_MAX_AGE_MS,
  alertMessage,
  alertPlan,
  defaultStorageSettings,
  effectiveLimitBytes,
  measurementMaxAgeMs,
  storageLevel,
  uploadsPaused,
  type AlertKind,
  type AlertMessage,
  type Notified,
  type StorageSettings,
} from "@/lib/admin/storage-settings";
import { summarizeListing, type BucketUsage, type ListedPage } from "@/lib/admin/usage";

export type Snapshot = { usage: BucketUsage; checkedAt: string };
export type StoredState = { settings: StorageSettings; snapshot: Snapshot | null; notified: Notified };

export interface StorageStore {
  /** Throws when the settings cannot be read (table missing, database down). A missing row is the defaults. */
  read(): Promise<StoredState>;
  writeSnapshot(usage: BucketUsage, checkedAt: string): Promise<void>;
  /** Saves the settings and forgets which alerts were sent, so the new levels are judged afresh. */
  writeSettings(settings: StorageSettings): Promise<void>;
  /** Atomic: true for exactly one caller while the alert is not yet marked as sent. */
  claimAlert(kind: AlertKind, at: string): Promise<boolean>;
  releaseAlert(kind: AlertKind): Promise<void>;
  clearAlerts(kinds: AlertKind[]): Promise<void>;
}

export type MonitorDeps = {
  store: StorageStore;
  list: (token: string | null) => Promise<ListedPage>;
  /** Delivers the alert to the owner's browsers; resolves to how many it reached. */
  notify: (message: AlertMessage) => Promise<number>;
  defaultLimitBytes: () => number;
  now: () => number;
  log?: (message: string, detail?: unknown) => void;
};

/** An upload may wait this long for a measurement before it goes ahead without one (see `gate`). */
export const GATE_MEASURE_MS = 8_000;

/** True when something depends on fresh measurements: the upload pause, or alerts. */
export const monitoringActive = (settings: StorageSettings) => settings.action === "block_uploads" || settings.alertBrowser;

export function createStorageMonitor(deps: MonitorDeps) {
  const log = deps.log ?? (() => undefined);
  let inflight: Promise<Snapshot> | null = null;

  /** Sends the alerts that are due for this measurement, and keeps the "already sent" marks in step with the level. */
  async function evaluate(state: StoredState): Promise<{ sent: AlertKind[] }> {
    const sent: AlertKind[] = [];
    if (!state.snapshot) return { sent };
    const level = storageLevel(state.snapshot.usage.totalBytes, state.settings, deps.defaultLimitBytes());
    const plan = alertPlan(level, state.notified, state.settings.warningEnabled);
    if (plan.forget.length > 0) await deps.store.clearAlerts(plan.forget);
    // Without browser alerts nothing is sent and nothing is marked, so turning them on later still reports a level that is
    // already reached.
    if (!state.settings.alertBrowser) return { sent };

    const at = new Date(deps.now()).toISOString();
    for (const kind of plan.send) {
      if (!(await deps.store.claimAlert(kind, at))) continue; // another request is sending it
      const delivered = await deps.notify(alertMessage(kind, state.settings, deps.defaultLimitBytes())).catch(() => 0);
      if (delivered > 0) sent.push(kind);
      // Reached nobody (no browser subscribed, push not set up): leave it unsent so the next measurement tries again.
      else await deps.store.releaseAlert(kind);
    }
    // The warning is covered by the limit alert when both are crossed together: mark it without a second notification.
    if (sent.includes("limit") && plan.remember.includes("warning") && !state.notified.warning) await deps.store.claimAlert("warning", at);
    return { sent };
  }

  /** Lists the bucket, stores the totals and sends any alert that is now due. */
  function measure(options: { maxMs?: number } = {}): Promise<Snapshot> {
    inflight ??= (async () => {
      try {
        const usage = await summarizeListing(deps.list, { maxMs: options.maxMs, now: deps.now });
        const snapshot: Snapshot = { usage, checkedAt: new Date(deps.now()).toISOString() };
        await deps.store.writeSnapshot(usage, snapshot.checkedAt);
        const state = await deps.store.read();
        await evaluate({ ...state, snapshot });
        return snapshot;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  const ageOf = (snapshot: Snapshot) => deps.now() - Date.parse(snapshot.checkedAt);

  /** The stored measurement, or a new one when it is older than `maxAgeMs` (or there is none). */
  async function fresh(maxAgeMs: number, options: { maxMs?: number } = {}): Promise<Snapshot> {
    const state = await deps.store.read();
    if (state.snapshot && ageOf(state.snapshot) <= maxAgeMs) return state.snapshot;
    return measure(options);
  }

  /** Saves the settings, then judges the stored measurement against them straight away (a limit set below today's size alerts now). */
  async function saveSettings(settings: StorageSettings): Promise<{ sent: AlertKind[] }> {
    await deps.store.writeSettings(settings);
    const state = await deps.store.read();
    return evaluate(state);
  }

  /**
   * Whether a new upload of `incomingBytes` may start. Fails open: when the settings or the bucket cannot be read, the
   * upload goes ahead, because a broken monitor must not turn into an outage for everyone. A measurement that stopped
   * early is only a lower bound, so it can pause uploads (it is certain) but never prove there is room.
   */
  async function gate(incomingBytes: number): Promise<"allow" | "pause"> {
    try {
      const state = await deps.store.read();
      if (state.settings.action !== "block_uploads") return "allow";
      const defaultLimit = deps.defaultLimitBytes();
      const limit = effectiveLimitBytes(state.settings, defaultLimit);
      let snapshot = state.snapshot;
      const maxAge = snapshot
        ? measurementMaxAgeMs({ objectCount: snapshot.usage.objectCount, usedBytes: snapshot.usage.totalBytes, limitBytes: limit })
        : 0;
      if (!snapshot || ageOf(snapshot) > maxAge) {
        try {
          snapshot = await measure({ maxMs: GATE_MEASURE_MS });
        } catch (caught) {
          log("storage measurement failed during the upload check", caught);
          // Keep going with the older number if there is one; with none, let the upload through.
          if (!snapshot) return "allow";
        }
      }
      return uploadsPaused({ settings: state.settings, defaultLimitBytes: defaultLimit, usedBytes: snapshot.usage.totalBytes, incomingBytes }) ? "pause" : "allow";
    } catch (caught) {
      log("upload check failed, allowing the upload", caught);
      return "allow";
    }
  }

  /** Called after an upload has been published: the storage just grew, so look again (briefly), but only if anything depends on it. */
  async function afterUpload(): Promise<void> {
    try {
      const state = await deps.store.read();
      if (!monitoringActive(state.settings)) return;
      await fresh(AFTER_UPLOAD_MAX_AGE_MS, { maxMs: GATE_MEASURE_MS });
    } catch (caught) {
      log("storage check after an upload failed", caught);
    }
  }

  return { measure, fresh, evaluate, saveSettings, gate, afterUpload, read: () => deps.store.read() };
}

export { defaultStorageSettings };
