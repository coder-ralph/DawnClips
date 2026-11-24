import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CLIP_TEXT_MAX, clipFieldsLength, clipTextLength, splitClipText } from "../lib/clip-text";
import { clipEditSchema, uploadInitiateSchema } from "../lib/validations/clip";
import { postInitiateSchema } from "../lib/validations/post";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the post text limit is 500 and counts spaces, punctuation, line breaks and emoji as single characters", () => {
  assert.equal(CLIP_TEXT_MAX, 500);
  assert.equal(clipTextLength("a b,c"), 5);
  assert.equal(clipTextLength("a\nb"), 3);
  assert.equal(clipTextLength("a\r\nb"), 3, "a Windows line break is one character, as a browser reports it");
  assert.equal(clipTextLength("😀😀"), 2);
  assert.equal(clipFieldsLength("title", ""), 5);
  assert.equal(clipFieldsLength("title", "more"), 10, "first line + line break + details");
  const split = splitClipText("first line\n\nsecond paragraph\nthird");
  // The stored form never counts more than what was typed (the blank line after the headline is dropped), so text the
  // browser accepts is always accepted by the server.
  assert.ok(clipFieldsLength(split.title, split.description) <= clipTextLength("first line\n\nsecond paragraph\nthird"));
});

const photoBase = { heroTags: [], visibility: "public", files: [{ mimeType: "image/jpeg", size: 1000, width: 100, height: 100 }] };

test("server: a photo caption of 500 is accepted and 501 is refused; spaces and line breaks count", () => {
  assert.equal(postInitiateSchema.safeParse({ ...photoBase, caption: "x".repeat(500) }).success, true);
  assert.equal(postInitiateSchema.safeParse({ ...photoBase, caption: "x".repeat(501) }).success, false);
  assert.equal(postInitiateSchema.safeParse({ ...photoBase, caption: "x\n".repeat(250) + "y" }).success, false);
  assert.equal(postInitiateSchema.safeParse({ ...photoBase, caption: `${"x ".repeat(250)}y` }).success, false);
  assert.equal(postInitiateSchema.safeParse({ ...photoBase, caption: "😀".repeat(500) }).success, true, "counted in characters, not bytes");
  assert.equal(postInitiateSchema.safeParse({ ...photoBase, caption: `   ${"x".repeat(500)}   ` }).success, true, "outer spaces are trimmed away, as on save");
  assert.equal(postInitiateSchema.safeParse({ ...photoBase, caption: "" }).success, true);
  const refused = postInitiateSchema.safeParse({ ...photoBase, caption: "x".repeat(501) });
  assert.match(JSON.stringify(refused.error?.issues), /under 500 characters/);
});

const videoBase = { heroTags: [], visibility: "public", fileSize: 1000, mimeType: "video/mp4", fileName: "a.mp4" };

test("server: a video's title and details together may not pass 500", () => {
  assert.equal(uploadInitiateSchema.safeParse({ ...videoBase, title: "t".repeat(120), description: "d".repeat(379) }).success, true);
  assert.equal(uploadInitiateSchema.safeParse({ ...videoBase, title: "t".repeat(120), description: "d".repeat(380) }).success, false);
  assert.equal(uploadInitiateSchema.safeParse({ ...videoBase, title: "t", description: "d".repeat(498) }).success, true);
  assert.equal(uploadInitiateSchema.safeParse({ ...videoBase, title: "t", description: "d".repeat(499) }).success, false);
});

test("server: an edit allows an empty first line (photo caption), the database requires it for videos, and the limit applies", () => {
  assert.equal(clipEditSchema.safeParse({ title: "", description: "", heroTags: [] }).success, true);
  assert.equal(clipEditSchema.safeParse({ title: "a", description: "b".repeat(498), heroTags: [] }).success, true);
  assert.equal(clipEditSchema.safeParse({ title: "a", description: "b".repeat(499), heroTags: [] }).success, false);
  assert.equal(clipEditSchema.safeParse({ title: "t".repeat(121), description: "", heroTags: [] }).success, false);
});

