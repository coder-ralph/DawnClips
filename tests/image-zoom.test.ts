import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  BUTTON_STEP,
  DOUBLE_TAP_ZOOM,
  MAX_ZOOM,
  canZoomIn,
  clampPan,
  doubleTapView,
  fittedSize,
  identityView,
  isDoubleTap,
  isZoomed,
  panView,
  pinchView,
  stepScale,
  zoomAround,
} from "../lib/image-zoom";

const box = { width: 1000, height: 600 };
// A 2:1 photo in a 1000x600 frame is drawn 1000x500 (letterboxed top and bottom).
const wide = { width: 2000, height: 1000 };
const close = (actual: number, expected: number, message?: string) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? ""} ${actual} !== ${expected}`);

test("the photo is fitted like object-contain", () => {
  assert.deepEqual(fittedSize(box, wide), { width: 1000, height: 500 });
  assert.deepEqual(fittedSize(box, { width: 600, height: 1200 }), { width: 300, height: 600 });
  // Unknown size: the whole frame.
  assert.deepEqual(fittedSize(box, null), box);
  assert.deepEqual(fittedSize(box, { width: 0, height: 0 }), box);
});

test("zoom steps move in 1.5x steps, stop at the limits and land exactly on 1x", () => {
  assert.equal(stepScale(1, 1), BUTTON_STEP);
  assert.equal(stepScale(MAX_ZOOM, 1), MAX_ZOOM);
  assert.equal(stepScale(1, -1), 1);
  assert.equal(stepScale(1.5, -1), 1);
  close(stepScale(2.25, -1), 1.5);
  let scale = 1;
  for (let i = 0; i < 20; i++) scale = stepScale(scale, 1);
  assert.equal(scale, MAX_ZOOM);
  assert.equal(canZoomIn({ scale, x: 0, y: 0 }), false);
  for (let i = 0; i < 20; i++) scale = stepScale(scale, -1);
  assert.equal(scale, 1);
  assert.equal(isZoomed({ scale, x: 0, y: 0 }), false);
  assert.equal(canZoomIn(identityView), true);
});

test("zooming in on a spot keeps that spot under the finger", () => {
  const focal = { x: 200, y: -100 };
  const view = zoomAround(identityView, 2, focal, box, { width: 1000, height: 600 });
  assert.equal(view.scale, 2);
  // The point that was under the focal point at 1x (focal itself) is still there: t + scale * q = focal.
  close(view.x + 2 * focal.x, focal.x);
  close(view.y + 2 * focal.y, focal.y);
  // Zooming further around the same spot keeps the same photo point under it.
  const more = zoomAround(view, 3, focal, box, { width: 1000, height: 600 });
  assert.equal(more.scale, 3);
  close((focal.x - more.x) / more.scale, (focal.x - view.x) / view.scale);
  close((focal.y - more.y) / more.scale, (focal.y - view.y) / view.scale);
});

test("the photo cannot be dragged off the frame, and a smaller axis stays centred", () => {
  // 2:1 photo, 2x: drawn 2000x1000 in a 1000x600 frame: it may move 500 sideways and 200 up or down.
  const dragged = panView({ scale: 2, x: 0, y: 0 }, 9999, -9999, box, wide);
  assert.deepEqual(dragged, { scale: 2, x: 500, y: -200 });
  // 1.2x: 1200x600 wide, so 100 sideways, but 600 tall = the frame: no vertical movement.
  const slight = clampPan({ scale: 1.2, x: 400, y: 300 }, box, wide);
  close(slight.x, 100);
  close(slight.y, 0);
  // Not zoomed: no pan at all.
  assert.deepEqual(clampPan({ scale: 1, x: 50, y: 50 }, box, wide), identityView);
});

test("a pinch scales by the change in distance and follows the fingers", () => {
  const image = { width: 1000, height: 600 };
  const startMid = { x: 0, y: 0 };
  // Fingers move apart to twice the distance, around the centre: 2x, no pan.
  const apart = pinchView(identityView, startMid, 100, startMid, 200, box, image);
  assert.deepEqual(apart, { scale: 2, x: 0, y: 0 });
  // The same pinch with both fingers also moving right by 80: the photo moves with them.
  const moved = pinchView(identityView, startMid, 100, { x: 80, y: 0 }, 200, box, image);
  assert.equal(moved.scale, 2);
  close(moved.x, 80);
  // Pinching in below 1x ends at exactly 1x.
  assert.deepEqual(pinchView({ scale: 2, x: 100, y: 0 }, startMid, 200, startMid, 50, box, image), identityView);
  // A pinch can not go past the maximum.
  assert.equal(pinchView(identityView, startMid, 10, startMid, 10000, box, image).scale, MAX_ZOOM);
  // Fingers that touch are the smallest pinch: back to 1x, not stuck at the old zoom.
  assert.deepEqual(pinchView({ scale: 3, x: 10, y: 10 }, startMid, 100, startMid, 0, box, image), identityView);
  // A pinch that never had a distance has nothing to scale.
  assert.deepEqual(pinchView(identityView, startMid, 0, startMid, 10, box, image), identityView);
});

test("a double tap zooms in on the spot and a second one goes back", () => {
  const image = { width: 1000, height: 600 };
  const zoomed = doubleTapView(identityView, { x: 100, y: 50 }, box, image);
  assert.equal(zoomed.scale, DOUBLE_TAP_ZOOM);
  assert.deepEqual(doubleTapView(zoomed, { x: 0, y: 0 }, box, image), identityView);

  assert.equal(isDoubleTap({ time: 1000, x: 10, y: 10 }, { time: 1250, x: 20, y: 15 }), true);
  assert.equal(isDoubleTap({ time: 1000, x: 10, y: 10 }, { time: 1500, x: 10, y: 10 }), false);
  assert.equal(isDoubleTap({ time: 1000, x: 10, y: 10 }, { time: 1100, x: 200, y: 10 }), false);
});

test("the post viewer gets the zoom controls from md up, and the touch handling stays out of the swipe's way", () => {
  const pane = readFileSync(new URL("../components/post/zoom-pane.tsx", import.meta.url), "utf8");
  const carousel = readFileSync(new URL("../components/post/photo-carousel.tsx", import.meta.url), "utf8");

  // Buttons: magnifying glasses with + and -, hidden below md.
  assert.match(pane, /ZoomIn, ZoomOut/);
  assert.match(pane, /"absolute bottom-3 right-3 z-10 hidden gap-2 md:flex"/);
  assert.match(pane, /aria-label="Zoom in"/);
  assert.match(pane, /aria-label="Zoom out"/);
  // touch-action is never a fixed "none": pan-x pan-y while not zoomed (swipe between photos, pinch comes to us), none when zoomed.
  assert.match(pane, /touchAction: zoomed \? "none" : "pan-x pan-y"/);
  assert.doesNotMatch(pane, /touch-none|touch-action: none|"touchAction": "none"/);
  // Mouse drag and a trackpad pinch go through the same code as touch.
  assert.match(pane, /event\.ctrlKey/);
  assert.match(pane, /passive: false/);
  // Only the viewer (`fill`) zooms; feed cards keep their plain carousel.
  assert.match(carousel, /variant === "fill" \? <ZoomControls/);
  assert.match(carousel, /variant === "fill" \? \(\s*<ZoomPane/);
  // The zoom belongs to the photo showing: a different photo starts unzoomed.
  assert.match(carousel, /useImageZoom\(index, current\)/);
  assert.match(pane, /state\.key === key \? state : \{ key, view: identityView/);
});
