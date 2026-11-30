import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  createStorageMonitor,
  monitoringActive,
  type MonitorDeps,
  type Snapshot,
  type StorageStore,
  type StoredState,
} from "../lib/admin/storage-monitor-core";
import {
  alertMessage,
  alertPlan,
  defaultStorageSettings,
  effectiveWarningBytes,
  formatLimit,
  measurementMaxAgeMs,
  parseStorageSettings,
  storageLevel,
  toInputSize,
  uploadsPaused,
  type AlertKind,
  type AlertMessage,
  type StorageSettings,
} from "../lib/admin/storage-settings";
import type { BucketUsage, ListedPage } from "../lib/admin/usage";

const root = new URL("../", import.meta.url).pathname;
const read = (path: string) => readFileSync(join(root, path), "utf8");
const GB = 1_000_000_000;
const MB = 1_000_000;
const DEFAULT = 10 * GB;
const settings = (patch: Partial<StorageSettings> = {}): StorageSettings => ({ ...defaultStorageSettings, ...patch });

describe("sizes and the settings form", () => {
  test("sizes round-trip as the number and unit a person types", () => {
    assert.deepEqual(toInputSize(5 * GB), { value: "5", unit: "GB" });
    assert.deepEqual(toInputSize(1.5 * GB), { value: "1.5", unit: "GB" });
    assert.deepEqual(toInputSize(364 * MB), { value: "364", unit: "MB" });
    assert.equal(formatLimit(5 * GB), "5 GB");
    assert.equal(formatLimit(500 * MB), "500 MB");
  });

  test("an empty limit means the default, and a custom limit can be lower than the 10 GB default", () => {
    const base = { action: "alert", alertBrowser: false, warningEnabled: false };
    const empty = parseStorageSettings({ ...base, limit: { value: "", unit: "GB" } }, DEFAULT);
    assert.ok(empty.ok && empty.settings.limitBytes === null);
    const five = parseStorageSettings({ ...base, limit: { value: "5", unit: "GB" } }, DEFAULT);
    assert.ok(five.ok && five.settings.limitBytes === 5 * GB);
    const small = parseStorageSettings({ ...base, limit: { value: "300", unit: "MB" } }, DEFAULT);
    assert.ok(small.ok && small.settings.limitBytes === 300 * MB);
  });

  test("unusable limits are refused on the server", () => {
    const base = { action: "alert", alertBrowser: false, warningEnabled: false };
    for (const value of ["0", "-5", "abc", "1e3", "5 GB", "0.0001", "100001", "NaN", "5.1234"]) {
      const parsed = parseStorageSettings({ ...base, limit: { value, unit: "GB" } }, DEFAULT);
      assert.equal(parsed.ok, false, value);
      if (!parsed.ok) assert.equal(parsed.field, "limit");
    }
    assert.equal(parseStorageSettings({ ...base, limit: { value: "5", unit: "TB" } }, DEFAULT).ok, false, "unknown unit");
    assert.equal(parseStorageSettings({ ...base, limit: { value: Infinity, unit: "GB" } }, DEFAULT).ok, false);
  });

  test("the action and the switches must be real values", () => {
    const limit = { value: "5", unit: "GB" };
    assert.equal(parseStorageSettings({ limit, action: "delete_everything", alertBrowser: false, warningEnabled: false }, DEFAULT).ok, false);
    assert.equal(parseStorageSettings({ limit, action: "alert", alertBrowser: "yes", warningEnabled: false }, DEFAULT).ok, false);
    assert.equal(parseStorageSettings(null, DEFAULT).ok, false);
    assert.equal(parseStorageSettings({ limit, action: "block_uploads", alertBrowser: true, warningEnabled: false }, DEFAULT).ok, true);
  });

  test("the warning must be below the limit that is in force (the default when none is set)", () => {
    const base = { action: "alert", alertBrowser: true, warningEnabled: true };
    assert.equal(parseStorageSettings({ ...base, limit: { value: "5", unit: "GB" }, warning: { value: "4", unit: "GB" } }, DEFAULT).ok, true);
    const equal = parseStorageSettings({ ...base, limit: { value: "5", unit: "GB" }, warning: { value: "5", unit: "GB" } }, DEFAULT);
    assert.ok(!equal.ok && equal.field === "warning" && /lower than the limit \(5 GB\)/.test(equal.error));
    assert.equal(parseStorageSettings({ ...base, limit: { value: "", unit: "GB" }, warning: { value: "9", unit: "GB" } }, DEFAULT).ok, true);
    assert.equal(parseStorageSettings({ ...base, limit: { value: "", unit: "GB" }, warning: { value: "10", unit: "GB" } }, DEFAULT).ok, false);
    assert.equal(parseStorageSettings({ ...base, limit: { value: "5", unit: "GB" }, warning: { value: "", unit: "GB" } }, DEFAULT).ok, false, "enabled needs a value");
    const off = parseStorageSettings({ action: "alert", alertBrowser: false, warningEnabled: false, limit: { value: "5", unit: "GB" }, warning: { value: "9", unit: "GB" } }, DEFAULT);
    assert.ok(off.ok, "a warning that is switched off is not validated against the limit");
  });

  test("a stored warning that no longer fits under the limit is ignored", () => {
    assert.equal(effectiveWarningBytes(settings({ limitBytes: 3 * GB, warningEnabled: true, warningBytes: 4 * GB }), DEFAULT), null);
    assert.equal(effectiveWarningBytes(settings({ limitBytes: 5 * GB, warningEnabled: true, warningBytes: 4 * GB }), DEFAULT), 4 * GB);
    assert.equal(effectiveWarningBytes(settings({ warningEnabled: false, warningBytes: 4 * GB }), DEFAULT), null);
  });
});

