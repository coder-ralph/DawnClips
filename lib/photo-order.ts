/**
 * Pure helpers for putting photos in order (the photo composer's drag-and-drop grid). They hold no state, so the rules
 * (what moves where, which tile is under the pointer) are tested without a browser.
 */

/** A copy of the list with the item at `from` moved to index `to`. Out-of-range indexes leave the list as it was. */
export function moveIndex<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** Making a photo the cover means putting it first. */
export function moveToFront<T>(list: readonly T[], from: number): T[] {
  return moveIndex(list, from, 0);
}

type Box = { left: number; top: number; right: number; bottom: number };

/** Index of the box that contains the point, or -1. */
export function indexAtPoint(boxes: readonly Box[], x: number, y: number): number {
  return boxes.findIndex((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom);
}

/** How fast to scroll (pixels per frame, negative = up) when the pointer is within `edge` of the top or bottom. */
export function autoScrollSpeed(pointerY: number, top: number, bottom: number, edge = 56, max = 16): number {
  if (pointerY < top + edge) return -Math.ceil((Math.min(edge, top + edge - pointerY) / edge) * max);
  if (pointerY > bottom - edge) return Math.ceil((Math.min(edge, pointerY - (bottom - edge)) / edge) * max);
  return 0;
}
