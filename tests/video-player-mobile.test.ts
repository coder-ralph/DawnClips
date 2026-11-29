import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { imageFromParam, shouldLoadImage, widenRange } from "../lib/carousel";
import { isEditableTarget, playerShortcut } from "../lib/player-keys";
import { FULLSCREEN_RESUME_MS, requestFullscreenResume, takeFullscreenResume } from "../lib/player-prefs";
import { emptyPlaylist, enter, MAX_TRAIL, moveTo, neighbours, upcomingClips, type PlaylistEntry, type PlaylistState, type UpNext } from "../lib/viewer-playlist";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const clip = (id: string): PlaylistEntry => ({ id, title: `Clip ${id}` });
const list = (...ids: string[]): UpNext["items"] => ids.map(clip);

test("K, M and F are the player shortcuts, in either case", () => {
  assert.equal(playerShortcut({ key: "k" }), "toggle");
  assert.equal(playerShortcut({ key: "K" }), "toggle", "Caps Lock");
  assert.equal(playerShortcut({ key: "m" }), "mute");
  assert.equal(playerShortcut({ key: "M" }), "mute");
  assert.equal(playerShortcut({ key: "f" }), "fullscreen");
  assert.equal(playerShortcut({ key: "F" }), "fullscreen");
  for (const key of ["j", "l", " ", "Enter", "ArrowLeft", "Escape", "1", "Meta"]) assert.equal(playerShortcut({ key }), null, key);
});

test("a shortcut never fires with a modifier, for a held key, while composing text, or once it was handled", () => {
  assert.equal(playerShortcut({ key: "f", ctrlKey: true }), null, "Ctrl+F is the browser's find");
  assert.equal(playerShortcut({ key: "f", metaKey: true }), null);
  assert.equal(playerShortcut({ key: "m", altKey: true }), null);
  assert.equal(playerShortcut({ key: "k", shiftKey: true }), null);
  assert.equal(playerShortcut({ key: "k", repeat: true }), null, "holding the key must not flicker play/pause");
  assert.equal(playerShortcut({ key: "k", isComposing: true }), null);
  assert.equal(playerShortcut({ key: "k", defaultPrevented: true }), null);
});

test("typing fields are recognised, so a letter typed in a comment never controls the video", () => {
  const fake = (matches: boolean) => ({ closest: () => (matches ? {} : null) }) as unknown as EventTarget;
  assert.equal(isEditableTarget(fake(true)), true);
  assert.equal(isEditableTarget(fake(false)), false);
  assert.equal(isEditableTarget(null), false);
  assert.equal(isEditableTarget({} as EventTarget), false);
  const source = strip(read("lib/player-keys.ts"));
  for (const selector of ["input", "textarea", "select", "contenteditable", "role='textbox'"]) assert.ok(source.includes(selector), selector);
});

test("full screen resumes after Next/Previous only within a few seconds, and only once", () => {
  assert.equal(takeFullscreenResume(1000), false, "nothing was requested");
  requestFullscreenResume(10_000);
  assert.equal(takeFullscreenResume(10_000 + FULLSCREEN_RESUME_MS - 1), true);
  assert.equal(takeFullscreenResume(10_000 + 10), false, "taken once");
  requestFullscreenResume(20_000);
  assert.equal(takeFullscreenResume(20_000 + FULLSCREEN_RESUME_MS + 1), false, "the click is too old for the browser to allow it");
});

test("Previous goes back through the clips watched, and Next prefers going forward again", () => {
  const upNext: UpNext = { forId: "a", items: list("b", "c", "d") };
  let state: PlaylistState = enter(emptyPlaylist, clip("a"));
  assert.deepEqual(neighbours(state, upNext, "a"), { previous: null, next: clip("b"), nextIsForward: false });

  // Next from a: the first of "More clips".
  state = enter(moveTo(state, clip("b")), clip("b"));
  assert.deepEqual(state.trail.map((entry) => entry.id), ["a", "b"]);
  const upNextB: UpNext = { forId: "b", items: list("a", "c", "e") };
  // b's list starts with a, which was already watched: Next skips it.
  assert.equal(neighbours(state, upNextB, "b").next?.id, "c");
  assert.equal(neighbours(state, upNextB, "b").previous?.id, "a");

  // Previous: back to a, without growing the trail.
  state = enter(moveTo(state, clip("a")), clip("a"));
  assert.deepEqual(state.trail.map((entry) => entry.id), ["a", "b"]);
  assert.equal(state.position, 0);
  assert.deepEqual(neighbours(state, upNext, "a"), { previous: null, next: clip("b"), nextIsForward: true }, "forward in the trail, not a new pick");

  // From a, choosing something else from "More clips" drops the old forward path.
  state = enter({ ...state, expected: "c" }, clip("c"));
  assert.deepEqual(state.trail.map((entry) => entry.id), ["a", "c"]);
});