describe("levels, the upload pause and alerts", () => {
  test("levels follow the limit and the optional warning", () => {
    const s = settings({ limitBytes: 5 * GB, warningEnabled: true, warningBytes: 4 * GB });
    assert.equal(storageLevel(3.9 * GB, s, DEFAULT), "ok");
    assert.equal(storageLevel(4 * GB, s, DEFAULT), "warning");
    assert.equal(storageLevel(5 * GB, s, DEFAULT), "limit");
    assert.equal(storageLevel(9 * GB, settings(), DEFAULT), "ok", "no custom limit: the default 10 GB applies");
    assert.equal(storageLevel(10 * GB, settings(), DEFAULT), "limit");
  });

  test("uploads are only paused in block mode, at the limit or when the upload would not fit", () => {
    const block = settings({ limitBytes: 5 * GB, action: "block_uploads" });
    const check = (usedBytes: number, incomingBytes: number, s = block) => uploadsPaused({ settings: s, defaultLimitBytes: DEFAULT, usedBytes, incomingBytes });
    assert.equal(check(5 * GB, 1, settings({ limitBytes: 5 * GB, action: "alert" })), false, "alert only never blocks");
    assert.equal(check(1 * GB, 1 * MB), false);
    assert.equal(check(5 * GB, 0), true, "at the limit");
    assert.equal(check(6 * GB, 1 * MB), true, "over the limit");
    assert.equal(check(4.95 * GB, 100 * MB), true, "a big file would go past the limit");
    assert.equal(check(4.95 * GB, 10 * MB), false, "a small file still fits");
    assert.equal(check(1 * GB, Number.NaN), false, "an unusable size is treated as zero");
    assert.equal(check(9.99 * GB, 100 * MB, settings({ action: "block_uploads" })), true, "default limit when none is set");
  });

  test("one alert per crossing, and the limit takes the place of the warning", () => {
    const none = { warning: false, limit: false };
    assert.deepEqual(alertPlan("ok", none, true), { send: [], remember: [], forget: [] });
    assert.deepEqual(alertPlan("warning", none, true), { send: ["warning"], remember: ["warning"], forget: [] });
    assert.deepEqual(alertPlan("warning", { warning: true, limit: false }, true).send, []);
    assert.deepEqual(alertPlan("limit", none, true), { send: ["limit"], remember: ["limit", "warning"], forget: [] });
    assert.deepEqual(alertPlan("limit", none, false), { send: ["limit"], remember: ["limit"], forget: [] });
    assert.deepEqual(alertPlan("limit", { warning: true, limit: true }, true).send, []);
    assert.deepEqual(alertPlan("warning", { warning: true, limit: true }, true), { send: [], remember: ["warning"], forget: ["limit"] });
    assert.deepEqual(alertPlan("ok", { warning: true, limit: true }, true).forget, ["limit", "warning"]);
    assert.deepEqual(alertPlan("ok", { warning: true, limit: false }, false).forget, ["warning"], "switching the warning off forgets it");
  });

  test("the alert says what was reached, in the owner's words", () => {
    assert.equal(alertMessage("limit", settings({ limitBytes: 5 * GB }), DEFAULT).body, "Your R2 storage has reached 5 GB.");
    assert.equal(alertMessage("limit", settings({ limitBytes: 5 * GB, action: "block_uploads" }), DEFAULT).body, "Your R2 storage has reached 5 GB. New uploads are paused.");
    assert.equal(alertMessage("limit", settings(), DEFAULT).body, "Your R2 storage has reached 10 GB.");
    assert.match(alertMessage("warning", settings({ limitBytes: 5 * GB, warningEnabled: true, warningBytes: 4 * GB }), DEFAULT).body, /reached 4 GB, your warning level/);
    assert.equal(alertMessage("limit", settings(), DEFAULT).url, "/admin");
  });

  test("a bigger bucket is measured less often, and one near its limit more often", () => {
    assert.equal(measurementMaxAgeMs({ objectCount: 50, usedBytes: 1, limitBytes: 10 }), 150_000);
    assert.equal(measurementMaxAgeMs({ objectCount: 50_000, usedBytes: 1, limitBytes: 10 }), 120_000 + 30_000 * 50);
    assert.equal(measurementMaxAgeMs({ objectCount: 10_000_000, usedBytes: 1, limitBytes: 10 }), 3_600_000);
    assert.equal(measurementMaxAgeMs({ objectCount: 50, usedBytes: 9, limitBytes: 10 }), 30_000);
  });
});

