import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FULLSCREEN_RESUME_MS, fullscreenResumeWasLandscape, orientationHeld, releaseOrientationHold, requestFullscreenResume, takeFullscreenResume } from "../lib/player-prefs";
import { isRepeatTap, surfaceTap, TAP_DEBOUNCE_MS, wantsLandscape } from "../lib/player-touch";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const player = strip(read("components/video/video-player.tsx"));
const mini = strip(read("components/video/mini-player.tsx"));

test("a touch on the picture only brings the controls back; it never pauses by accident", () => {
  assert.equal(surfaceTap({ pointerType: "touch", controlsVisible: false, playing: true }), "reveal");
  assert.equal(surfaceTap({ pointerType: "touch", controlsVisible: true, playing: true }), "hide");
  assert.equal(surfaceTap({ pointerType: "touch", controlsVisible: true, playing: false }), "none", "paused: Play is on screen, nothing to hide");
  assert.equal(surfaceTap({ pointerType: "touch", controlsVisible: false, playing: false }), "reveal");
});

test("a mouse or pen click (and a click with no pointer at all) still plays or pauses", () => {
  for (const pointerType of ["mouse", "pen", "", undefined, null]) {
    assert.equal(surfaceTap({ pointerType, controlsVisible: false, playing: true }), "toggle");
    assert.equal(surfaceTap({ pointerType, controlsVisible: true, playing: false }), "toggle");
  }
});

test("the same press arriving twice counts once", () => {
  assert.equal(isRepeatTap(0, 5000), false, "the first press");
  assert.equal(isRepeatTap(1000, 1000 + TAP_DEBOUNCE_MS - 1), true);
  assert.equal(isRepeatTap(1000, 1000 + TAP_DEBOUNCE_MS), false);
});

test("a phone stays sideways for a clip whose size is not known yet, and follows the shape once it is", () => {
  assert.equal(wantsLandscape({ videoWidth: 0, videoHeight: 0, carryOn: true }), true);
  assert.equal(wantsLandscape({ videoWidth: 0, videoHeight: 0, carryOn: false }), false);
  assert.equal(wantsLandscape({ videoWidth: 1920, videoHeight: 1080, carryOn: false }), true);
  assert.equal(wantsLandscape({ videoWidth: 1080, videoHeight: 1920, carryOn: true }), false, "a portrait clip turns it back");
});

test("changing clips from a sideways phone holds the orientation until the next player is in full screen", () => {
  requestFullscreenResume(10_000, true);
  assert.equal(orientationHeld(10_000 + 10), true);
  assert.equal(fullscreenResumeWasLandscape(), true);
  assert.equal(takeFullscreenResume(10_000 + 20), true);
  assert.equal(orientationHeld(10_000 + 30), true, "taking the resume does not end the hold: the old player may leave full screen later");
  assert.equal(orientationHeld(10_000 + FULLSCREEN_RESUME_MS + 1), false, "a hold that is never released runs out");
  releaseOrientationHold();
  assert.equal(orientationHeld(10_000 + 30), false);
  requestFullscreenResume(20_000);
  assert.equal(orientationHeld(20_000 + 10), false, "a portrait phone holds nothing");
  takeFullscreenResume(20_000);
});

