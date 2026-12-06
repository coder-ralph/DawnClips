/**
 * What the top progress bar (components/layout/route-progress.tsx) listens to. The bar is on while either
 *  - a link was just clicked and the new address has not arrived yet (beginNavigation / endNavigation), or
 *  - a page that is already on screen is still waiting for its data (a <RouteLoading /> is mounted, which is what the
 *    lighter pages show under their header).
 * A tiny external store, so any component can report "loading" without prop drilling or context.
 */
const NAVIGATION_CAP_MS = 8000;

let navigating = false;
let signals = 0;
let capTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** A link was clicked. Ends by itself after a while, in case the click never leads anywhere. */
export function beginNavigation() {
  navigating = true;
  clearTimeout(capTimer);
  capTimer = setTimeout(endNavigation, NAVIGATION_CAP_MS);
  emit();
}

/** The new address has arrived. */
export function endNavigation() {
  clearTimeout(capTimer);
  if (!navigating) return;
  navigating = false;
  emit();
}

/** A page is waiting for data. Returns the function that says it is done. */
export function addLoadingSignal() {
  signals += 1;
  emit();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    signals -= 1;
    emit();
  };
}

export function isRouteLoading() {
  return navigating || signals > 0;
}

export function subscribeRouteLoading(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Whether a click on this link is a navigation to another page of the app (so the bar should start). Pure, so it is
 * tested without a browser: plain left clicks only, same site, not a new tab or a download, and not just a #hash or
 * the page that is already open.
 */
export function startsNavigation(
  link: { href: string; target?: string | null; download?: boolean; attributeHref?: string | null },
  click: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean },
  current: { href: string },
) {
  if (click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (link.download || (link.target && link.target !== "_self")) return false;
  if (link.attributeHref?.startsWith("#")) return false;
  let to: URL;
  let from: URL;
  try {
    to = new URL(link.href);
    from = new URL(current.href);
  } catch {
    return false;
  }
  if (to.origin !== from.origin) return false;
  return to.pathname + to.search !== from.pathname + from.search;
}
