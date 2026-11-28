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

test("full screen belongs to the clip viewer: cards in the feed and on profiles have no button and no F shortcut", () => {
  const player = strip(read("components/video/video-player.tsx"));
  assert.match(player, /const fullscreenAllowed = allowFullscreen \?\? viewer/, "off unless the viewer (or an embed) asks for it");
  assert.match(player, /useSyncExternalStore\(subscribeNothing, fullscreenSupported, \(\) => false\) && fullscreenAllowed/, "the button needs it");
  assert.match(player, /shortcut === "fullscreen" && !fullscreenAllowed\) return/, "F is left alone in a list");
  assert.match(player, /fullscreenAllowed \? "Space K M F /, "the advertised shortcuts match");
  const card = strip(read("components/feed/clip-card.tsx"));
  assert.doesNotMatch(card, /allowFullscreen/, "feed cards (also used on profiles) never opt in");
  assert.doesNotMatch(card, /fullscreenElement/);
  assert.match(strip(read("components/clip/clip-viewer.tsx")), /variant="viewer"/);
  assert.doesNotMatch(strip(read("components/clip/clip-viewer.tsx")), /allowFullscreen=\{false\}/);
  assert.match(strip(read("app/embed/[id]/page.tsx")), /allowFullscreen/, "the stand-alone embed keeps its full screen button");
});

test("the loading viewer draws the same share icon as the real share button", () => {
  assert.match(strip(read("components/ui/share-button.tsx")), /<Share aria-hidden/);
  const skeleton = strip(read("components/clip/clip-viewer-skeleton.tsx"));
  assert.match(skeleton, /import \{[^}]*\bShare\b[^}]*\} from "lucide-react"/);
  assert.doesNotMatch(skeleton, /Share2/);
});
