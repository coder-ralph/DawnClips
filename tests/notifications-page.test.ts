import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { groupNotificationsByTime, notificationBucket } from "../lib/notification-groups";
import { type CommentRow, SNIPPET_MAX, snippetForNotice, toSnippet } from "../lib/notification-details-core";
import { mergeNotifications } from "../lib/notification-sync";
import { formatCompactRelativeTime } from "../lib/video";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

// Local-time constructors, so the tests mean the same thing in every time zone.
const now = new Date(2026, 11, 10, 15, 16); // Dec 10 2026, 3:16 PM
const daysAgo = (days: number, hour = 12) => new Date(2026, 11, 10 - days, hour, 0).toISOString();

describe("time buckets", () => {
  test("today, last 7 days, last 30 days, earlier: by calendar day, not by 24-hour windows", () => {
    assert.equal(notificationBucket(new Date(2026, 11, 10, 0, 5).toISOString(), now), "today");
    assert.equal(notificationBucket(new Date(2026, 11, 9, 23, 59).toISOString(), now), "week", "a few hours ago but yesterday");
    assert.equal(notificationBucket(daysAgo(1), now), "week");
    assert.equal(notificationBucket(daysAgo(7), now), "week");
    assert.equal(notificationBucket(daysAgo(8), now), "month");
    assert.equal(notificationBucket(daysAgo(30), now), "month");
    assert.equal(notificationBucket(daysAgo(31), now), "earlier");
    assert.equal(notificationBucket(daysAgo(400), now), "earlier");
  });
  test("a time a little in the future counts as today; an unreadable date goes to earlier", () => {
    assert.equal(notificationBucket(new Date(2026, 11, 10, 15, 30).toISOString(), now), "today");
    assert.equal(notificationBucket("not a date", now), "earlier");
  });
  test("a header exists only for a bucket that has rows, in a fixed order, and rows keep their order", () => {
    const items = [
      { id: "a", created_at: daysAgo(0, 9) },
      { id: "b", created_at: daysAgo(40) },
      { id: "c", created_at: daysAgo(0, 8) },
      { id: "d", created_at: daysAgo(3) },
    ];
    const groups = groupNotificationsByTime(items, now);
    assert.deepEqual(groups.map((group) => [group.key, group.label]), [["today", "Today"], ["week", "Last 7 days"], ["earlier", "Earlier"]]);
    assert.deepEqual(groups[0].items.map((item) => item.id), ["a", "c"]);
    assert.deepEqual(groupNotificationsByTime([], now), []);
  });
});

describe("compact time", () => {
  const at = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();
  test("now, minutes, hours, days, weeks, years, rounded down", () => {
    const label = (seconds: number) => formatCompactRelativeTime(at(seconds), now.getTime());
    assert.equal(label(5), "now");
    assert.equal(label(59), "now");
    assert.equal(label(60), "1m");
    assert.equal(label(59 * 60 + 59), "59m");
    assert.equal(label(9 * 3600 + 1800), "9h");
    assert.equal(label(2 * 86_400 + 5), "2d");
    assert.equal(label(6 * 86_400 + 86_399), "6d");
    assert.equal(label(7 * 86_400), "1w");
    assert.equal(label(35 * 86_400), "5w");
    assert.equal(label(70 * 86_400), "10w");
    assert.equal(label(365 * 86_400), "1y");
  });
  test("a time in the future reads as now, and nonsense as nothing", () => {
    assert.equal(formatCompactRelativeTime(new Date(now.getTime() + 60_000).toISOString(), now.getTime()), "now");
    assert.equal(formatCompactRelativeTime("nope", now.getTime()), "");
  });
});

