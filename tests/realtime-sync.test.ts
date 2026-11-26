import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, mock, test } from "node:test";
import { mergeServerComments, revealAfterSync } from "../lib/comment-sync";
import {
  FALLBACK_POLL_MS,
  HIDDEN_GRACE_MS,
  LIVE_POLL_MS,
  SIGNAL_DEBOUNCE_MS,
  TOKEN_REFRESH_MS,
  createCoalescer,
  createMutationTracker,
  isConnected,
  isStaleRefresh,
  pollInterval,
} from "../lib/live-sync";
import { mergeNotifications } from "../lib/notification-sync";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("live sync timing", () => {
  test("a connected socket only needs a slow safety net; without one the page checks quickly", () => {
    assert.equal(pollInterval(true), LIVE_POLL_MS);
    assert.equal(pollInterval(false), FALLBACK_POLL_MS);
    assert.ok(FALLBACK_POLL_MS < LIVE_POLL_MS);
    assert.ok(FALLBACK_POLL_MS >= 10_000, "never hammers the server");
  });
  test("the session token is refreshed well before a minute is up, and a hidden tab lets go of its socket", () => {
    assert.ok(TOKEN_REFRESH_MS < 60_000);
    assert.ok(HIDDEN_GRACE_MS >= 30_000 && HIDDEN_GRACE_MS <= 120_000);
  });
  test("only SUBSCRIBED counts as connected", () => {
    assert.equal(isConnected("SUBSCRIBED"), true);
    for (const status of ["CHANNEL_ERROR", "TIMED_OUT", "CLOSED", "JOINING"]) assert.equal(isConnected(status), false, status);
  });
  test("a burst of changes becomes one refresh", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const run = mock.fn();
    const coalescer = createCoalescer(run, SIGNAL_DEBOUNCE_MS);
    for (let index = 0; index < 50; index += 1) {
      coalescer.push();
      t.mock.timers.tick(SIGNAL_DEBOUNCE_MS - 1);
    }
    assert.equal(run.mock.callCount(), 0, "keeps waiting while changes keep coming");
    t.mock.timers.tick(SIGNAL_DEBOUNCE_MS);
    assert.equal(run.mock.callCount(), 1);
    coalescer.push();
    coalescer.cancel();
    t.mock.timers.tick(SIGNAL_DEBOUNCE_MS * 2);
    assert.equal(run.mock.callCount(), 1, "a cancelled refresh never runs");
  });
});

describe("answers older than what this device just did are dropped", () => {
  test("stale while a change runs, and for answers requested before the change", () => {
    assert.equal(isStaleRefresh(100, 0, 1), true);
    assert.equal(isStaleRefresh(100, 100, 0), true);
    assert.equal(isStaleRefresh(100, 150, 0), true);
    assert.equal(isStaleRefresh(200, 150, 0), false);
  });
  test("the tracker follows begin and end, and ending twice counts once", (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1000 });
    const tracker = createMutationTracker();
    assert.equal(tracker.isStale(1000), false);
    const end = tracker.begin();
    t.mock.timers.tick(50);
    assert.equal(tracker.isStale(1050), true, "running");
    end();
    end();
    t.mock.timers.tick(50);
    assert.equal(tracker.isStale(1050), true, "asked before it finished");
    assert.equal(tracker.isStale(1200), false, "asked after it finished");
    const second = tracker.begin();
    tracker.begin()();
    assert.equal(tracker.isStale(9999), true, "one change is still running");
    second();
    assert.equal(tracker.isStale(9999), false);
  });
});

type C = Parameters<typeof mergeServerComments>[0][number];
const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes)).toISOString();
const c = (id: string, parent: string | null, minutes: number, extra: Partial<C> = {}): C => ({
  id,
  parent_id: parent,
  content: `text ${id}`,
  created_at: at(minutes),
  deleted: false,
  is_own: false,
  likes_count: 0,
  liked: false,
  username: `user-${id}`,
  display_name: `User ${id}`,
  avatar_url: null,
  media: null,
  ...extra,
});

