import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  MOBILE_VIEWPORT,
  RESUME_WINDOW_MS,
  clearMiniResume,
  closeMini,
  getMini,
  isMobileViewport,
  pauseMini,
  peekMiniResume,
  registerMiniHandle,
  setMiniResume,
  showMini,
} from "../lib/mini-player";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const clip = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Today's highlight",
  url: "https://example.test/video.mp4",
  expiresAt: null,
  poster: null,
  at: 12.5,
  playing: true,
  muted: false,
  volume: 0.8,
  rate: 1.25,
  queue: null,
};

test("showing the mini player keeps where the video was and whether it was playing", () => {
  closeMini();
  assert.equal(getMini(), null);
  showMini(clip);
  const shown = getMini();
  assert.equal(shown?.at, 12.5);
  assert.equal(shown?.playing, true);
  assert.equal(shown?.volume, 0.8);
  assert.equal(shown?.rate, 1.25);
  closeMini();
  assert.equal(getMini(), null);
});

test("a paused video is handed over paused", () => {
  showMini({ ...clip, playing: false });
  assert.equal(getMini()?.playing, false);
  closeMini();
});

test("each showing gets its own session, so the card starts over for a new clip", () => {
  showMini(clip);
  const first = getMini()?.session;
  showMini({ ...clip, id: "00000000-0000-4000-8000-000000000002" });
  assert.notEqual(getMini()?.session, first);
  closeMini();
});

test("pauseMini reaches the card that is on screen, and only while it is mounted", () => {
  let paused = 0;
  const release = registerMiniHandle({ pause: () => void (paused += 1) });
  pauseMini();
  assert.equal(paused, 1);
  release();
  pauseMini();
  assert.equal(paused, 1);
});

test("the resume note belongs to one clip and only lasts a moment", () => {
  const id = clip.id;
  setMiniResume({ id, at: 30, playing: false, muted: false, volume: 0.5, rate: 1.5 }, 1_000);
  assert.deepEqual(peekMiniResume(id, 1_500) && { at: peekMiniResume(id, 1_500)!.at, playing: peekMiniResume(id, 1_500)!.playing }, { at: 30, playing: false });
  assert.equal(peekMiniResume("00000000-0000-4000-8000-000000000009", 1_500), null, "another clip never picks it up");
  assert.equal(peekMiniResume(id, 1_000 + RESUME_WINDOW_MS + 1), null, "an old note is ignored");
  assert.ok(peekMiniResume(id, 1_500), "reading it does not use it up (React may render twice)");
  clearMiniResume();
  assert.equal(peekMiniResume(id, 1_500), null);
});

test("on a phone a video shows the bare down arrow instead of the X; desktop and photo posts keep the X", () => {
  const viewer = strip(read("components/clip/clip-viewer.tsx"));
  assert.match(viewer, /import \{ ChevronDown,[^}]*\bX\b[^}]*\} from "lucide-react"/);
  // The X is the same button as before, hidden only on a phone and only for a video.
  assert.match(viewer, /aria-label=\{photo \? "Close post" : "Close video"\} title=\{photo \? "Close post" : "Close video"\} className=\{cn\(roundButton, "absolute left-3 top-3 z-10", !photo && "max-md:hidden"\)\}/);
  // The arrow is for a video and only displays below the md breakpoint.
  assert.match(viewer, /\{photo \? null : \(\s*<button ref=\{minimizeRef\}[\s\S]*?aria-label="Minimize video"[\s\S]*?md:hidden/);
  assert.match(viewer, /onClick=\{\(\) => minimize\(true\)\}/);
  assert.match(viewer, /const minimizeButton =\s*"flex h-11 w-11[^"]*rounded-full text-white/);
  assert.doesNotMatch(viewer.match(/const minimizeButton =[\s\S]*?;/)?.[0] ?? "", /bg-black/, "no disc behind the arrow");
  assert.match(viewer, /<ChevronDown[^>]*className="h-7 w-7 /, "a small glyph, not the 20px icon in a 40px disc");
  const minimize = viewer.match(/const minimize = useCallback\([\s\S]*?\n  \);/)?.[0] ?? "";
  assert.match(minimize, /!isMobileViewport\(\)\) return/, "never minimizes on a wider window");
  assert.match(minimize, /controller\.current\?\.handOff\(\)/);
  assert.match(minimize, /showMini\(/);
  assert.doesNotMatch(minimize, /\.stop\(\)/, "stopping would rewind the video");
});