describe("comment snippets", () => {
  test("one line: whitespace collapsed, long text cut with an ellipsis, empty text is nothing", () => {
    assert.equal(toSnippet("  hello\n\n  world  "), "hello world");
    assert.equal(toSnippet(""), null);
    assert.equal(toSnippet("   \n "), null);
    assert.equal(toSnippet(42), null);
    const cut = toSnippet("a".repeat(500));
    assert.ok(cut && Array.from(cut).length === SNIPPET_MAX && cut.endsWith("…"));
    assert.equal(toSnippet("😂".repeat(SNIPPET_MAX)), "😂".repeat(SNIPPET_MAX), "counts characters, not UTF-16 units");
  });

  const at = (ms: number) => new Date(Date.UTC(2026, 11, 10, 6, 0, 0) + ms).toISOString();
  const comment = (id: string, over: Partial<CommentRow>): CommentRow => ({
    id,
    clip_id: "clip-1",
    user_id: "ana",
    parent_id: null,
    content: `text ${id}`,
    created_at: at(0),
    ...over,
  });
  const notice = (type: "comment" | "reply" | "comment_like" | "mention_comment" | "like", over: Record<string, unknown> = {}) => ({
    id: "n1",
    type,
    reference_id: "clip-1",
    comment_id: null,
    actor_id: "ana",
    created_at: at(1000),
    ...over,
  });

  test("a liked comment or a comment mention uses that comment", () => {
    const rows = [comment("c1", { content: "😂😂" }), comment("c2", { content: "other" })];
    assert.equal(snippetForNotice(notice("comment_like", { comment_id: "c1" }), rows), "😂😂");
    assert.equal(snippetForNotice(notice("mention_comment", { comment_id: "c2" }), rows), "other");
    assert.equal(snippetForNotice(notice("comment_like", { comment_id: "gone" }), rows), null);
    assert.equal(snippetForNotice(notice("comment_like", { comment_id: null }), rows), null);
  });
  test("a comment notification takes the person's newest top-level comment written before it, not a reply and not a later one", () => {
    const rows = [
      comment("old", { created_at: at(-60_000), content: "first" }),
      comment("new", { created_at: at(0), content: "second" }),
      comment("reply", { created_at: at(500), parent_id: "x", content: "a reply" }),
      comment("later", { created_at: at(60_000), content: "after the notification" }),
      comment("other-person", { user_id: "bo", created_at: at(900), content: "someone else" }),
      comment("other-post", { clip_id: "clip-2", created_at: at(900), content: "other post" }),
    ];
    assert.equal(snippetForNotice(notice("comment"), rows), "second");
    assert.equal(snippetForNotice(notice("comment", { created_at: at(-30_000) }), rows), "first", "each notification finds its own comment");
  });
  test("a reply notification takes the person's newest reply", () => {
    const rows = [comment("top", { content: "top level" }), comment("r", { parent_id: "top", created_at: at(500), content: "my reply" })];
    assert.equal(snippetForNotice(notice("reply"), rows), "my reply");
  });
  test("a comment written a moment after the notification still matches (clock slack); a likes notification has no snippet", () => {
    const rows = [comment("c", { created_at: at(1000 + 3000), content: "just in time" })];
    assert.equal(snippetForNotice(notice("comment"), rows), "just in time");
    assert.equal(snippetForNotice(notice("like"), rows), null);
    assert.equal(snippetForNotice(notice("comment", { actor_id: null }), rows), null);
  });
});

describe("keeping the pictures on screen", () => {
  const n = (id: string, read: boolean, picture?: string) => ({ id, is_read: read, created_at: "2026-12-10T00:00:00Z", thumbnail_url: picture });
  test("a new answer keeps the address a picture already has, so thumbnails do not reload", () => {
    const merged = mergeNotifications([n("a", false, "https://r2/a?sig=1")], [n("new", false), n("a", false, "https://r2/a?sig=2")]);
    assert.equal(merged[1].thumbnail_url, "https://r2/a?sig=1");
    assert.equal(merged[0].id, "new");
  });
  test("a picture that was missing is taken from the answer", () => {
    const merged = mergeNotifications([n("a", false), n("b", true)], [n("a", true, "https://r2/a?sig=2"), n("b", true)]);
    assert.equal(merged[0].thumbnail_url, "https://r2/a?sig=2");
  });
  test("nothing changed but a new signature: the same list comes back untouched", () => {
    const local = [n("a", true, "https://r2/a?sig=1")];
    assert.equal(mergeNotifications(local, [n("a", true, "https://r2/a?sig=2")]), local);
  });
});

describe("wiring", () => {
  test("the page and the refresh route read through the same function, so a reload keeps thumbnails and snippets", () => {
    const page = strip(read("app/(main)/notifications/page.tsx"));
    const route = strip(read("app/api/notifications/route.ts"));
    assert.match(page, /listNotificationsWithDetails\(\)/);
    assert.match(route, /listNotificationsWithDetails\(\)/);
    for (const source of [page, route]) assert.doesNotMatch(source, /"list_notifications"/);
  });
  test("details are read with the viewer's own token; the privileged client is used only for the cover of a post the viewer can see", () => {
    const source = strip(read("lib/notification-details.ts"));
    assert.match(source, /import "server-only"/);
    assert.match(source, /createServerSupabaseClient\(\)/);
    assert.equal((source.match(/createAdminSupabaseClient\(\)/g) ?? []).length, 1);
    const covers = source.slice(source.indexOf("async function photoCovers"), source.indexOf("export async function listNotificationsWithDetails"));
    assert.match(covers, /createAdminSupabaseClient\(\)/);
    assert.match(covers, /"post_media"/);
    assert.match(source, /photoCovers\(clipRows\.filter\(\(clip\) => clip\.kind === "photo"\)\)/, "only posts the viewer's own query returned");
    assert.match(source, /\.eq\("status", "published"\)/);
    assert.match(source, /signPostCover\(/);
  });
  test("the list groups after hydration, shows the Follow back button and the compact time, and keeps its read handling", () => {
    const list = strip(read("components/notifications/notification-list.tsx"));
    assert.match(list, /groupNotificationsByTime\(items\)/);
    assert.match(list, /useSyncExternalStore\(noSubscription, \(\) => true, \(\) => false\)/);
    assert.match(list, /<FollowButton[^>]*followLabel="Follow back"/);
    assert.match(list, /<RelativeTime value=\{item\.created_at\} compact \/>/);
    assert.match(list, /Mark all as read/);
    assert.match(list, /aria-label=\{`Mark notification from \$\{name\} as read`\}/);
    assert.doesNotMatch(list, /description=/, "no line under the header");
  });
});