describe("merging a fresh comment list into the one on screen", () => {
  test("nothing changed: the very same list comes back, so nothing is redrawn", () => {
    const local = [c("a", null, 1), c("b", "a", 2)];
    const result = mergeServerComments(local, [c("a", null, 1), c("b", "a", 2)]);
    assert.equal(result.comments, local);
    assert.deepEqual([result.added, result.removed], [[], []]);
  });
  test("a new comment (top-level or reply) is added in server order and reported as added", () => {
    const local = [c("a", null, 1)];
    const result = mergeServerComments(local, [c("a", null, 1), c("b", "a", 2), c("n", null, 3)]);
    assert.deepEqual(result.comments.map((item) => item.id), ["a", "b", "n"]);
    assert.deepEqual(result.added.map((item) => item.id), ["b", "n"]);
    assert.equal(result.comments[0], local[0], "the comment that did not change keeps its object");
  });
  test("a comment gone from the server (deleted elsewhere) is removed and reported", () => {
    const local = [c("a", null, 1), c("b", "a", 2), c("z", null, 3)];
    const result = mergeServerComments(local, [c("z", null, 3)]);
    assert.deepEqual(result.comments.map((item) => item.id), ["z"]);
    assert.deepEqual(result.removed.map((item) => item.id), ["a", "b"]);
  });
  test("an edit and a like count from elsewhere are picked up", () => {
    const local = [c("a", null, 1)];
    const result = mergeServerComments(local, [c("a", null, 1, { content: "changed", edited_at: at(9), likes_count: 4 })]);
    assert.equal(result.comments[0].content, "changed");
    assert.equal(result.comments[0].edited_at, at(9));
    assert.equal(result.comments[0].likes_count, 4);
    assert.deepEqual(result.added, []);
  });
  test("a comment still being posted from this device (temporary id) stays, after the server's comments", () => {
    const local = [c("a", null, 1), c("temp-1", null, 5, { is_own: true })];
    const result = mergeServerComments(local, [c("a", null, 1), c("b", null, 2)]);
    assert.deepEqual(result.comments.map((item) => item.id), ["a", "b", "temp-1"]);
    assert.deepEqual(result.removed, [], "a temporary comment is never treated as deleted");
  });
  test("a comment being deleted from this device is not brought back, and a like being sent keeps what is shown", () => {
    const local = [c("a", null, 1, { liked: true, likes_count: 3 }), c("b", null, 2)];
    const server = [c("a", null, 1, { liked: false, likes_count: 2 }), c("b", null, 2), c("g", null, 3)];
    const result = mergeServerComments(local, server, { likes: new Set(["a"]), deletes: new Set(["g"]) });
    assert.deepEqual(result.comments.map((item) => item.id), ["a", "b"]);
    assert.equal(result.comments[0].liked, true);
    assert.equal(result.comments[0].likes_count, 3);
    assert.deepEqual(result.added, []);
  });
  test("a picture keeps its signed address across refreshes, so it is not loaded again", () => {
    const local = [c("a", null, 1, { media: { id: "m1", url: "https://r2/old-signature" } as C["media"] })];
    const same = mergeServerComments(local, [c("a", null, 1, { media: { id: "m1", url: "https://r2/new-signature" } as C["media"] })]);
    assert.equal(same.comments, local);
    const other = mergeServerComments(local, [c("a", null, 1, { media: { id: "m2", url: "https://r2/other" } as C["media"] })]);
    assert.equal((other.comments[0].media as unknown as { url: string }).url, "https://r2/other");
  });
});

describe("replies that arrive under a conversation that is already open", () => {
  const before = [c("root", null, 0), c("r1", "root", 1), c("r2", "root", 2)];
  const after = [...before, c("r3", "r1", 3)];
  test("fully opened: the new reply is shown too", () => {
    assert.deepEqual(revealAfterSync({ root: 2 }, before, after, [after[3]]), { root: Infinity });
    assert.deepEqual(revealAfterSync({ root: Infinity }, before, after, [after[3]]), { root: Infinity });
  });
  test("folded or only partly opened: only the count on the button grows", () => {
    const shown = { root: 1 };
    assert.equal(revealAfterSync(shown, before, after, [after[3]]), shown);
    const none = {};
    assert.equal(revealAfterSync(none, before, after, [after[3]]), none);
  });
  test("a new top-level comment, or a first reply to a comment without replies, changes nothing", () => {
    const top = [...before, c("t", null, 4)];
    const shown = { root: 2 };
    assert.equal(revealAfterSync(shown, before, top, [top[3]]), shown);
    const lone = [c("t0", null, 0)];
    const withFirstReply = [...lone, c("x", "t0", 5)];
    const empty = {};
    assert.equal(revealAfterSync(empty, lone, withFirstReply, [withFirstReply[1]]), empty);
  });
});