/** An in-memory stand-in for the settings table, the bucket, the notification sender and the clock. */
function harness(initial: Partial<StoredState> = {}, options: { delivered?: number } = {}) {
  let clock = Date.parse("2026-11-26T00:00:00Z");
  const state: StoredState = { settings: defaultStorageSettings, snapshot: null, notified: { warning: false, limit: false }, ...initial };
  const log = { lists: 0, sent: [] as AlertMessage[], notify: options.delivered ?? 1, readFails: false, listFails: false, size: 3 * GB, objects: 40, pagesBeforeStop: 0 };
  const store: StorageStore = {
    async read() {
      if (log.readFails) throw new Error("table missing");
      return structuredClone(state);
    },
    async writeSnapshot(usage, checkedAt) {
      state.snapshot = { usage, checkedAt };
    },
    async writeSettings(next) {
      state.settings = next;
      state.notified = { warning: false, limit: false };
    },
    async claimAlert(kind: AlertKind) {
      if (state.notified[kind]) return false;
      state.notified[kind] = true;
      return true;
    },
    async releaseAlert(kind: AlertKind) {
      state.notified[kind] = false;
    },
    async clearAlerts(kinds: AlertKind[]) {
      for (const kind of kinds) state.notified[kind] = false;
    },
  };
  const deps: MonitorDeps = {
    store,
    list: async (): Promise<ListedPage> => {
      log.lists += 1;
      await Promise.resolve();
      if (log.listFails) throw new Error("R2 down");
      return { objects: [{ key: "clips/a/b.mp4", size: log.size }], next: log.pagesBeforeStop > 0 && log.lists <= log.pagesBeforeStop ? "more" : null };
    },
    notify: async (message) => {
      log.sent.push(message);
      return log.notify;
    },
    defaultLimitBytes: () => DEFAULT,
    now: () => clock,
  };
  return { monitor: createStorageMonitor(deps), state, log, tick: (ms: number) => (clock += ms), now: () => clock };
}

const usage = (totalBytes: number, objectCount = 40, complete = true): BucketUsage => ({
  totalBytes,
  objectCount,
  complete,
  pages: 1,
  byPrefix: { clips: { objects: objectCount, bytes: totalBytes }, posts: { objects: 0, bytes: 0 }, "comment-images": { objects: 0, bytes: 0 }, other: { objects: 0, bytes: 0 } },
});
const snap = (totalBytes: number, at: number, extra: Partial<BucketUsage> = {}): Snapshot => ({ usage: { ...usage(totalBytes), ...extra }, checkedAt: new Date(at).toISOString() });
const T0 = Date.parse("2026-11-26T00:00:00Z");