test("mobile means Tailwind's md breakpoint, and only a phone-sized window can show the mini player", () => {
  assert.equal(MOBILE_VIEWPORT, "(width < 48rem)");
  assert.equal(isMobileViewport(), false, "no window, no phone");
  const g = globalThis as unknown as { window?: unknown };
  const before = g.window;
  try {
    g.window = { matchMedia: (query: string) => ({ matches: query === MOBILE_VIEWPORT }) };
    assert.equal(isMobileViewport(), true);
    g.window = { matchMedia: () => ({ matches: false }) };
    assert.equal(isMobileViewport(), false);
  } finally {
    g.window = before;
  }
});

test("the back button minimizes (phones only), from the viewer that is on screen, and only when leaving the clip", () => {
  const viewer = strip(read("components/clip/clip-viewer.tsx"));
  const effect = viewer.match(/const leaveToward = [\s\S]*?\}, \[photo, clip\.id, minimize\]\);/)?.[0] ?? "";
  assert.ok(effect, "listens for the back button");
  // The Navigation API's navigate event comes first (the viewer is still on screen); popstate in the capture phase is the fallback.
  assert.match(effect, /navigation\?\.addEventListener\("navigate", onNavigate\)/);
  assert.match(effect, /navigation\?\.removeEventListener\("navigate", onNavigate\)/);
  assert.match(effect, /navigationType !== "traverse"/, "only a history step, not a link or a replace");
  assert.match(effect, /addEventListener\("popstate", onPopState, true\)/);
  assert.match(effect, /removeEventListener\("popstate", onPopState, true\)/);
  const leaveToward = effect.match(/const leaveToward = [\s\S]*?\n    \};/)?.[0] ?? "";
  assert.match(leaveToward, /viewerIdFromPath\(pathname\) === clip\.id\) return/, "a change that stays on this clip is ignored");
  assert.match(leaveToward, /getClientRects\(\)\.length === 0\) return/, "a hidden, retained viewer never reacts");
  assert.match(leaveToward, /minimize\(false\)/, "the browser is already going back");
  // Closing or minimizing sets the flag, so the back navigation they cause is not handled again (Escape must not open a mini player).
  assert.match(viewer, /const leaving = useRef\(false\)/);
  assert.match(viewer, /const close = useCallback\(\(\) => \{\s*leaving\.current = true;/);
  assert.match(viewer, /if \(leaving\.current \|\| !isMobileViewport\(\)\) return;/);
  assert.match(viewer, /if \(handOff\) \{\s*leaving\.current = true;/, "the second signal for the same Back does nothing");
});

test("a clip opened from the mini player carries on from its second, set in the mount effect (a retained viewer keeps stale state)", () => {
  const viewer = strip(read("components/clip/clip-viewer.tsx"));
  assert.match(viewer, /const resume = peekMiniResume\(clip\.id\);\s*if \(resume\) controller\.current\?\.resumeAt\(resume\.at, resume\.playing, \{ muted: resume\.muted, volume: resume\.volume, rate: resume\.rate \}\);\s*clearMiniResume\(\);/);
  assert.match(viewer, /leaving\.current = false;\s*pauseAllPlayers\(\);\s*closeMini\(\);/);
});

test("the hand-off reads the live state and pauses the viewer's copy without rewinding", () => {
  const player = strip(read("components/video/video-player.tsx"));
  const handOff = player.match(/handOff\(\) \{[\s\S]*?\n    \},/)?.[0] ?? "";
  assert.match(handOff, /at: video\.currentTime/);
  assert.match(handOff, /playing: !video\.paused && !video\.ended/);
  assert.match(handOff, /video\.pause\(\)/, "two copies must never play at once");
  assert.doesNotMatch(handOff, /currentTime = 0/);
  // Opening a clip replaces the mini player; only a card that plays with sound quiets it.
  assert.match(player, /if \(viewer\) closeMini\(\);\s*else if \(!event\.currentTarget\.muted\) pauseMini\(\);/);
});

test("the mini player is in the app shell, so it survives page changes, and has play/pause, close and open", () => {
  assert.match(strip(read("components/layout/app-shell.tsx")), /<MiniPlayer \/>/);
  const card = strip(read("components/video/mini-player.tsx"));
  assert.match(card, /playLabel\(playing\)/);
  assert.match(card, /aria-label="Close mini player"/);
  assert.match(card, /aria-label=\{`Open \$\{clip\.title \|\| "video"\}`\}/);
  assert.match(card, /if \(mini\.playing\) void startPlaying\(video\)/, "only a video that was playing starts playing");
  assert.match(card, /setMiniResume\(\{ id: clipRef\.current\.id, at, playing: wasPlaying, muted: video\?\.muted/, "opening it again keeps the second, the state, the sound and the speed");
  assert.match(card, /bottom-\[calc\(3\.5rem\+env\(safe-area-inset-bottom\)/, "above the bottom bar on a phone");
  assert.doesNotMatch(card, /players\.add|getSessionSound|setSessionSound|useMutedPreference/, "a muted autoplay card in the feed must not pause it");
});

test("the loading viewer has the same two buttons, so nothing changes shape when the clip arrives", () => {
  const skeleton = strip(read("components/clip/clip-viewer-skeleton.tsx"));
  assert.match(skeleton, /import \{[^}]*\bChevronDown\b[^}]*\} from "lucide-react"/);
  assert.match(skeleton, /cn\(roundButton, "absolute left-3 top-3 z-10", !photo && "max-md:hidden"\)/);
  assert.match(skeleton, /<ChevronDown[^>]*className="h-7 w-7 /);
  assert.match(skeleton, /md:hidden/);
});

test("the viewer takes the list of what comes next with it when it is minimized (only a clip that has Previous / Next)", () => {
  const viewer = strip(read("components/clip/clip-viewer.tsx"));
  assert.match(viewer, /queue: hasNavigation \? upcoming\(clip\.id\) : null/);
  assert.match(viewer, /const hasNavigation = !photo && clip\.visibility === "public";\s*const minimize = useCallback/, "defined before the callback that uses it");
  assert.match(strip(read("lib/mini-player.ts")), /queue: PlaylistEntry\[\] \| null;/);
});

test("the mini player follows Auto-play: off it loops, on it moves to the next clip in the same card", () => {
  const card = strip(read("components/video/mini-player.tsx"));
  assert.match(card, /const loop = !\(autoplayNext && mini\.queue !== null\);/, "same rule as the viewer: loop unless Auto-play is on and there is a list");
  assert.match(card, /<video[\s\S]*?\bloop=\{loop\}/);
  assert.match(card, /if \(autoplayNext && queueRef\.current\?\.length\) void advance\(\);/, "nothing after the last clip");
  // The same <video> element carries on (iPhone only allows sound on an element a tap started), with a new source.
  assert.match(card, /src=\{clip\.url\}/);
  assert.match(card, /setClip\(nextClip\)/);
  assert.match(card, /advanceTo\(next\);/, "opening it again continues the viewer's session from this clip");
  // Sound, volume and speed stay (a new source resets the speed); the Auto-play setting and reduced motion apply as in the viewer.
  assert.match(card, /moving\.current = \{ play: allowed, rate: still\.playbackRate \}/);
  assert.match(card, /prefers-reduced-motion: reduce/);
  assert.match(card, /getItem\("dawnclips:autoplay"\) === "0"/);
  // A new clip counts as a view once it has really played (phase 28, lib/view-session.ts), not when it is queued: the session of the
  // clip that was playing ends first, and the next one is reported from playback progress.
  assert.doesNotMatch(card, /fetch\(`\/api\/clips\/\$\{next\.id\}\/view`/, "queueing a clip no longer counts it");
  assert.match(card, /flushWatch\(\);\s+const nextClip/, "the clip that was playing ends its session");
  assert.match(card, /claimView\(clipRef\.current\.id, played, videoRef\.current\?\.duration\)/, "a new clip counts as a view once it has really played");
  // Everything that names the clip follows the one on screen.
  assert.match(card, /setMiniResume\(\{ id: clipRef\.current\.id,/);
  assert.match(card, /router\.push\(clipPath\(\{ id: clipRef\.current\.id, kind: "video" \}\)\)/);
  assert.match(card, /\/api\/clips\/\$\{clipRef\.current\.id\}\/watch/);
  assert.doesNotMatch(card, /fetchPlayback\(mini\.id/);
});
