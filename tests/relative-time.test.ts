import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { formatAbsoluteTime } from "../lib/video";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("formatAbsoluteTime uses the viewer local date and 12-hour clock", () => {
  const evening = new Date(2026, 10, 14, 22, 32);
  assert.equal(formatAbsoluteTime(evening.toISOString()), "Saturday, Nov 14, 2026 · 10:32 PM");
  assert.equal(formatAbsoluteTime(new Date(2026, 10, 14, 0, 5).toISOString()), "Saturday, Nov 14, 2026 · 12:05 AM");
  assert.equal(formatAbsoluteTime(new Date(2026, 10, 14, 12, 0).toISOString()), "Saturday, Nov 14, 2026 · 12:00 PM");
  assert.equal(formatAbsoluteTime(new Date(2026, 10, 14, 9, 7).toISOString()), "Saturday, Nov 14, 2026 · 9:07 AM");
  assert.equal(formatAbsoluteTime("not-a-date"), "");
});

test("video and photo posts share one timestamp tooltip", () => {
  const tooltip = read("components/ui/relative-time.tsx");
  assert.match(tooltip, /role="tooltip"/);
  assert.match(tooltip, /bg-zinc-800/);
  assert.match(tooltip, /border-zinc-700/);
  assert.match(tooltip, /text-zinc-100/);
  assert.match(tooltip, /text-xs/);
  assert.match(tooltip, /rounded-md/);
  assert.match(tooltip, /createPortal/);
  assert.match(tooltip, /pointerType === "touch"/);
  assert.match(tooltip, /onFocus/);

  for (const file of [
    "components/feed/clip-card.tsx",
    "components/clip/clip-viewer.tsx",
    "components/feed/clip-tile.tsx",
  ]) {
    const source = read(file);
    assert.match(source, /RelativeTime/, file);
    assert.doesNotMatch(source, /formatRelativeTime/, file);
  }
});
