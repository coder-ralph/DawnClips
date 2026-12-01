import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { POST_DESCRIPTION_MAX, POST_TITLE_MAX, clipTextLength, splitClipText } from "../lib/clip-text";
import { clipEditSchema, uploadInitiateSchema } from "../lib/validations/clip";
import { postInitiateSchema } from "../lib/validations/post";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the limits are 90 for the title and 500 for the description, counting spaces, punctuation, line breaks and emoji as single characters", () => {
  assert.equal(POST_TITLE_MAX, 90);
  assert.equal(POST_DESCRIPTION_MAX, 500);
  assert.equal(clipTextLength("a b,c"), 5);
  assert.equal(clipTextLength("a\nb"), 3);
  assert.equal(clipTextLength("a\r\nb"), 3, "a Windows line break is one character, as a browser reports it");
  assert.equal(clipTextLength("😀😀"), 2);
  const split = splitClipText("first line\n\nsecond paragraph\nthird");
  assert.equal(split.title, "first line");
});

const photoBase = { heroTags: [], visibility: "public", files: [{ mimeType: "image/jpeg", size: 1000, width: 100, height: 100 }] };
const photo = (fields: Record<string, unknown>) => postInitiateSchema.safeParse({ ...photoBase, ...fields });

test("server: a photo post's title is up to 90 and its description up to 500, each on its own; spaces and line breaks count", () => {
  assert.equal(photo({ title: "x".repeat(90) }).success, true);
  assert.equal(photo({ title: "x".repeat(91) }).success, false);
  assert.equal(photo({ description: "x".repeat(500) }).success, true);
  assert.equal(photo({ description: "x".repeat(501) }).success, false);
  assert.equal(photo({ title: "x".repeat(90), description: "y".repeat(500) }).success, true, "the two limits are not shared");
  assert.equal(photo({ description: "x\n".repeat(250) + "y" }).success, false);
  assert.equal(photo({ description: `${"x ".repeat(250)}y` }).success, false);
  assert.equal(photo({ description: "😀".repeat(500) }).success, true, "counted in characters, not bytes");
  assert.equal(photo({ description: `   ${"x".repeat(500)}   ` }).success, true, "outer spaces are trimmed away, as on save");
  assert.equal(photo({ title: "", description: "" }).success, true, "both are optional on a photo post");
  assert.equal(photo({}).success, true);
  assert.match(JSON.stringify(photo({ title: "x".repeat(91) }).error?.issues), /title under 90 characters/);
  assert.match(JSON.stringify(photo({ description: "x".repeat(501) }).error?.issues), /description under 500 characters/);
});

const videoBase = { heroTags: [], visibility: "public", fileSize: 1000, mimeType: "video/mp4", fileName: "a.mp4" };
const video = (fields: Record<string, unknown>) => uploadInitiateSchema.safeParse({ ...videoBase, ...fields });

test("server: a video needs a title of up to 90, and its description may be up to 500 (the limits are separate)", () => {
  assert.equal(video({ title: "t".repeat(90), description: "d".repeat(500) }).success, true);
  assert.equal(video({ title: "t".repeat(91), description: "" }).success, false);
  assert.equal(video({ title: "t", description: "d".repeat(501) }).success, false);
  assert.equal(video({ title: "", description: "d" }).success, false, "a clip needs a title");
  assert.equal(video({ title: "   ", description: "" }).success, false);
  assert.equal(video({ title: "t" }).success, true, "the description is optional");
});

test("server: an edit allows an empty title (photo post), the database requires it for videos and holds the exact limits", () => {
  assert.equal(clipEditSchema.safeParse({ title: "", description: "", heroTags: [] }).success, true);
  assert.equal(clipEditSchema.safeParse({ title: "a", description: "b".repeat(500), heroTags: [] }).success, true);
  // Text saved under the earlier limits (title up to 120) can still be sent back unchanged; the database decides.
  assert.equal(clipEditSchema.safeParse({ title: "t".repeat(120), description: "", heroTags: [] }).success, true);
  assert.equal(clipEditSchema.safeParse({ title: "t".repeat(121), description: "", heroTags: [] }).success, false);
  assert.equal(clipEditSchema.safeParse({ title: "a", description: "b".repeat(2001), heroTags: [] }).success, false);
});

test("existing long text is still shown in full (nothing truncates on read)", () => {
  const card = read("components/feed/clip-card.tsx");
  assert.doesNotMatch(card, /line-clamp/);
  assert.match(card, /whitespace-pre-wrap break-words/);
  assert.doesNotMatch(card, /see more|see less/i);
  const split = splitClipText("x".repeat(80) + "\n" + "y".repeat(900));
  assert.equal(split.description.length, 900, "splitting never cuts a long description");
});

test("composers and the edit dialog use the shared title and description fields and block over-limit text; the server checks again", () => {
  for (const file of ["components/upload/upload-modal.tsx", "components/upload/photo-composer.tsx", "components/clip/edit-clip-dialog.tsx"]) {
    const source = read(file);
    assert.match(source, /<PostTextFields/, file);
    assert.match(source, /POST_TITLE_MAX/, file);
    assert.match(source, /POST_DESCRIPTION_MAX/, file);
    assert.doesNotMatch(source, /CLIP_TEXT_MAX|clipFieldsLength/, `${file} no longer shares one 500 limit`);
    assert.doesNotMatch(source, /maxLength=\{POST_(TITLE|DESCRIPTION)_MAX\}/, `${file} must not silently cut pasted text`);
  }
  const fields = read("components/upload/post-text-fields.tsx");
  assert.equal((fields.match(/<CharCounter /g) ?? []).length, 2, "one counter for the title, one for the description");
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
    "components/profile/profile-comments.tsx",
  ]) {
    assert.match(read(file), /<RelativeTime /, file);
  }
});