describe("storage monitor: alerts", () => {
  const on = settings({ limitBytes: 5 * GB, alertBrowser: true });

  test("crossing the limit sends one alert, and staying over it sends no more", async () => {
    const h = harness({ settings: on });
    h.log.size = 4 * GB;
    await h.monitor.measure();
    assert.equal(h.log.sent.length, 0);
    h.log.size = 5.2 * GB;
    h.tick(60_000);
    await h.monitor.measure();
    assert.equal(h.log.sent.length, 1);
    assert.equal(h.log.sent[0].body, "Your R2 storage has reached 5 GB.");
    h.tick(60_000);
    await h.monitor.measure();
    await h.monitor.measure();
    assert.equal(h.log.sent.length, 1, "still over: not sent again");
  });

  test("dropping below the limit and crossing again alerts again", async () => {
    const h = harness({ settings: on });
    h.log.size = 6 * GB;
    await h.monitor.measure();
    h.log.size = 2 * GB;
    h.tick(60_000);
    await h.monitor.measure();
    assert.equal(h.state.notified.limit, false);
    h.log.size = 5.5 * GB;
    h.tick(60_000);
    await h.monitor.measure();
    assert.equal(h.log.sent.length, 2);
  });

  test("two measurements finishing at the same moment still send one alert", async () => {
    const h = harness({ settings: on, snapshot: snap(6 * GB, T0) });
    const state = await h.monitor.read();
    const results = await Promise.all([h.monitor.evaluate(state), h.monitor.evaluate(state), h.monitor.evaluate(state)]);
    assert.equal(h.log.sent.length, 1);
    assert.equal(results.flatMap((result) => result.sent).length, 1);
  });

  test("an alert that reached no browser is not marked as sent, so it is tried again", async () => {
    const h = harness({ settings: on }, { delivered: 0 });
    h.log.size = 6 * GB;
    await h.monitor.measure();
    assert.equal(h.state.notified.limit, false);
    h.log.notify = 1;
    h.tick(60_000);
    await h.monitor.measure();
    assert.equal(h.log.sent.length, 2);
    assert.equal(h.state.notified.limit, true);
  });

  test("with browser alerts off nothing is sent or marked; turning them on reports a level already reached", async () => {
    const h = harness({ settings: settings({ limitBytes: 5 * GB, alertBrowser: false }), snapshot: snap(6 * GB, T0) });
    await h.monitor.evaluate(await h.monitor.read());
    assert.equal(h.log.sent.length, 0);
    assert.deepEqual(h.state.notified, { warning: false, limit: false });
    const saved = await h.monitor.saveSettings(on);
    assert.deepEqual(saved.sent, ["limit"], "a limit set below today's size alerts straight away");
    assert.equal(h.log.sent.length, 1);
  });

  test("the warning fires first, then the limit; crossing both at once sends only the limit alert", async () => {
    const withWarning = settings({ limitBytes: 5 * GB, alertBrowser: true, warningEnabled: true, warningBytes: 4 * GB });
    const h = harness({ settings: withWarning });
    h.log.size = 4.2 * GB;
    await h.monitor.measure();
    assert.deepEqual(h.log.sent.map((message) => message.tag), ["admin-storage-warning"]);
    h.log.size = 5.1 * GB;
    h.tick(60_000);
    await h.monitor.measure();
    assert.deepEqual(h.log.sent.map((message) => message.tag), ["admin-storage-warning", "admin-storage-limit"]);

    const both = harness({ settings: withWarning });
    both.log.size = 5.1 * GB;
    await both.monitor.measure();
    assert.deepEqual(both.log.sent.map((message) => message.tag), ["admin-storage-limit"]);
    assert.equal(both.state.notified.warning, true, "the warning is covered by the limit alert");
    both.tick(60_000);
    await both.monitor.measure();
    assert.equal(both.log.sent.length, 1);
  });

  test("changing the settings forgets what was sent, so the new levels are judged afresh", async () => {
    const h = harness({ settings: on, snapshot: snap(6 * GB, T0), notified: { warning: false, limit: true } });
    const saved = await h.monitor.saveSettings(settings({ limitBytes: 5.5 * GB, alertBrowser: true }));
    assert.deepEqual(saved.sent, ["limit"]);
  });

  test("a failed listing is reported to the caller and stores nothing", async () => {
    const h = harness({ settings: on });
    h.log.listFails = true;
    await assert.rejects(h.monitor.measure(), /R2 down/);
    assert.equal(h.state.snapshot, null);
    h.log.listFails = false;
    await h.monitor.measure();
    assert.ok(h.state.snapshot, "the next call is not stuck on the failure");
  });

  test("simultaneous measurements share one listing", async () => {
    const h = harness({ settings: on });
    await Promise.all([h.monitor.measure(), h.monitor.measure(), h.monitor.measure()]);
    assert.equal(h.log.lists, 1);
  });
});

