import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  commentCounts,
  commentGroup,
  commentTarget,
  filterComments,
  groupCommentsByTime,
  parseProfileComments,
  pluralCount,
} from "../lib/profile-comments";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

// Dates are built in local time, the way the groups are worked out, so the tests do not depend on the machine's zone.
const at = (year: number, month: number, day: number, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute).toISOString();
const label = (createdAt: string, now: Date) => commentGroup(createdAt, now).label;

test("Today is the same calendar day, however early or late", () => {
  const now = new Date(2026, 11, 1, 10, 41);
  assert.equal(label(at(2026, 12, 1, 0, 5), now), "Today");
  assert.equal(label(at(2026, 12, 1, 10, 40), now), "Today");
  // A comment dated a little ahead of this device's clock is still today.
  assert.equal(label(at(2026, 12, 1, 23, 59), now), "Today");
  assert.equal(label(at(2026, 12, 3, 9), now), "Today");
  // Yesterday late at night is not today, even though it is only minutes ago.
  assert.equal(label(at(2026, 11, 30, 23, 59), new Date(2026, 11, 1, 0, 3)), "This week");
});

test("This week is 1 to 7 calendar days ago, across a month change too", () => {
  const now = new Date(2026, 11, 1, 10, 41);
  assert.equal(label(at(2026, 11, 30), now), "This week");
  assert.equal(label(at(2026, 11, 24, 0, 1), now), "This week", "7 days ago is still this week");
  assert.equal(label(at(2026, 11, 23, 23, 59), now), "November 2026", "8 days ago is not");
});

test("This month is earlier in the current month and more than 7 days ago", () => {
  const now = new Date(2026, 10, 30, 9);
  assert.equal(label(at(2026, 11, 29), now), "This week");
  assert.equal(label(at(2026, 11, 23), now), "This week", "7 days ago");
  assert.equal(label(at(2026, 11, 22), now), "This month", "8 days ago");
  assert.equal(label(at(2026, 11, 1, 0, 1), now), "This month");
});

test("an earlier month of this year is named with its year, and an earlier year by the year alone", () => {
  const now = new Date(2026, 10, 30, 9);
  assert.equal(label(at(2026, 10, 31), now), "October 2026");
  assert.equal(label(at(2026, 3, 2), now), "March 2026");
  assert.equal(label(at(2026, 1, 1, 0, 0), now), "January 2026");
  assert.equal(label(at(2025, 12, 31), now), "2025");
  assert.equal(label(at(2024, 6, 1), now), "2024");
});

test("the rules hold over a new year", () => {
  const now = new Date(2027, 0, 3, 12);
  assert.equal(label(at(2027, 1, 3, 1), now), "Today");
  assert.equal(label(at(2026, 12, 28), now), "This week");
  assert.equal(label(at(2026, 12, 20), now), "2026", "a previous year is named by its year");
  assert.equal(label(at(2027, 1, 1), now), "This week");
  assert.equal(label(at(2025, 6, 1), now), "2025");
});

test("groups run from newest to oldest and keep the order inside each group", () => {
  const now = new Date(2026, 11, 20, 10);
  const items = [
    { id: "today", createdAt: at(2026, 12, 20, 8) },
    { id: "week-b", createdAt: at(2026, 12, 18) },
    { id: "week-a", createdAt: at(2026, 12, 14) },
    { id: "month", createdAt: at(2026, 12, 5) },
    { id: "nov-b", createdAt: at(2026, 11, 28) },
    { id: "nov-a", createdAt: at(2026, 11, 2) },
    { id: "mar", createdAt: at(2026, 3, 9) },
    { id: "y2025", createdAt: at(2025, 8, 1) },
    { id: "y2024", createdAt: at(2024, 8, 1) },
  ];
  const groups = groupCommentsByTime(items, now);
  assert.deepEqual(groups.map((group) => group.label), ["Today", "This week", "This month", "November 2026", "March 2026", "2025", "2024"]);
  assert.deepEqual(groups.map((group) => group.items.map((item) => item.id)), [["today"], ["week-b", "week-a"], ["month"], ["nov-b", "nov-a"], ["mar"], ["y2025"], ["y2024"]]);
  // An empty group is never listed, and the order does not depend on the order of the input.
  assert.deepEqual(groupCommentsByTime([...items].reverse(), now).map((group) => group.label), ["Today", "This week", "This month", "November 2026", "March 2026", "2025", "2024"]);
  assert.deepEqual(groupCommentsByTime([], now), []);
});