test("a clip opened from anywhere but the viewer starts a new session", () => {
  let state = enter(emptyPlaylist, clip("a"));
  state = enter({ ...state, expected: "b" }, clip("b"));
  assert.equal(state.trail.length, 2);
  // Opened from a feed card or a link: nothing was expected.
  state = enter(state, clip("z"));
  assert.deepEqual(state.trail.map((entry) => entry.id), ["z"]);
  assert.equal(state.position, 0);
  // A different clip than the one expected also starts over.
  state = enter({ ...state, expected: "b" }, clip("q"));
  assert.deepEqual(state.trail.map((entry) => entry.id), ["q"]);
});

test("entering the clip already on screen changes nothing (a development double-run)", () => {
  const state = enter(emptyPlaylist, clip("a"));
  assert.equal(enter(state, clip("a")), state);
});

test("neighbours are only offered for the clip the session is on, and the list is only used for that clip", () => {
  const state = enter(emptyPlaylist, clip("a"));
  const upNext: UpNext = { forId: "a", items: list("b") };
  assert.equal(neighbours(state, upNext, "x").previous, null);
  assert.equal(neighbours(state, upNext, "x").next, null, "a list for another clip is ignored");
  assert.equal(neighbours(emptyPlaylist, upNext, "a").next?.id, "b", "before the session starts the list still works");
  assert.equal(neighbours(state, null, "a").next, null);
  assert.equal(neighbours(state, { forId: "a", items: list("a") }, "a").next, null, "never the clip itself");
});

test("the trail is capped, keeping the most recent clips", () => {
  let state = enter(emptyPlaylist, clip("c0"));
  for (let i = 1; i < MAX_TRAIL + 10; i += 1) state = enter({ ...state, expected: `c${i}` }, clip(`c${i}`));
  assert.equal(state.trail.length, MAX_TRAIL);
  assert.equal(state.trail[state.position].id, `c${MAX_TRAIL + 9}`);
  assert.equal(state.trail[0].id, "c10");
});

test("a photo carousel loads the photo on screen and its neighbours, and keeps what it loaded", () => {
  const range = { low: 0, high: 0 };
  const loads = (r: { low: number; high: number }) => [0, 1, 2, 3, 4].filter((position) => shouldLoadImage(position, r, 1));
  assert.deepEqual(loads(range), [0, 1], "only the first and the next");
  const second = widenRange(range, 1);
  assert.deepEqual(loads(second), [0, 1, 2]);
  const fourth = widenRange(widenRange(second, 2), 3);
  assert.deepEqual(loads(fourth), [0, 1, 2, 3, 4]);
  assert.deepEqual(loads(widenRange(fourth, 1)), [0, 1, 2, 3, 4], "going back does not unload");
  assert.equal(widenRange(range, 0), range, "same object when nothing changed");
  assert.equal(shouldLoadImage(9, range, Number.POSITIVE_INFINITY), true, "the post viewer loads everything");
});

test("the post address can ask for a photo", () => {
  assert.equal(imageFromParam("2", 5), 2);
  assert.equal(imageFromParam("9", 5), 4, "past the last photo");
  assert.equal(imageFromParam("0", 5), 0);
  for (const bad of [null, undefined, "", "-1", "1.5", "abc", "1e2", "99999"]) assert.equal(imageFromParam(bad, 5), 0, String(bad));
});

