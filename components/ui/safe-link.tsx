"use client";

/**
 * An address found in a post, comment or reply. It opens in a new tab without giving the page's address or window to
 * the site (noopener, noreferrer), is marked nofollow/ugc because a visitor wrote it, and never counts as a click on the
 * post around it. A shortened address asks first, because it hides where it goes.
 */
export function SafeLink({ href, host, shortener, children }: { href: string; host: string; shortener: boolean; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow ugc"
      title={shortener ? `Shortened link to ${host}` : undefined}
      onClick={(event) => {
        // The card, row or viewer around the text must not treat this as a click on itself.
        event.stopPropagation();
        if (shortener && !window.confirm(`This is a shortened link, so you cannot see where it leads (${host}). Open it anyway?`)) {
          event.preventDefault();
        }
      }}
      className="break-words text-accent-text underline-offset-2 [overflow-wrap:anywhere] hover:underline focus-visible:underline"
    >
      {children}
    </a>
  );
}