test("the screenshots' example groups: a comment 5 days ago and November ones, seen on 1 December", () => {
  const now = new Date(2026, 11, 1, 10, 41);
  const groups = groupCommentsByTime(
    [{ createdAt: at(2026, 11, 26) }, { createdAt: at(2026, 11, 23) }, { createdAt: at(2026, 11, 17) }],
    now,
  );
  assert.deepEqual(groups.map((group) => [group.label, group.items.length]), [["This week", 1], ["November 2026", 2]]);
});

test("rows from the database are read safely", () => {
  const rows = parseProfileComments([
    {
      id: "c1",
      clip_id: "p1",
      kind: "photo",
      title: "A post",
      content: "hello",
      created_at: "2026-11-20T10:00:00Z",
      likes_count: 3,
      replies_count: "2",
      clip_user_id: "u1",
      clip_username: "maker",
      clip_display_name: "Maker",
      clip_description: "About it",
      clip_created_at: "2026-11-01T10:00:00Z",
      thumbnail_url: "https://cdn.example/ignored.jpg",
      cover: { id: "m1", width: 100, height: 50, mime_type: "image/webp" },
    },
    { id: "c2", clip_id: "v1", kind: "video", title: "", content: "", created_at: "2026-11-21T10:00:00Z", likes_count: -4, thumbnail_url: "https://cdn.example/t.jpg", cover: { id: "x" } },
    { id: "", clip_id: "v1", created_at: "2026-11-21T10:00:00Z" },
    { id: "c4", clip_id: "v1", created_at: "not a date" },
    null,
    "junk",
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].href, "/post/p1#comments");
  assert.equal(rows[0].clipId, "p1", "the clip id stays on the item: the thumbnail may need it to look up the clip's poster");
  assert.equal(rows[1].clipId, "v1");
  assert.equal(rows[0].likes, 3);
  assert.equal(rows[0].replies, 2);
  assert.deepEqual(rows[0].owner, { username: "maker", displayName: "Maker" });
  assert.equal(rows[0].videoThumbnailUrl, null, "a photo post never uses a video thumbnail");
  assert.deepEqual(rows[0].cover, { id: "m1", width: 100, height: 50, mime_type: "image/webp" });
  assert.equal(rows[1].href, "/clip/v1#comments");
  assert.equal(rows[1].likes, 0, "a bad count is shown as 0");
  assert.equal(rows[1].videoThumbnailUrl, "https://cdn.example/t.jpg");
  assert.equal(rows[1].cover, null, "a video has no photo cover");
  assert.deepEqual(parseProfileComments(null), []);
  assert.deepEqual(parseProfileComments({}), []);
});

test("counts and filters: All, On Clips and On Posts", () => {
  const items = [{ kind: "video" as const, id: 1 }, { kind: "photo" as const, id: 2 }, { kind: "video" as const, id: 3 }];
  assert.deepEqual(commentCounts(items), { all: 3, clip: 2, post: 1 });
  assert.deepEqual(filterComments(items, "all").map((item) => item.id), [1, 2, 3]);
  assert.deepEqual(filterComments(items, "clip").map((item) => item.id), [1, 3]);
  assert.deepEqual(filterComments(items, "post").map((item) => item.id), [2]);
  assert.deepEqual(commentCounts([]), { all: 0, clip: 0, post: 0 });
});