test("the player has a full screen button, K/M/F, and previous/next arrows, without changing its existing controls", () => {
  const player = strip(read("components/video/video-player.tsx"));
  assert.match(player, /aria-label=\{fullscreen \? "Exit full screen" : "Full screen"\}/);
  assert.match(player, /"Space K M F ArrowLeft ArrowRight ArrowUp ArrowDown"/);
  assert.match(player, /playerShortcut\(event\)/);
  assert.match(player, /requestFullscreen/);
  assert.match(player, /webkitEnterFullscreen/, "iPhone Safari only offers full screen through the native player");
  // Previous / next: an up and a down arrow (TikTok style), named, disabled when there is nowhere to go.
  assert.match(player, /label: "Previous video"/);
  assert.match(player, /label: "Next video"/);
  assert.match(player, /Icon: ChevronUp/);
  assert.match(player, /Icon: ChevronDown/);
  assert.doesNotMatch(player, /ChevronLeft|ChevronRight/, "the left and right arrows are gone");
  assert.match(player, /disabled=\{!go\}/);
  // The arrows cannot be tapped while hidden.
  assert.match(player, /pointer-events-none opacity-0/);
  // The shortcut handler lives in one place: the focused container no longer handles K and M a second time.
  assert.doesNotMatch(player, /case "k":|case "m":/);
  // Existing behaviour is still there.
  for (const kept of ["pauseAllPlayers", "getSessionSound", "mayPlayWithSound", "onTimeUpdate", "playbackRates", "sendBeacon", "navigator.mediaSession|\"mediaSession\" in navigator"]) {
    assert.match(player, new RegExp(kept), kept);
  }
});