test("the player settles after full screen opens or closes: the element decides, a browser pause is undone, a frozen picture is nudged", () => {
  assert.match(player, /document\.addEventListener\("fullscreenchange", onChange\)/);
  assert.match(player, /if \(on === fullscreenOn\.current\) return;/, "each player only reacts to its own change");
  assert.match(player, /webkitendfullscreen/);
  assert.match(player, /setPlaying\(running\)/);
  assert.match(player, /intentPlaying\.current && !video\.ended && document\.visibilityState === "visible"[\s\S]*?video\.play\(\)/);
  assert.match(player, /requestVideoFrameCallback/);
  assert.match(player, /video\.currentTime = video\.currentTime/);
  // Play / Pause reads the element, not React's copy of it.
  assert.match(player, /function toggle\(\) \{\s*const video = videoRef\.current;\s*if \(video && !video\.paused && !video\.ended\)/);
});

test("orientation: only the player that left full screen gives it back, and Next / Previous keeps a sideways phone sideways", () => {
  assert.match(player, /if \(!orientationHeld\(\)\) \{\s*landscapeLocked\.current = false;\s*orientation\?\.unlock\?\.\(\);/);
  assert.match(player, /landscapeLocked\.current \|\| type\.startsWith\("landscape"\)/, "a lock this player holds counts even before the orientation type updates");
  assert.match(player, /landscapeCarry\.current = landscape/);
  assert.match(player, /releaseOrientationHold\(\)/);
  assert.match(player, /addEventListener\("loadedmetadata", onMetadata\)/, "the real size corrects a portrait clip");
});

test("the viewer's touch rules: reveal-first surface tap, a phone cluster in the middle, arrows off the phone", () => {
  assert.match(player, /tapInfo\.current = \{ type: event\.pointerType, visible: controlsVisibleRef\.current \}/);
  assert.match(player, /if \(event\.pointerType !== "touch" \|\| controlsVisibleRef\.current\) poke\(\)/, "a finger going down on hidden controls does not make them pressable");
  assert.match(player, /if \(event\.pointerType !== "touch"\) poke\(\)/);
  // The player itself takes focus when touched: only keyboard focus keeps the controls up.
  assert.doesNotMatch(player, /focus-within/);
  assert.match(player, /pointer-events-none opacity-0 group-hover:pointer-events-auto group-has-\[:focus-visible\]:pointer-events-auto/, "the hidden bottom bar can not be pressed");
  assert.match(player, /surfaceTap\(\{ pointerType: tap\?\.type, controlsVisible: tap\?\.visible \?\? true/);
  assert.match(player, /const phoneControls = "flex md:hidden \[@media\(orientation:landscape\)_and_\(max-height:500px\)_and_\(pointer:coarse\)\]:flex"/);
  for (const label of ["Previous video", "Next video"]) assert.match(player, new RegExp(`aria-label="${label}"`));
  assert.match(player, /flex-col gap-2 sm:right-3 sm:gap-3", phoneOnly\)/, "the right-edge arrows are for wider windows");
  // The hidden cluster can not be pressed by accident.
  assert.match(player, /showControls \? "pointer-events-auto" : "pointer-events-none"/);
});

test("the round controls over the picture are a light veil: black at 35 to 45 percent, no blur", () => {
  const veil = player.match(/const veilButton = "([^"]+)"/)?.[1] ?? "";
  assert.match(veil, /bg-black\/40/);
  const arrow = player.match(/const arrowButton =\s*"([^"]+)"/)?.[1] ?? "";
  assert.match(arrow, /bg-black\/40/);
  for (const [name, source] of [["player", player], ["mini player", mini], ["spinner", strip(read("components/ui/media-spinner.tsx"))], ["viewer", strip(read("components/clip/clip-viewer.tsx"))]] as const) {
    assert.doesNotMatch(source, /backdrop-blur/, `${name}: no blur behind the buttons`);
    assert.doesNotMatch(source, /(?<![:\w])bg-black\/(?:55|60|75)\b/, `${name}: no heavy dark discs`);
  }
});

test("the mini player ignores the echo of the press that opened it, held and dragged touches, and double presses", () => {
  assert.match(mini, /const SETTLE_MS = \d+/);
  assert.match(mini, /function accepted\(\)/);
  assert.match(mini, /isRepeatTap\(lastTap\.current, now\)/);
  assert.match(mini, /down\.moved \|\| heldTooLong\(down\.at\)/);
  assert.match(mini, /onClick=\{close\}/);
  assert.match(mini, /touch-manipulation/);
  assert.match(mini, /h-11 w-11/, "a 44px target");
  assert.match(mini, /video\.paused \|\| video\.ended/);
});