describe("storage monitor: the upload check", () => {
  const block = settings({ limitBytes: 5 * GB, action: "block_uploads" });

  test("alert-only mode never looks at the bucket and never blocks", async () => {
    const h = harness({ settings: settings({ limitBytes: 1 * MB }), snapshot: snap(6 * GB, T0) });
    assert.equal(await h.monitor.gate(10 * MB), "allow");
    assert.equal(h.log.lists, 0);
  });

  test("a recent measurement over the limit pauses uploads without listing again", async () => {
    const h = harness({ settings: block, snapshot: snap(5.2 * GB, T0 - 10_000, { objectCount: 40 }) });
    assert.equal(await h.monitor.gate(1 * MB), "pause");
    assert.equal(h.log.lists, 0);
  });

  test("with room left the upload goes ahead, and a file that would not fit is refused", async () => {
    const h = harness({ settings: block, snapshot: snap(2 * GB, T0 - 10_000) });
    assert.equal(await h.monitor.gate(50 * MB), "allow");
    const near = harness({ settings: block, snapshot: snap(4.97 * GB, T0 - 5_000) });
    assert.equal(await near.monitor.gate(100 * MB), "pause");
    assert.equal(await near.monitor.gate(10 * MB), "allow");
  });

  test("an old measurement is replaced before deciding, and a new size can lift the pause", async () => {
    const h = harness({ settings: block, snapshot: snap(5.5 * GB, T0 - 3_600_000) });
    h.log.size = 1 * GB;
    assert.equal(await h.monitor.gate(1 * MB), "allow");
    assert.equal(h.log.lists, 1);
    assert.equal(h.state.snapshot?.usage.totalBytes, 1 * GB);
  });

  test("close to the limit the measurement is kept fresher", async () => {
    const h = harness({ settings: block, snapshot: snap(4.8 * GB, T0 - 60_000) });
    h.log.size = 5.3 * GB;
    assert.equal(await h.monitor.gate(1 * MB), "pause");
    assert.equal(h.log.lists, 1, "60 s old is too old at 96% of the limit");
  });

  test("with no measurement yet, the first upload takes one", async () => {
    const h = harness({ settings: block });
    h.log.size = 6 * GB;
    assert.equal(await h.monitor.gate(1), "pause");
    assert.equal(h.log.lists, 1);
  });

  test("fails open: unreadable settings, or a bucket that cannot be listed, never stop uploads", async () => {
    const broken = harness({ settings: block });
    broken.log.readFails = true;
    assert.equal(await broken.monitor.gate(1 * MB), "allow");
    const down = harness({ settings: block });
    down.log.listFails = true;
    assert.equal(await down.monitor.gate(1 * MB), "allow", "no measurement and no bucket");
    const stale = harness({ settings: block, snapshot: snap(5.5 * GB, T0 - 3_600_000) });
    stale.log.listFails = true;
    assert.equal(await stale.monitor.gate(1 * MB), "pause", "an old number that says full is still better than none");
  });

  test("a partial listing can prove the bucket is full but never that there is room", async () => {
    const full = harness({ settings: block, snapshot: snap(5.1 * GB, T0 - 1_000, { complete: false }) });
    assert.equal(await full.monitor.gate(1 * MB), "pause");
    const unknown = harness({ settings: block, snapshot: snap(1 * GB, T0 - 1_000, { complete: false }) });
    assert.equal(await unknown.monitor.gate(1 * MB), "allow");
  });

  test("many uploads starting together cause one listing", async () => {
    const h = harness({ settings: block });
    h.log.size = 1 * GB;
    const answers = await Promise.all(Array.from({ length: 8 }, () => h.monitor.gate(1 * MB)));
    assert.ok(answers.every((answer) => answer === "allow"));
    assert.equal(h.log.lists, 1);
  });

  test("after an upload is published the bucket is looked at again, but only when something depends on it", async () => {
    const idle = harness({ settings: settings({ limitBytes: 5 * GB }) });
    await idle.monitor.afterUpload();
    assert.equal(idle.log.lists, 0);
    assert.equal(monitoringActive(settings({ limitBytes: 5 * GB })), false);

    const active = harness({ settings: settings({ limitBytes: 5 * GB, alertBrowser: true }), snapshot: snap(1 * GB, T0 - 30_000) });
    active.log.size = 5.4 * GB;
    await active.monitor.afterUpload();
    assert.equal(active.log.lists, 1);
    assert.equal(active.log.sent.length, 1, "the alert goes out as soon as the upload that crossed the limit is published");
    await active.monitor.afterUpload();
    assert.equal(active.log.lists, 1, "a second upload within seconds reuses the measurement");
  });
});