test("the player text is white, in the app font, medium weight and shadowed so it reads over a bright picture", () => {
  const player = strip(read("components/video/video-player.tsx"));
  assert.match(player, /const controlText = "font-sans text-white \[text-shadow:/);
  assert.match(player, /controlText, "w-\[5\.25rem\] shrink-0 text-\[13px\] font-medium tabular-nums/);
  assert.doesNotMatch(player, /text-xs tabular-nums/);
});

test("on a phone the feed video and photo run to the screen edges with square corners; from sm up they are rounded cards", () => {
  const card = strip(read("components/feed/clip-card.tsx"));
  assert.match(card, /-mx-4 mt-3 sm:col-span-1 sm:col-start-2 sm:mx-0/);
  assert.match(card, /<VideoPlayer[\s\S]*?bleed/);
  const player = strip(read("components/video/video-player.tsx"));
  assert.match(player, /bleed \? "rounded-none sm:rounded-xl" : "rounded-xl"/);
  const photos = strip(read("components/feed/feed-photos.tsx"));
  assert.match(photos, /sm:rounded-xl/);
  assert.doesNotMatch(photos.replace(/sm:rounded-xl/g, ""), /rounded-xl/, "no unconditional rounding on a phone");
  const carousel = strip(read("components/post/photo-carousel.tsx"));
  assert.match(carousel, /bleed \? "w-full rounded-none sm:rounded-xl" : "w-full rounded-xl"/);
});

test("the feed lets people flip through a post's photos without opening it", () => {
  const photos = strip(read("components/feed/feed-photos.tsx"));
  assert.match(photos, /<PhotoCarousel/);
  assert.match(photos, /loadAhead=\{1\}/);
  assert.match(photos, /\?i=\$\{position\}/, "a tap opens the post on the photo that was showing");
  assert.match(photos, /rootMargin: "500px 0px"/);
  const media = strip(read("lib/post-media-client.ts"));
  assert.match(media, /\/api\/clips\/\$\{postId\}\/media/, "the same authorised route the post viewer uses");
  const viewer = strip(read("components/clip/clip-viewer.tsx"));
  assert.match(viewer, /imageFromParam\(searchParams\.get\("i"\)/);
  assert.match(viewer, /startIndex=\{startImage\}/);
  const carousel = strip(read("components/post/photo-carousel.tsx"));
  assert.match(carousel, /aria-label="Previous photo"/);
  assert.match(carousel, /aria-label="Next photo"/);
  assert.match(carousel, /\[@media\(pointer:coarse\)\]:pointer-events-none/, "no arrow buttons over a swipe on a touch screen");
  assert.match(carousel, /snap-x snap-mandatory overflow-x-auto/, "swiping is native scroll snapping");
});

test("the media route stays the only place that signs the other images, with its authorisation unchanged", () => {
  const route = strip(read("app/api/clips/[id]/media/route.ts"));
  assert.match(route, /authorize_clip_playback/);
  assert.match(route, /signPostImages\(row\.user_id, row\.id/);
  // A list still signs only the cover; every image is signed for the one post being opened.
  const loader = strip(read("lib/clips.ts"));
  assert.equal(loader.match(/signPostImages\(/g)?.length, 1);
  assert.match(loader, /signPostCover\(/);
});

test("the viewer is YouTube-style on a phone: a 16:9 video pinned on top, edge to edge, details underneath", () => {
  const viewer = strip(read("components/clip/clip-viewer.tsx"));
  assert.match(viewer, /photo \? "h-\[40dvh\]" : "aspect-video max-h-\[45dvh\]"/);
  assert.match(viewer, /data-media-viewer/);
  assert.match(viewer, /navigation=\{navigation\}/);
  assert.match(viewer, /hasNavigation = !photo && clip\.visibility === "public"/);
  const skeleton = strip(read("components/clip/clip-viewer-skeleton.tsx"));
  assert.match(skeleton, /photo \? "h-\[40dvh\]" : "aspect-video max-h-\[45dvh\]"/);
  const content = strip(read("components/clip/clip-viewer-content.tsx"));
  assert.match(content, /<UpNext/);
  assert.match(content, /<ClipRow replace stacked/);
});

test("Next and Previous replace the clip in place, so Close still returns to the page behind", () => {
  const viewer = strip(read("components/clip/clip-viewer.tsx"));
  assert.match(viewer, /router\.replace\(clipPath\(\{ id: target\.id, kind: "video" \}\)\)/);
  assert.match(viewer, /controller\.current\?\.stop\(\)/);
  assert.match(viewer, /expectViewer\(opened\)/, "a More clips row keeps the session going too");
});

test("the card behind the viewer stays quiet: shortcuts check for an open viewer", () => {
  const player = strip(read("components/video/video-player.tsx"));
  assert.match(player, /document\.querySelectorAll\("\[data-media-viewer\]"\)/);
  assert.match(player, /document\.querySelector\('\[role="menu"\], dialog\[open\]'\)/);
});

test("a viewer the router keeps mounted but hidden never reacts to keys, and never stays on the full screen stack", () => {
  const player = strip(read("components/video/video-player.tsx"));
  assert.match(player, /node\.getClientRects\(\)\.length === 0\) return/, "hidden players ignore K, M and F");
  assert.match(player, /viewerNode\.getClientRects\(\)\.length > 0/, "only a visible viewer silences the cards behind it");
  assert.match(player, /document\.fullscreenElement !== node\) await document\.exitFullscreen\(\)/, "the previous clip's player leaves full screen before this one enters");
});

test("moving to a clip that is not in the trail never mistakes it for the previous one", () => {
  const first = enter(emptyPlaylist, clip("a"));
  assert.equal(moveTo(first, clip("zzz")).position, 0, "not found is not 'one step back'");
  assert.equal(moveTo(first, clip("zzz")).expected, "zzz");
});

test("upcomingClips lists what Next would take, in order: clips ahead in the session, then the unwatched \"More clips\"", () => {
  const upNext: UpNext = { forId: "b", items: list("a", "c", "d", "e") };
  let state: PlaylistState = enter(emptyPlaylist, clip("a"));
  state = enter(moveTo(state, clip("b")), clip("b"));
  state = enter(moveTo(state, clip("c")), clip("c"));
  state = enter(moveTo(state, clip("b")), clip("b")); // went back: c is still ahead
  assert.deepEqual(upcomingClips(state, upNext, "b").map((entry) => entry.id), ["c", "d", "e"], "forward first, watched a skipped");
  assert.deepEqual(upcomingClips(state, upNext, "b", 2).map((entry) => entry.id), ["c", "d"], "a limit");
  assert.deepEqual(upcomingClips(state, null, "b").map((entry) => entry.id), ["c"], "no list yet: only what is ahead");
  assert.deepEqual(upcomingClips(state, { forId: "zzz", items: list("d") }, "b").map((entry) => entry.id), ["c"], "another clip's list is never used");
  assert.deepEqual(upcomingClips(emptyPlaylist, { forId: "a", items: list("b", "a") }, "a").map((entry) => entry.id), ["b"], "never includes the clip itself");
  assert.deepEqual(upcomingClips(emptyPlaylist, null, "a"), []);
});
