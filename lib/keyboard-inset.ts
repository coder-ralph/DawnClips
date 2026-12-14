/**
 * How far the on-screen keyboard covers the bottom of the page, in pixels.
 *
 * Phones (Chrome on Android by default, iOS Safari) leave the layout viewport as it was and only shrink the *visual*
 * viewport when the keyboard opens, so something pinned to the bottom of the screen ends up underneath the keyboard.
 * The comments sheet lifts itself by this much so its box stays in view. Zero when there is no keyboard, and zero while
 * the page is pinch-zoomed (the visual viewport is smaller then too, but nothing covers the screen).
 */
export function keyboardInset(layoutHeight: number, viewport: { height: number; offsetTop: number; scale: number }): number {
  if (viewport.scale > 1.01) return 0;
  const covered = layoutHeight - viewport.height - viewport.offsetTop;
  // A few pixels of difference is browser chrome (an address bar sliding away), not a keyboard.
  return covered > 80 ? Math.round(covered) : 0;
}
