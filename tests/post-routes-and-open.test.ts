import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import test from "node:test";
import { isRetryableCommentFailure } from "../lib/media";
import { canonicalRedirect, clipPath } from "../lib/routes";
import { getViewerSeed, seedViewer, signedUrlUsable, viewerIdFromPath, withLoadedCover } from "../lib/viewer-seed";

const id = "39af269b-720e-46e0-bf81-19dc45958bfc";
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("clipPath: videos keep /clip, photo posts use /post, suffixes are appended", () => {
  assert.equal(clipPath({ id, kind: "video" }), `/clip/${id}`);
  assert.equal(clipPath({ id }), `/clip/${id}`);
  assert.equal(clipPath({ id, kind: null }), `/clip/${id}`);
  assert.equal(clipPath({ id, kind: "photo" }), `/post/${id}`);
  assert.equal(clipPath({ id, kind: "photo" }, "#comments"), `/post/${id}#comments`);
  assert.equal(clipPath({ id, kind: "video" }, "?t=3"), `/clip/${id}?t=3`);
});

test("canonicalRedirect: only the wrong address redirects, so old photo links at /clip keep working", () => {
  assert.equal(canonicalRedirect("video", { id, kind: "video" }), null);
  assert.equal(canonicalRedirect("photo", { id, kind: "photo" }), null);
  assert.equal(canonicalRedirect("video", { id, kind: "photo" }), `/post/${id}`);
  assert.equal(canonicalRedirect("photo", { id, kind: "video" }), `/clip/${id}`);
});

test("post routes exist and use the shared viewer with the address they were opened at", () => {
  for (const file of ["app/(main)/post/[id]/page.tsx", "app/(main)/@modal/(.)post/[id]/page.tsx", "app/(main)/post/[id]/loading.tsx"]) {
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file);
  }
  assert.match(read("app/(main)/post/[id]/page.tsx"), /opened="photo"/);
  assert.match(read("app/(main)/@modal/(.)post/[id]/page.tsx"), /opened="photo"/);
  assert.match(read("app/(main)/clip/[id]/page.tsx"), /opened="video"/);
  assert.match(read("app/(main)/@modal/(.)clip/[id]/page.tsx"), /opened="video"/);
  const content = read("components/clip/clip-viewer-content.tsx");
  assert.match(content, /canonicalRedirect\(opened, clip\)/);
  assert.match(content, /permanentRedirect\(elsewhere\)/);
});

test("internal links go through clipPath instead of a hard-coded /clip/", () => {
  for (const file of [
    "components/feed/clip-card.tsx",
    "components/feed/clip-tile.tsx",
    "components/notifications/notification-list.tsx",
    "app/(main)/profile/[id]/page.tsx",
    "app/sitemap.ts",
    "components/clip/clip-viewer.tsx",
  ]) {
    assert.doesNotMatch(read(file), /[`"']\/clip\/\$\{/, `${file} still builds a /clip/ link`);
  }
});

test("comment retry predicate: server errors, rate limits and conflicts keep the photo; rejections drop it", () => {
  for (const status of [500, 502, 503, 429, 409]) assert.equal(isRetryableCommentFailure(status), true, String(status));
  for (const status of [400, 401, 403, 404, 413, 422]) assert.equal(isRetryableCommentFailure(status), false, String(status));
});

test("viewerIdFromPath reads both address styles and nothing else", () => {
  assert.equal(viewerIdFromPath(`/clip/${id}`), id);
  assert.equal(viewerIdFromPath(`/post/${id}?t=2`), id);
  assert.equal(viewerIdFromPath(`/post/${id}#comments`), id);
  assert.equal(viewerIdFromPath(`/profile/${id}`), null);
  assert.equal(viewerIdFromPath("/clip/not-an-id"), null);
});

const stamp = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, "");
const signed = (signedAt: Date, seconds: number) => `https://r2.example/key.jpg?X-Amz-Date=${stamp(signedAt)}&X-Amz-Expires=${seconds}&X-Amz-Signature=abc`;

test("signedUrlUsable: fresh URLs are reused, nearly expired or malformed ones are not", () => {
  assert.equal(signedUrlUsable(signed(new Date(), 3600)), true);
  assert.equal(signedUrlUsable(signed(new Date(Date.now() - 3500_000), 3600)), false);
  assert.equal(signedUrlUsable(signed(new Date(Date.now() - 7200_000), 3600)), false);
  assert.equal(signedUrlUsable("https://cdn.example/a.jpg"), true);
  assert.equal(signedUrlUsable("https://r2.example/a.jpg?X-Amz-Date=bad&X-Amz-Expires=60"), false);
});

test("withLoadedCover keeps the feed's already-loaded URL only for the same, still valid first image", () => {
  const fresh = signed(new Date(), 3600);
  const images = [
    { id: "i1", url: "https://r2.example/new1.jpg", width: 10, height: 10 },
    { id: "i2", url: "https://r2.example/new2.jpg", width: 10, height: 10 },
  ];
  seedViewer({ id, kind: "photo", title: "t", cover: { id: "i1", url: fresh, width: 10, height: 10 }, mediaCount: 2 });
  const seed = getViewerSeed(id);
  const out = withLoadedCover(images, seed);
  assert.equal(out[0].url, fresh);
  assert.equal(out[1].url, images[1].url);
  assert.equal(withLoadedCover(images, null), images);
  assert.equal(withLoadedCover([{ ...images[0], id: "other" }, images[1]], seed)[0].url, images[0].url);
  seedViewer({ id, kind: "photo", title: "t", cover: { id: "i1", url: signed(new Date(Date.now() - 7200_000), 3600), width: 10, height: 10 } });
  assert.equal(withLoadedCover(images, getViewerSeed(id))[0].url, images[0].url);
});

test("seeded skeleton: no spinner, can be closed, and the seed is read for both address styles", () => {
  const skeleton = read("components/clip/clip-viewer-skeleton.tsx");
  assert.doesNotMatch(skeleton, /Loader2|animate-spin|spinnerDelayMs/, "opening a post never shows a spinner");
  assert.match(skeleton, /viewerIdFromPath/);
  assert.match(skeleton, /router\.back\(\)/, "a slow load can be closed");
  assert.match(skeleton, /"Escape"/);
});