describe("wiring", () => {
  const routes = ["app/api/clips/upload/initiate/route.ts", "app/api/posts/upload/initiate/route.ts", "app/api/comments/media/initiate/route.ts"];

  test("all three upload routes ask the pause check first, before any rate-limit token or profile work", () => {
    for (const path of routes) {
      const source = read(path);
      const check = source.indexOf("uploadsPausedResponse(");
      assert.ok(check > 0, `${path} asks the pause check`);
      assert.ok(check < source.indexOf("ensureCurrentProfile()"), `${path}: before the profile lookup`);
      assert.ok(check < source.indexOf("consume_rate_limit"), `${path}: before a rate-limit token is used`);
      assert.match(source, /if \(paused\) return paused;/);
    }
    assert.match(read("app/api/clips/upload/initiate/route.ts"), /uploadsPausedResponse\(parsed\.data\.fileSize \+ \(parsed\.data\.posterSize \?\? 0\)\)/);
    assert.match(read("app/api/posts/upload/initiate/route.ts"), /files\.reduce\(\(total, file\) => total \+ file\.size, 0\)/);
    assert.match(read("app/api/comments/media/initiate/route.ts"), /uploadsPausedResponse\(parsed\.data\.size\)/);
  });

  test("the answer to users is a plain 503 that reveals no size or limit", () => {
    const guard = read("lib/storage-guard.ts");
    assert.match(guard, /status: 503/);
    assert.match(guard, /Uploads are paused for now/);
    const answer = guard.match(/Response\.json\(([\s\S]*?)\n  \);/)?.[1] ?? "";
    assert.ok(answer.includes("uploads_paused"));
    assert.doesNotMatch(answer, /\b(bytes|limit|GB|used|size)\b/i);
  });

  test("a published clip or photo post triggers a fresh look after the response", () => {
    for (const path of ["app/api/clips/upload/complete/route.ts", "app/api/posts/upload/complete/route.ts"]) {
      const source = read(path);
      assert.match(source, /import \{ after \} from "next\/server"/);
      assert.match(source, /after\(noteUploadPublished\);\n\s+after\(\(\) => announcePostMentions\(published\.data\.id\)\);\n\s+return Response\.json\(\{ id: published\.data\.id, status: "published" \}\)/);
    }
  });

  test("only the owner can read or change the settings, and the actions check it before anything else", () => {
    const actions = read("app/admin/settings/actions.ts");
    assert.match(actions, /^"use server";/);
    for (const name of ["saveStorageSettings", "sendTestStorageAlert"]) {
      const body = actions.slice(actions.indexOf(`export async function ${name}`));
      assert.ok(body.indexOf("assertOwner()") > 0 && body.indexOf("assertOwner()") < (name === "saveStorageSettings" ? body.indexOf("parseStorageSettings") : body.indexOf("pushConfigured")), name);
    }
    assert.deepEqual([...actions.matchAll(/^export async function (\w+)/gm)].map((match) => match[1]), ["saveStorageSettings", "sendTestStorageAlert"]);
    assert.match(read("lib/admin/storage-config.ts"), /export const getStorageConfig = cache\(async \(\): Promise<StorageConfig> => \{\n\s+await assertOwner\(\);/);
    assert.match(read("lib/admin/storage-config.ts"), /export async function getAlertChannel\(\)[^{]*\{\n\s+await assertOwner\(\);/);
    assert.match(read("app/admin/settings/page.tsx"), /await ownerOrNotFound\(\);/);
  });

  test("the admin menu lists Back to DawnClips, Settings, Sign out in that order", () => {
    const menu = read("components/admin/owner-menu.tsx");
    const order = ["Back to DawnClips", "Settings", "Sign out"].map((label) => menu.indexOf(`label: "${label}"`));
    assert.ok(order.every((index) => index > 0) && order[0] < order[1] && order[1] < order[2], String(order));
    assert.match(menu, /label: "Settings", icon: Settings, href: "\/admin\/settings"/);
  });

  test("the dashboard reads the one stored measurement and falls back to the cached listing only without the table", () => {
    const source = read("lib/admin/r2-usage.ts");
    assert.match(source, /\(await storedUsage\(\)\) \?\? \(await listBucketUsage\(\)\)/);
    assert.match(source, /"use cache"/);
    assert.match(read("components/admin/r2-card.tsx"), /config\.limitBytes/);
  });

  test("the Recent activity query uses no embedded select (an embed can be ambiguous and failed in production)", () => {
    const source = read("lib/admin/activity.ts");
    assert.doesNotMatch(source, /select\([^)]*\w+\([^)]*\)[^)]*\)/, "no PostgREST embed such as profiles(username)");
    assert.match(source, /\.in\("id", authorIds\)/);
    assert.match(source, /logDbError\("\[admin\] recent activity failed"/);
  });

  test("the settings table is server only", () => {
    const sql = read("supabase/schema-phase20.sql").replace(/^--.*$/gm, "");
    assert.match(sql, /alter table public\.admin_settings enable row level security/);
    assert.match(sql, /revoke all on public\.admin_settings from anon, authenticated/);
    assert.doesNotMatch(sql, /create policy/i);
    assert.doesNotMatch(sql, /grant [^;]*(anon|authenticated)/i);
    assert.doesNotMatch(sql, /\b(drop|delete|truncate)\b/i);
    assert.match(sql, /constraint admin_settings_single_row check \(id\)/);
  });
});

describe("schema-phase20.sql on a real database", () => {
  type Db = { exec: (sql: string) => Promise<unknown>; query: (sql: string) => Promise<{ rows: Array<Record<string, unknown>> }>; close: () => Promise<void> };
  async function pglite(): Promise<Db | null> {
    try {
      const name = "@electric-sql/pglite";
      const mod = (await import(name)) as { PGlite: new () => Db };
      return new mod.PGlite();
    } catch (error) {
      if (error instanceof Error && /Cannot find|ERR_MODULE_NOT_FOUND/.test(error.message)) return null;
      throw error;
    }
  }

  test("runs twice, leaves one default row, and rejects values the app would never write", async (t) => {
    const db = await pglite();
    if (!db) return t.skip("pglite is not installed");
    try {
      await db.exec("create role anon; create role authenticated; create role service_role;");
      const phase = read("supabase/schema-phase20.sql");
      await db.exec(phase);
      await db.exec(phase);
      const row = (await db.query("select * from public.admin_settings")).rows;
      assert.equal(row.length, 1);
      assert.equal(row[0].limit_action, "alert");
      assert.equal(row[0].storage_limit_bytes, null);
      assert.equal(row[0].alert_browser, false);
      await db.exec("update public.admin_settings set storage_limit_bytes = 5000000000, limit_action = 'block_uploads', warning_enabled = true, warning_bytes = 4000000000");
      await assert.rejects(db.exec("insert into public.admin_settings (id) values (false)"), /check|violat|duplicate/i);
      await assert.rejects(db.exec("update public.admin_settings set limit_action = 'delete_everything'"), /admin_settings_action/);
      await assert.rejects(db.exec("update public.admin_settings set storage_limit_bytes = 5"), /admin_settings_limit_range/);
      await assert.rejects(db.exec("update public.admin_settings set warning_bytes = -1"), /admin_settings_warning_range/);
      const rls = (await db.query("select relrowsecurity from pg_class where relname = 'admin_settings'")).rows[0];
      assert.equal(rls.relrowsecurity, true);
      const grants = (await db.query("select grantee, privilege_type from information_schema.role_table_grants where table_name = 'admin_settings' and grantee in ('anon', 'authenticated')")).rows;
      assert.equal(grants.length, 0, "the browser roles have no access at all");
    } finally {
      await db.close();
    }
  });
});
