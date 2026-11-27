import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getViewerSeed, seedViewer, withLoadedCover } from "../lib/viewer-seed";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const feedClip = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "video",
  title: "Today's highlight",
  description: "16–32 down",
  heroTags: ["Johnson", "Zetian"],
  likesCount: 2,
  commentsCount: 0,
  viewsCount: 36,
  createdAt: "2026-11-19T10:00:00Z",
  moments: [{ id: "m1", at: 15, label: "JS crash" }],
  displayName: "Ralph",
  username: "coderralph",
};

test("a seed made from a feed card carries the whole caption", () => {
  seedViewer(feedClip);
  const seed = getViewerSeed(feedClip.id);
  assert.equal(seed?.complete, true);
  assert.equal(seed?.description, "16–32 down");
  assert.deepEqual(seed?.heroTags, ["Johnson", "Zetian"]);
  assert.equal(seed?.moments?.[0]?.label, "JS crash");
  assert.equal(seed?.likesCount, 2);
  assert.equal(seed?.viewsCount, 36);
  assert.equal(seed?.createdAt, "2026-11-19T10:00:00Z");
});

test("a seed made from a More clips row is not complete, so the viewer keeps placeholders for what it does not know", () => {
  const id = "00000000-0000-4000-8000-000000000002";
  seedViewer({ id, title: "Related", username: "x", displayName: "X", viewsCount: 5, createdAt: "2026-11-20T00:00:00Z" });
  const seed = getViewerSeed(id);
  assert.equal(seed?.complete, false);
  assert.equal(seed?.viewsCount, 5);
  // An empty description from a list that never loaded one is not a caption: the seed stays incomplete without tags/counts.
  seedViewer({ id, title: "Related", description: "" });
  assert.equal(getViewerSeed(id)?.complete, false);
});

test("withLoadedCover only needs the cover of a seed", () => {
  const images = [{ id: "a", url: "/a.jpg", width: 1, height: 1 }];
  assert.equal(withLoadedCover(images, { cover: { id: "a", url: "/loaded.jpg", width: 1, height: 1 } })[0].url, "/loaded.jpg");
  assert.equal(withLoadedCover(images, null), images);
});

test("the loading viewer shows the caption at once and only the comments shimmer", () => {
  const skeleton = strip(read("components/clip/clip-viewer-skeleton.tsx"));
  for (const part of ["seed.title", "seed.description", "seed.heroTags", "moments", "likesCount", "commentsCount", "viewsCount", "RelativeTime", "HeroChips"]) {
    assert.ok(skeleton.includes(part), `skeleton shows ${part}`);
  }
  assert.match(skeleton, /aria-label="Loading comments"/, "the comments are the shimmering part");
  assert.match(skeleton, /seed\?\.complete/, "unknown parts of a partial seed stay placeholders");
});

test("a spinner shows only after a wait: players and pictures use the delayed flag", () => {
  const hook = strip(read("lib/use-delayed.ts"));
  assert.match(hook, /SPINNER_DELAY_MS = \d+/);
  const delay = Number(hook.match(/SPINNER_DELAY_MS = (\d+)/)?.[1]);
  assert.ok(delay >= 300 && delay <= 1000, "long enough not to flash on a fast connection, short enough to notice on a slow one");
  const player = strip(read("components/video/video-player.tsx"));
  assert.match(player, /useDelayedFlag\(waiting\)/);
  assert.match(player, /onWaiting=/);
  assert.match(player, /onPlaying=\{\(\) => setWaiting\(false\)\}/);
  assert.match(player, /\{stalled \? <Loader2/, "the play button shows the spinner only once the wait is long");
  assert.doesNotMatch(player, /\{loading \? <Loader2/, "no spinner the moment loading starts");
  const image = strip(read("components/ui/loading-image.tsx"));
  assert.match(image, /useDelayedFlag\(near && !loaded/);
  assert.match(strip(read("components/post/photo-carousel.tsx")), /<LoadingImage/);
  assert.match(strip(read("components/feed/feed-photos.tsx")), /<LoadingImage/);
});

test("full screen from a feed card keeps its place and never switches the feed to another card", () => {
  const player = strip(read("components/video/video-player.tsx"));
  assert.match(player, /fullscreen && "aspect-video"/, "a box of the same size keeps the card from collapsing");
  const card = strip(read("components/feed/clip-card.tsx"));
  assert.match(card, /document\.fullscreenElement && node\.contains\(document\.fullscreenElement\)\) return/);
});
