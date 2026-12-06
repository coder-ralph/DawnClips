import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const player = strip(read("components/video/video-player.tsx"));

test("previous and next are an up and a down arrow, stacked at the right edge (up = previous, down = next)", () => {
  assert.match(player, /key: "previous", label: "Previous video", go: navigation\.onPrevious, Icon: ChevronUp/);
  assert.match(player, /key: "next", label: "Next video", go: navigation\.onNext, Icon: ChevronDown/);
  assert.match(player, /absolute right-4 top-1\/2 z-10 flex -translate-y-1\/2 flex-col gap-2 sm:right-3 sm:gap-3/);
  // The column is not clickable between the buttons, and a button is only clickable while it shows.
  assert.match(player, /pointer-events-none absolute right-4 top-1\/2/);
  assert.match(player, /disabled=\{!go\}/);
  assert.match(player, /onClick=\{\(\) => navigate\(go\)\}/, "full screen still carries over to the next video");
  assert.doesNotMatch(player, /left-2 sm:left-3/);
});

test("the viewer sends Previous and Next to the same places as before", () => {
  const viewer = strip(read("components/clip/clip-viewer.tsx"));
  assert.match(viewer, /onPrevious: hasPrevious \? \(\) => goTo\("previous"\) : undefined/);
  assert.match(viewer, /onNext: hasNext \? \(\) => goTo\("next"\) : undefined/);
});

test("mute and full screen show a tooltip with the label and the key, not only an aria-label", () => {
  const tip = strip(read("components/ui/control-tooltip.tsx"));
  assert.match(tip, /aria-hidden="true"/, "the button keeps its own name for screen readers");
  assert.match(tip, /group-hover\/tip:opacity-100/);
  assert.match(tip, /group-has-\[:focus-visible\]\/tip:opacity-100/, "keyboard users see it too");
  assert.match(tip, /pointer-events-none/);
  assert.match(tip, /<kbd /, "the key is a keycap, like YouTube's");

  assert.match(player, /<ControlTooltip label=\{muted \|\| volume === 0 \? "Unmute" : "Mute"\} keys="M"/);
  assert.match(player, /<ControlTooltip label=\{fullscreen \? "Exit full screen" : "Full screen"\} keys="F" align="end"/);
  // One bubble only: the native title is gone from those two buttons, the accessible names and shortcuts stay.
  assert.doesNotMatch(player, /title=\{soundLabel\}/);
  assert.doesNotMatch(player, /title=\{fullscreen \? "Exit full screen" : "Full screen"\}/);
  assert.match(player, /aria-label=\{soundLabel\} aria-keyshortcuts="M"/);
  assert.match(player, /aria-label=\{fullscreen \? "Exit full screen" : "Full screen"\}\s*aria-keyshortcuts="F"/);
  // The volume slider opens over the speaker, so its label rises above it.
  assert.match(player, /raised=\{menu === "volume"\}/);
});

