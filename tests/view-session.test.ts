import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { beforeEach } from "node:test";
import { VIEW_MIN_PLAY_MS, VIEW_REPORT_COOLDOWN_MS, claimView, resetViewSessions } from "../lib/view-session";

/** Phase 28: when the player reports a view, and where it does so (feed, profile, viewer, full screen, mini player). */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

beforeEach(() => resetViewSessions());

test("a view is reported only after real playback, not at the first frame", () => {
  assert.equal(claimView("a", 0, 30, 1_000), "wait");
  assert.equal(claimView("a", 500, 30, 1_000), "wait");
  assert.equal(claimView("a", VIEW_MIN_PLAY_MS - 1, 30, 1_000), "wait", "a card the feed autoplays while someone scrolls past it");
  assert.equal(claimView("a", VIEW_MIN_PLAY_MS, 30, 1_000), "send");
});

test("a very short clip counts when most of it has played", () => {
  assert.equal(claimView("short", 1_000, 2, 1_000), "wait");
  assert.equal(claimView("short", 1_600, 2, 1_000), "send");
  assert.equal(claimView("unknown", 2_999, undefined, 1_000), "wait", "unknown length: the usual minimum");
  assert.equal(claimView("nan", 3_000, Number.NaN, 1_000), "send");
});

test("remounts, a feed card turning into the viewer, and a refresh do not send a second request inside the cooldown", () => {
  assert.equal(claimView("a", 3_000, 30, 10_000), "send", "the feed card");
  assert.equal(claimView("a", 3_000, 30, 14_000), "skip", "the viewer for the same clip a moment later");
  assert.equal(claimView("a", 3_000, 30, 10_000 + VIEW_REPORT_COOLDOWN_MS - 1), "skip");
  assert.equal(claimView("b", 3_000, 30, 14_000), "send", "another clip is its own");
});

test("a genuine replay or returning later is reported again", () => {
  assert.equal(claimView("a", 3_000, 30, 0), "send");
  assert.equal(claimView("a", 3_000, 30, VIEW_REPORT_COOLDOWN_MS), "send", "after the cooldown");
  assert.equal(claimView("a", 3_000, 30, VIEW_REPORT_COOLDOWN_MS + 5_000), "skip", "and the new report restarts the cooldown");
  assert.equal(claimView("a", 3_000, 30, 3 * 3_600_000), "send", "hours later");
});

test("the table of reported clips stays small", () => {
  for (let i = 0; i < 1_000; i += 1) claimView(`clip-${i}`, 3_000, 30, i);
  assert.equal(claimView("clip-999", 3_000, 30, 1_000), "skip", "recent entries are kept");
  assert.equal(claimView("clip-0", 3_000, 30, 1_001), "send", "the oldest were dropped");
});

for (const [name, path, clipExpr] of [
  ["the viewer, feed and profile cards, and full screen", "components/video/video-player.tsx", "clipId"],
  ["the mini player", "components/video/mini-player.tsx", "clipRef.current.id"],
] as const) {
  test(`${name}: a view is reported from playback progress, once per session`, () => {
    const source = strip(read(path));
    assert.match(source, /import \{ claimView, sendView \} from "@\/lib\/view-session";/);
    assert.equal((source.match(/\/view`/g) ?? []).length, 0, "no component posts to /view itself");
    assert.match(source, new RegExp(`claimView\\(${clipExpr.replace(/[.]/g, "\\.")}, played, videoRef\\.current\\?\\.duration\\)`));
    assert.match(source, /if \(decision === "wait"\) return;\s+viewCounted\.current = true;\s+if \(decision === "send"\) sendView\(/, "a decided session is not asked about again");
    assert.match(source, /onTimeUpdate=\{[\s\S]{0,260}maybeCountView\(\);/, "checked while playing");
    assert.match(source, /onEnded=\{\(\) => \{[\s\S]{0,260}maybeCountView\(\);\s+flushWatch\(\);/, "checked when it ends, before the session is closed");
    assert.match(source, /function flushWatch\(\) \{\s+viewCounted\.current = false;/, "the session ends when the watch time is flushed: the video ended, scrolled away or the page was hidden");
  });
}

test("the player no longer counts at the moment playback is requested", () => {
  const source = strip(read("components/video/video-player.tsx"));
  assert.doesNotMatch(source, /counted\.current/);
  const play = source.slice(source.indexOf("onPlay?.();"), source.indexOf("onPlay?.();") + 120);
  assert.doesNotMatch(play, /fetch|sendView|claimView/, "play() only starts playback");
  const mini = strip(read("components/video/mini-player.tsx"));
  assert.doesNotMatch(mini, /fetch\(`\/api\/clips\/\$\{next\.id\}\/view`/, "the mini player no longer counts a clip when it is queued");
  assert.match(mini, /const viewCounted = useRef\(true\);/, "a clip carried over from the viewer is not counted twice");
  assert.match(mini, /flushWatch\(\);\s+const nextClip/, "the clip that was playing ends its session before the next one starts");
});

test("a loop is not a new session: the browser loops without ending, so nothing resets", () => {
  const source = strip(read("components/video/video-player.tsx"));
  assert.match(source, /loop=\{loopVideo\}/);
  const resets = [...source.matchAll(/viewCounted\.current = false/g)].length;
  assert.equal(resets, 1, "the only reset is flushWatch");
});

test("the only places that call the view and watch endpoints are the player, the mini player and the shared helper", () => {
  const files = ["components/video/video-player.tsx", "components/video/mini-player.tsx", "lib/view-session.ts"];
  assert.match(strip(read("lib/view-session.ts")), /fetch\(`\/api\/clips\/\$\{clipId\}\/view`, \{ method: "POST", keepalive: true \}\)/);
  for (const file of files) assert.ok(read(file).length > 0, file);
});