test("the target line and the plural words", () => {
  assert.deepEqual(commentTarget({ title: "  Novaria  ", kind: "video" }), { quoted: true, text: "Novaria" });
  assert.deepEqual(commentTarget({ title: "", kind: "photo" }), { quoted: false, text: "a photo post" });
  assert.deepEqual(commentTarget({ title: " ", kind: "video" }), { quoted: false, text: "a clip" });
  assert.equal(pluralCount(1, "like", "likes"), "1 like");
  assert.equal(pluralCount(0, "reply", "replies"), "0 replies");
  assert.equal(pluralCount(7, "like", "likes"), "7 likes");
});

test("the profile page hands the Comments tab to the new component and signs photo covers on the server", () => {
  const page = strip(read("app/(main)/profile/[id]/page.tsx"));
  assert.match(page, /<ProfileComments/);
  assert.match(page, /signPostCover\(clipUserId, comment\.clipId, cover\)/);
  assert.match(page, /parseProfileComments\(rows\)/);
  // The privacy and empty states are untouched.
  assert.match(page, /isHidden \? <EmptyState icon=\{Lock\}/);
  assert.match(page, /activity\?\.ok && rows\.length === 0/);
});

test("the Comments tab keeps its controls accessible and its rows free of nested buttons", () => {
  const source = strip(read("components/profile/profile-comments.tsx"));
  assert.match(source, /role="switch"/);
  assert.match(source, /aria-pressed=\{active\}/);
  assert.match(source, /role="group" aria-label="Filter comments"/);
  assert.match(source, /useState\(true\)/, "Group by time starts on");
  assert.match(source, /Group by time/);
  assert.match(source, /Jump to thread →/);
  assert.match(source, /Open full thread →/);
  assert.match(source, /Thread context/);
  assert.match(source, /showModal\(\)/);
  assert.match(source, /onCancel=/, "Escape closes the thread preview");
  // The row's own button has no children; the links sit beside it, not inside it.
  assert.match(source, /<button\s+type="button"\s+onClick=\{onOpen\}[\s\S]*?\/>\s*<div className="pointer-events-none/);
  // "Open full thread" closes the preview at once, and a change of path closes it too (a post or clip opens as an overlay
  // on top of this page, which stays mounted).
  assert.match(source, /<Link href=\{item\.href\} onClick=\{onClose\}/);
  assert.match(source, /const pathname = usePathname\(\);[\s\S]*?if \(seenPath !== pathname\) \{\s*setSeenPath\(pathname\);\s*setOpenId\(null\);/);
  // Only the app's own colour tokens (an unknown class would leave a surface transparent).
  assert.doesNotMatch(source, /bg-background-secondary|dark:|bg-\[#|text-\[#/);
  // The "Jump to thread" link only hides on devices that can hover, so a touch screen always has it.
  assert.match(source, /\[@media\(hover:hover\)\]:opacity-0/);
});

test("clip and post thumbnails are the shared 16:9 ClipThumb, in the rows and in the thread preview", () => {
  const source = strip(read("components/profile/profile-comments.tsx"));
  assert.match(source, /import \{ ClipThumb \} from "@\/components\/feed\/clip-thumb"/);
  assert.match(source, /<ClipThumb src=\{item\.thumbnailUrl\} clipId=\{item\.clipId\} photo=\{item\.kind === "photo"\} \/>/);
  // One thumbnail component for both places, the preview card's a little larger than the row's.
  assert.equal([...source.matchAll(/<Thumb item=\{item\} size="(sm|md)" \/>/g)].map((match) => match[1]).sort().join(), "md,sm");
  assert.doesNotMatch(source, /LoadingImage|h-11 w-11|h-12 w-12/, "no separate square thumbnail any more");
  // A clip without a public poster looks up its own (poster or first frame), as in the feed and More clips.
  const thumb = strip(read("components/feed/clip-thumb.tsx"));
  assert.match(thumb, /\/api\/clips\/\$\{clipId\}\/playback/);
  // A poster that will not load falls back instead of leaving a broken picture.
  assert.match(thumb, /const needsFetch = !photo && \(!src \|\| posterBroken\) && Boolean\(clipId\)/);
  assert.match(thumb, /onError=\{\(\) => setBrokenSrc\(image\)\}/);
});