test("existing long text is still shown in full (nothing truncates on read)", () => {
  const card = read("components/feed/clip-card.tsx");
  assert.doesNotMatch(card, /line-clamp/);
  assert.match(card, /whitespace-pre-wrap break-words/);
  assert.doesNotMatch(card, /see more|see less/i);
  const split = splitClipText("x".repeat(80) + "\n" + "y".repeat(900));
  assert.equal(split.description.length, 900, "splitting never cuts a long description");
});

test("composers and the edit dialog show a counter and block over-limit text; the server checks again", () => {
  for (const file of ["components/upload/upload-modal.tsx", "components/upload/photo-composer.tsx", "components/clip/edit-clip-dialog.tsx"]) {
    const source = read(file);
    assert.match(source, /<CharCounter length=\{textLength\} max=\{CLIP_TEXT_MAX\} \/>/, file);
    assert.match(source, /overLimit/, file);
    assert.doesNotMatch(source, /maxLength=\{CLIP_TEXT_MAX\}/, `${file} must not silently cut pasted text`);
  }
  assert.match(read("app/api/clips/upload/initiate/route.ts") + read("lib/validations/clip.ts"), /uploadInitiateSchema/);
});

test("photo posts: the menu offers Edit post to the owner, the dialog has a photo mode, the database function serves both kinds", () => {
  const menu = read("components/feed/clip-menu.tsx");
  assert.match(menu, /isSignedIn && isOwn && photo/);
  assert.match(menu, /label: "Edit post"/);
  assert.match(menu, /photo=\{photo\}/);
  const dialog = read("components/clip/edit-clip-dialog.tsx");
  assert.match(dialog, /photo \? "Edit post" : "Edit clip"/);
  assert.match(dialog, /The photos and their order cannot be changed/);
  const route = read("app/api/clips/[id]/route.ts");
  assert.match(route, /edit_clip/);
});

test("reports: the API files them through report_content and the errors are explained", () => {
  const route = read("app/api/reports/route.ts");
  assert.match(route, /callSocial<[^>]*>\("report_content"/);
  assert.doesNotMatch(route, /from\("reports"\)\.insert|\.insert\(/);
  const social = read("lib/social.ts");
  assert.match(social, /includes\("self report"\)\) return \{ status: 409, error: "You cannot report your own/);
  assert.match(social, /includes\("report target"\)\) return \{ status: 404/);
  assert.match(social, /includes\("invalid report"\)\) return \{ status: 400/);
  const dialog = read("components/feed/report-clip.tsx");
  assert.match(dialog, /noun\?: string/);
  assert.match(read("components/feed/clip-menu.tsx"), /noun=\{photo \? "post" : "clip"\}/);
});

test("threads: replies sit in their own list so the connector stops at the last reply; Edited shows on comments and replies", () => {
  const css = read("app/globals.css");
  assert.match(css, /\.thread-reply::before/);
  assert.match(css, /border-bottom-left-radius: 12px/);
  assert.match(css, /\.thread-reply:not\(:last-child\)::after/);
  const comments = read("components/social/comment-section.tsx");
  assert.match(comments, /thread-reply/);
  assert.match(comments, /thread-replies/);
  assert.match(css, /\.thread-replies \{\s*--thread-x: 18px;/, "one small indent step is used at every depth");
  assert.match(comments, /comment\.edited_at \? " · Edited"/);
  assert.match(comments, /<RelativeTime value=\{comment\.created_at\} \/>/, "the timestamp tooltip is kept");
});

test("the timestamp tooltip component is used for posts, comments, tiles, notifications and profile comments", () => {
  for (const file of [
    "components/feed/clip-card.tsx",
    "components/clip/clip-viewer.tsx",
    "components/feed/clip-tile.tsx",
    "components/social/comment-section.tsx",
    "components/notifications/notification-list.tsx",
    "app/(main)/profile/[id]/page.tsx",
  ]) {
    assert.match(read(file), /<RelativeTime /, file);
  }
});
