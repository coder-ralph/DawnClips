import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { audioLabel, likeLabel, playLabel } from "../lib/a11y-labels";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("play and pause labels follow the video state", () => {
  assert.equal(playLabel(false), "Play video");
  assert.equal(playLabel(true), "Pause video");
});

test("audio labels describe the sound, and unmuted audio is not 'playing' while the video is paused", () => {
  assert.equal(audioLabel({ muted: true, volume: 1, playing: true }), "Audio is muted");
  assert.equal(audioLabel({ muted: true, volume: 1, playing: false }), "Audio is muted");
  assert.equal(audioLabel({ muted: false, volume: 0, playing: true }), "Audio is muted");
  assert.equal(audioLabel({ muted: false, volume: 0.6, playing: true }), "Audio is playing");
  assert.equal(audioLabel({ muted: false, volume: 0.6, playing: false }), "Audio is on");
});

test("like labels follow the liked state", () => {
  assert.equal(likeLabel(false), "Like video");
  assert.equal(likeLabel(true), "Unlike video");
});

test("the player's icon controls have descriptive names that match their tooltips", () => {
  const source = strip(read("components/video/video-player.tsx"));
  // Play/pause, mute, full screen and speed show the visible tooltip (label, and the key where there is one) instead of a native
  // title, so there is only one bubble and it reads the same on every control. The accessible names are unchanged.
  assert.match(source, /aria-label=\{playLabel\(playing\)\} aria-keyshortcuts="K"/);
  assert.match(source, /<ControlTooltip label=\{playing \? "Pause" : "Play"\} keys="K" align="start" \/>/);
  assert.doesNotMatch(source, /title=\{playLabel\(playing\)\}/);
  assert.match(source, /const soundLabel = audioLabel\(\{ muted, volume, playing \}\)/);
  // Mute and full screen use the visible tooltip (label and keycap) instead of a native title, so there is only one bubble.
  assert.match(source, /aria-label=\{soundLabel\} aria-keyshortcuts="M"/);
  assert.match(source, /<ControlTooltip label=\{muted \|\| volume === 0 \? "Unmute" : "Mute"\} keys="M"/);
  assert.doesNotMatch(source, /title=\{soundLabel\}/);
  assert.match(source, /aria-label="Adjust volume"/);
  assert.match(source, /aria-label=\{stalled \? "Loading video" : "Play video"\}/);
  assert.match(source, /aria-label=\{`Playback speed \$\{rateLabel\(rate\)\}`\}\s*aria-haspopup="true"/);
  assert.match(source, /<ControlTooltip label=\{`Playback speed \$\{rateLabel\(rate\)\}`\} \/>/);
  assert.doesNotMatch(source, /title=\{`Playback speed/);
  // The speed button opens a popup, so it reports whether it is open.
  assert.match(source, /aria-expanded=\{menu === "speed"\}/);
});

test("no control carries both a changing name and aria-pressed, and the old labels are gone", () => {
  const player = strip(read("components/video/video-player.tsx"));
  assert.doesNotMatch(player, /aria-pressed/);
  // "Mute" / "Unmute" are the tooltip's words now, never an accessible name (that one describes the sound, see audioLabel).
  assert.doesNotMatch(player, /aria-label=("Unmute"|"Mute"|\{[^}]*"Unmute")|aria-label="Volume"|aria-label=\{playing \? "Pause" : "Play"\}/);
  // The <video> element is named by the group around it, not a second time.
  assert.doesNotMatch(player, /<video[\s\S]*?aria-label=\{title\}/);
  const like = strip(read("components/social/like-button.tsx"));
  assert.match(like, /aria-label=\{likeLabel\(state\.liked\)\}/);
  assert.doesNotMatch(like, /aria-pressed/);
  assert.doesNotMatch(like, /sr-only/);
});

test("the save button is a toggle with one stable name and aria-pressed", () => {
  const source = strip(read("components/social/bookmark-button.tsx"));
  assert.match(source, /aria-label="Save video"/);
  assert.match(source, /aria-pressed=\{state\}/);
  assert.doesNotMatch(source, /sr-only/);
});

test("the viewer's close button and the clip menu are named for the video", () => {
  assert.match(strip(read("components/clip/clip-viewer.tsx")), /aria-label=\{photo \? "Close post" : "Close video"\} title=\{photo \? "Close post" : "Close video"\}/);
  assert.match(strip(read("components/clip/clip-viewer.tsx")), /aria-label="Minimize video"/, "the phone's minimize arrow is named too");
  const menu = strip(read("components/feed/clip-menu.tsx"));
  assert.match(menu, /label=\{photo \? "More post options" : "More video options"\}/);
  // ActionMenu already exposes aria-haspopup and aria-expanded for it.
  const actionMenu = strip(read("components/ui/action-menu.tsx"));
  assert.match(actionMenu, /aria-haspopup="menu"/);
  assert.match(actionMenu, /aria-expanded=\{open\}/);
});
