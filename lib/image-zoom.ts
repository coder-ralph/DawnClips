/**
 * The math of zooming a photo in the post viewer. Nothing here touches the DOM, so it can be tested on its own.
 *
 * A view is a scale and a pan: the photo is drawn with `translate(x, y) scale(scale)` around the centre of its frame, so
 * a point that sits `q` away from the centre of the (unzoomed) photo ends up `p = t + scale * q` away from the centre of
 * the frame. Points (`focal`, `mid`) are always measured from the centre of the frame.
 */
export type ZoomView = { scale: number; x: number; y: number };
export type Point = { x: number; y: number };
export type Size = { width: number; height: number };

export const identityView: ZoomView = { scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 5;
/** What one press of the Zoom in / Zoom out button multiplies the scale by. */
export const BUTTON_STEP = 1.5;
/** Where a double tap (or double click) zooms to. */
export const DOUBLE_TAP_ZOOM = 2.5;
/** Below this the photo counts as not zoomed (so rounding never leaves it at 1.0000001x with zoom controls lit). */
const EPSILON = 0.001;

export function isZoomed(view: ZoomView) {
  return view.scale > 1 + EPSILON;
}

export function canZoomIn(view: ZoomView) {
  return view.scale < MAX_ZOOM - EPSILON;
}

export function clampScale(scale: number) {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(MAX_ZOOM, Math.max(1, scale));
}

/** How big the photo is drawn inside the frame at scale 1: as large as fits, keeping its shape (object-contain). */
export function fittedSize(box: Size, image: Size | null | undefined): Size {
  if (!image || !(image.width > 0) || !(image.height > 0)) return box;
  const fit = Math.min(box.width / image.width, box.height / image.height);
  return { width: image.width * fit, height: image.height * fit };
}

/**
 * Keeps the photo from being dragged off the frame: its edge can reach the edge of the frame but not go past it. An axis
 * where the zoomed photo is still smaller than the frame stays centred. Not zoomed means no pan at all.
 */
export function clampPan(view: ZoomView, box: Size, image?: Size | null): ZoomView {
  const scale = clampScale(view.scale);
  if (scale <= 1 + EPSILON) return identityView;
  const fitted = fittedSize(box, image);
  const limitX = Math.max(0, (fitted.width * scale - box.width) / 2);
  const limitY = Math.max(0, (fitted.height * scale - box.height) / 2);
  return { scale, x: Math.min(limitX, Math.max(-limitX, view.x)), y: Math.min(limitY, Math.max(-limitY, view.y)) };
}

/** Changes the scale so the point under `focal` stays under it (zooming into a spot, not into the middle). */
export function zoomAround(view: ZoomView, nextScale: number, focal: Point, box: Size, image?: Size | null): ZoomView {
  const scale = clampScale(nextScale);
  if (scale <= 1 + EPSILON) return identityView;
  const qx = (focal.x - view.x) / view.scale;
  const qy = (focal.y - view.y) / view.scale;
  return clampPan({ scale, x: focal.x - qx * scale, y: focal.y - qy * scale }, box, image);
}

/** The scale after one press of Zoom in (+1) or Zoom out (-1). Zooming out lands exactly on 1 instead of just above it. */
export function stepScale(scale: number, direction: 1 | -1) {
  if (direction > 0) return clampScale(scale * BUTTON_STEP);
  const next = scale / BUTTON_STEP;
  return next < 1.1 ? 1 : next;
}

/**
 * A two-finger pinch: `start` is the view when the second finger went down, with the fingers `startDistance` apart around
 * `startMid`. The point that was between the fingers stays between them as they move (so moving both fingers also pans).
 */
export function pinchView(start: ZoomView, startMid: Point, startDistance: number, mid: Point, distance: number, box: Size, image?: Size | null): ZoomView {
  // Fingers that touch (distance 0) are simply the smallest pinch; only a pinch with no starting distance has nothing to scale.
  if (!(startDistance > 0) || !(distance >= 0)) return clampPan(start, box, image);
  const scale = clampScale(start.scale * (distance / startDistance));
  if (scale <= 1 + EPSILON) return identityView;
  const qx = (startMid.x - start.x) / start.scale;
  const qy = (startMid.y - start.y) / start.scale;
  return clampPan({ scale, x: mid.x - qx * scale, y: mid.y - qy * scale }, box, image);
}

/** A single-finger or mouse drag while zoomed in. */
export function panView(start: ZoomView, dx: number, dy: number, box: Size, image?: Size | null): ZoomView {
  return clampPan({ scale: start.scale, x: start.x + dx, y: start.y + dy }, box, image);
}

/** A double tap or double click: zoomed in goes back to 1x, otherwise it zooms in on the spot that was tapped. */
export function doubleTapView(view: ZoomView, focal: Point, box: Size, image?: Size | null): ZoomView {
  return isZoomed(view) ? identityView : zoomAround(view, DOUBLE_TAP_ZOOM, focal, box, image);
}

/** Whether a second tap counts as a double tap of the first (close in time and in place). */
export function isDoubleTap(first: { time: number; x: number; y: number }, second: { time: number; x: number; y: number }) {
  return second.time - first.time <= 320 && Math.hypot(second.x - first.x, second.y - first.y) <= 40;
}