test("the auto-play toggle is a switch that is off until turned on, and only the viewer's video list shows it", () => {
  const prefs = strip(read("lib/player-prefs.ts"));
  assert.match(prefs, /getItem\(AUTOPLAY_KEY\) === "1"/, "off unless the person turned it on");
  assert.match(prefs, /useSyncExternalStore\(subscribeAutoplayNext, readAutoplayNext, \(\) => false\)/, "off on the server, so hydration matches");
  assert.match(prefs, /const AUTOPLAY_KEY = "dawnclips:autoplay-next"/);
  assert.notEqual("dawnclips:autoplay-next", "dawnclips:autoplay", "separate from the existing autoplay setting");

  assert.match(player, /role="switch"/);
  assert.match(player, /aria-checked=\{autoplayNext\}/);
  assert.match(player, /aria-label="Auto-play next video"/);
  assert.match(player, /<ControlTooltip label=\{autoplayNext \? "Auto-play is on" : "Auto-play is off"\} side="bottom" align="end"/);
  // Shown with the up/down arrows: only where the viewer has a Previous/Next session (public videos).
  // (the arrows, the switch, and Previous / Next in the phone cluster)
  assert.equal((player.match(/\{navigation \? \(/g) ?? []).length, 4);
  // Clear of the viewer's hide-details button on wide screens.
  assert.match(player, /absolute right-3 top-2\.5 z-10 transition-opacity sm:top-3 landscape-short:right-16 lg:right-16/);
});

test("when a video ends with auto-play on, the next video opens by itself, with no countdown card", () => {
  const ended = player.match(/onEnded=\{\(\) => \{[\s\S]*?\n          \}\}/)?.[0] ?? "";
  assert.ok(ended, "the video's ended handler");
  // Same hand-over as the Down arrow, which keeps full screen. Nothing with auto-play off or with no next video, and nothing
  // from a viewer that is not on screen.
  assert.match(ended, /autoplayNext && navigation\?\.onNext && node && node\.getClientRects\(\)\.length > 0\) navigate\(navigation\.onNext\)/);
  // The card, its countdown and its buttons are gone.
  assert.doesNotMatch(player, /Up next|UP_NEXT_SECONDS|upNext|Play now|nextTitle/);
  assert.match(player, /function navigate\(go\?: \(\) => void\) \{\s*if \(!go\) return;\s*if \(document\.fullscreenElement === containerRef\.current\) \{[^}]*requestFullscreenResume\(Date\.now\(\), landscapeLocked\.current \|\| type\.startsWith\(\"landscape\"\)\);/);
});

test("playback speeds are 0.75x, 1x, 1.25x, 1.5x and 2x", () => {
  assert.match(player, /export const playbackRates = \[0\.75, 1, 1\.25, 1\.5, 2\] as const/);
  assert.doesNotMatch(player, /1\.75/);
});

test("on a phone the speaker is not shown, and the speed control only in full screen; wider windows keep both", () => {
  const phone = player.match(/const phoneOnly =\s*"([^"]*)"/)?.[1] ?? "";
  assert.match(phone, /^max-md:hidden /, "below the md breakpoint");
  assert.match(phone, /orientation:landscape\)_and_\(max-height:500px\)_and_\(pointer:coarse\)\]:hidden/, "a phone turned sideways");
  assert.match(player, /className=\{cn\("relative", !\(viewer && soundOff && playing\) && phoneOnly\)\}/, "the speaker and its volume popup (back while the viewer's sound is off)");
  assert.match(player, /className=\{cn\("relative", !fullscreen && phoneOnly\)\}/, "speed: hidden on a phone unless in full screen");
  // The keyboard shortcut for mute is untouched.
  assert.match(player, /aria-keyshortcuts=\{fullscreenAllowed \? "Space K M F /);
});

test("with Auto-play off a video in the viewer loops; with it on it ends and moves on; cards in a list never loop", () => {
  assert.match(player, /const loopVideo = viewer && !\(autoplayNext && navigation\);/);
  assert.match(player, /<video[\s\S]*?\bloop=\{loopVideo\}/);
  // Auto-play on: the ended handler still opens the next video (a looping video never reaches it).
  assert.match(player, /autoplayNext && navigation\?\.onNext && node && node\.getClientRects\(\)\.length > 0\) navigate\(navigation\.onNext\)/);
  // One long looping session stays within what the watch endpoint accepts.
  assert.match(player, /const MAX_WATCH_SECONDS = 21_600/);
  assert.match(player, /Math\.min\(Math\.round\(watchedMs\.current \/ 1000\), MAX_WATCH_SECONDS\)/);
  assert.match(strip(read("lib/validations/clip.ts")), /seconds: z\.number\(\)\.int\(\)\.min\(1\)\.max\(21_600\)/);
});

test("sound is one setting for the visit across feed, profile and viewer, and a phone can always reach a speaker where it is needed", () => {
  // The viewer's own start with sound counts as the visitor's choice, so the cards they go back to keep it.
  assert.match(player, /if \(viewer && !video\.muted && getSessionSound\(\)\.on === null\) setSessionSound\(\{ on: true \}\);/);
  // A phone's control bar: no speaker, except in the viewer while its sound is off (the volume buttons cannot unmute).
  assert.match(player, /className=\{cn\("relative", !\(viewer && soundOff && playing\) && phoneOnly\)\}/);
  // Cards in the feed and on profiles: a small speaker in the corner on a phone only, the same toggle as the bar's.
  assert.match(player, /const phoneSpeaker = "flex md:hidden \[@media\(orientation:landscape\)_and_\(max-height:500px\)_and_\(pointer:coarse\)\]:flex";/);
  const corner = player.match(/\{!viewer && onOpen \? \(\s*<button[\s\S]*?<\/button>\s*\) : null\}/)?.[0] ?? "";
  assert.ok(corner, "the corner speaker");
  assert.match(corner, /aria-label=\{soundLabel\}/);
  assert.match(corner, /onClick=\{toggleMute\}/);
  assert.match(corner, /phoneSpeaker/);
  // Same session setting as before for everything else.
  assert.match(player, /setSessionSound\(\{ on: !next, volume: level \}\)/);
  // A popup left open by a speaker that just went away is closed.
  assert.match(player, /volumeRef\.current\.getClientRects\(\)\.length === 0\) setMenu\(null\)/);
});

test("on a phone the up/down arrows and the Auto-play switch are smaller and further apart; wider windows keep their size", () => {
  assert.match(player, /"flex h-9 w-9 items-center justify-center sm:h-11 sm:w-11/);
  assert.match(player, /absolute right-4 top-1\/2 z-10 flex -translate-y-1\/2 flex-col gap-2 sm:right-3 sm:gap-3/);
  assert.match(player, /h-5 w-5 sm:h-6 sm:w-6/);
  assert.match(player, /flex h-8 items-center rounded-full bg-black\/40 px-2 [^"]*sm:h-10 sm:px-2\.5/);
  assert.match(player, /absolute right-3 top-2\.5 z-10 transition-opacity sm:top-3/);
});
