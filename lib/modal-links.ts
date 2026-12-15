/** The parts of a click that decide whether it navigates the current tab (kept free of DOM types so tests can pass plain objects). */
export type LinkClick = { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean };
export type ClickedLink = { href: string; target?: string | null; download?: boolean };

/**
 * Does clicking this link take the current tab to another page of the app? Used by overlays such as the comments modal,
 * which live in the app shell and so stay mounted across navigations: they close themselves when a link inside them is
 * followed. A new-tab click (middle button, Ctrl/Cmd/Shift/Alt, target=_blank), a download, another site and a jump
 * to an anchor on the same page all leave the overlay open.
 */
export function navigatesAway(click: LinkClick, link: ClickedLink, pageUrl: string) {
  if (click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (link.download || (link.target && link.target !== "_self")) return false;
  let to: URL;
  let from: URL;
  try {
    from = new URL(pageUrl);
    to = new URL(link.href, from);
  } catch {
    return false;
  }
  if (to.origin !== from.origin) return false;
  const samePage = to.pathname === from.pathname && to.search === from.search;
  return !(samePage && to.hash);
}