describe("merging a fresh notification list", () => {
  const n = (id: string, is_read: boolean, minutes = 0) => ({ id, is_read, created_at: at(minutes) });
  test("read on another device: the list follows", () => {
    const local = [n("a", false), n("b", false)];
    const merged = mergeNotifications(local, [n("a", true), n("b", false)]);
    assert.deepEqual(merged.map((item) => item.is_read), [true, false]);
  });
  test("a new notification is added at the top as the server orders it", () => {
    const merged = mergeNotifications([n("a", false)], [n("new", false, 5), n("a", false)]);
    assert.deepEqual(merged.map((item) => item.id), ["new", "a"]);
  });
  test("reading is one-way: an older answer cannot make a read notification unread again", () => {
    const merged = mergeNotifications([n("a", true)], [n("a", false)]);
    assert.equal(merged[0].is_read, true);
  });
  test("nothing changed: the same list comes back", () => {
    const local = [n("a", true), n("b", false)];
    assert.equal(mergeNotifications(local, [n("a", true), n("b", false)]), local);
  });
});

describe("wiring", () => {
  test("the unread route reports a failure as a failure, never as zero, and is not cached", () => {
    const source = read("app/api/notifications/unread/route.ts");
    assert.match(source, /export async function GET/);
    assert.doesNotMatch(source, /export async function (POST|PATCH|DELETE)/);
    assert.match(source, /isAuthenticated/);
    assert.match(source, /"unread_notification_count"/);
    assert.match(source, /no-store/);
    assert.doesNotMatch(source, /unreadCount\(/, "the helper that turns an error into 0 is not used here");
  });
  test("the socket uses the browser client with the anon key and the person's own token, and nothing else", () => {
    const client = read("lib/live-client.ts");
    assert.match(client, /createBrowserSupabaseClient/);
    assert.doesNotMatch(client, /service_role|SERVICE_ROLE|admin/i);
    assert.match(client, /removeAllChannels/);
    const hook = read("lib/use-live-sync.ts");
    assert.match(hook, /postgres_changes/);
    assert.match(hook, /visibilitychange/);
    assert.match(hook, /setAuth\(\)/);
    assert.doesNotMatch(hook, /payload/, "the content of a change is never used");
    const browser = read("lib/supabase/browser.ts");
    assert.doesNotMatch(browser, /service/i);
  });
  test("the app shell listens for notifications only for a signed-in profile", () => {
    const shell = read("components/layout/app-shell.tsx");
    assert.match(shell, /<NotificationSync profileId=\{data\.viewer\.id\} \/>/);
    assert.match(shell, /data\.status === "ready" && data\.viewer/);
    const sync = read("components/notifications/notification-sync.tsx");
    assert.match(sync, /recipient_id=eq\./);
    assert.match(sync, /isSignedIn && userId/);
    assert.match(sync, /\/api\/notifications\/unread/);
  });
  test("the notification list reloads on the event, and marking read is guarded against stale answers", () => {
    const list = read("components/notifications/notification-list.tsx");
    assert.match(list, /NOTIFICATIONS_CHANGED_EVENT/);
    assert.match(list, /beginLocalChange\(\)/);
    assert.match(list, /endLocalChange\(\)/);
    assert.match(list, /mergeNotifications/);
    assert.match(list, /refreshIsStale/);
  });
  test("the comment list listens for its own clip, for signed-in viewers only, and guards every local change", () => {
    const source = read("components/social/comment-section.tsx");
    assert.match(source, /useLiveSync\(/);
    assert.match(source, /enabled: Boolean\(isSignedIn\) && !loading && !loadError/);
    assert.match(source, /clip_id=eq\.\$\{clipId\}/);
    assert.match(source, /mergeServerComments/);
    assert.match(source, /revealAfterSync/);
    assert.equal((source.match(/tracker\.begin\(\)/g) ?? []).length, 4, "post, edit, like and delete");
    assert.equal((source.match(/endMutation\(\)/g) ?? []).length, 4, "post, edit, like and delete each end their change in a finally block");
    assert.match(source, /<FreshBar/);
  });
  test("the yellow line is the accent colour, is removed after it has been seen, and is never permanent", async () => {
    const source = read("components/social/fresh-bar.tsx");
    const { FRESH_MAX_MS, FRESH_SEEN_MS } = await import("../components/social/fresh-bar");
    assert.equal(FRESH_SEEN_MS, 8_000);
    assert.ok(FRESH_MAX_MS > FRESH_SEEN_MS && FRESH_MAX_MS <= 10 * 60_000);
    assert.match(source, /IntersectionObserver/);
    assert.match(source, /visibilitychange/);
    assert.match(read("components/social/comment-section.tsx"), /bg-accent/);
  });
  test("timestamps keep themselves up to date, but only while they are less than an hour old", async () => {
    const { isWithinTheHour } = await import("../lib/use-clock");
    assert.equal(isWithinTheHour(new Date(Date.now() - 30_000).toISOString()), true);
    assert.equal(isWithinTheHour(new Date(Date.now() - 59 * 60_000).toISOString()), true);
    assert.equal(isWithinTheHour(new Date(Date.now() - 61 * 60_000).toISOString()), false);
    assert.equal(isWithinTheHour("not-a-date"), false);
    assert.match(read("components/ui/relative-time.tsx"), /useClock\(isWithinTheHour\(value\)\)/);
  });
});

describe("schema-phase19.sql", () => {
  const phase = read("supabase/schema-phase19.sql");
  test("only adds the two tables to the publication; changes no table, policy or row", () => {
    assert.match(phase, /alter publication supabase_realtime add table public\.%I/);
    assert.match(phase, /array\['comments', 'notifications'\]/);
    assert.doesNotMatch(phase, /\b(drop|delete|truncate)\b\s+(table|from|policy)/i);
    assert.doesNotMatch(phase, /create (or replace )?(function|policy|table)/i);
    assert.doesNotMatch(phase, /alter table/i);
  });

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
  const published = async (db: Db) =>
    (await db.query("select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by tablename")).rows.map((row) => row.tablename);

  test("adds comments and notifications once, and running it again changes nothing", async (t) => {
    const db = await pglite();
    if (!db) return t.skip("PGlite is not installed");
    try {
      await db.exec("create table public.comments (id uuid primary key); create table public.notifications (id uuid primary key); create table public.likes (id uuid primary key); create publication supabase_realtime;");
      await db.exec(phase);
      assert.deepEqual(await published(db), ["comments", "notifications"]);
      await db.exec(phase);
      assert.deepEqual(await published(db), ["comments", "notifications"]);
    } finally {
      await db.close();
    }
  });
  test("does nothing, without an error, where Realtime is not enabled", async (t) => {
    const db = await pglite();
    if (!db) return t.skip("PGlite is not installed");
    try {
      await db.exec("create table public.comments (id uuid primary key); create table public.notifications (id uuid primary key);");
      await db.exec(phase);
      assert.deepEqual((await db.query("select 1 from pg_publication")).rows, []);
    } finally {
      await db.close();
    }
  });
  test("leaves a publication that already covers every table alone", async (t) => {
    const db = await pglite();
    if (!db) return t.skip("PGlite is not installed");
    try {
      await db.exec("create table public.comments (id uuid primary key); create table public.notifications (id uuid primary key); create publication supabase_realtime for all tables;");
      await db.exec(phase);
    } finally {
      await db.close();
    }
  });
  test("is part of schema.sql, exactly as written (phase 20 follows it)", () => {
    const schema = read("supabase/schema.sql");
    assert.ok(schema.includes(phase.trimEnd()));
    assert.ok(schema.lastIndexOf(phase.trimEnd()) < schema.lastIndexOf(read("supabase/schema-phase20.sql").trimEnd()));
    assert.match(read("README.md"), /schema-phase19\.sql/);
  });
});
