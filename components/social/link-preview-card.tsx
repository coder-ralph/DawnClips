"use client";

import { Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { previewTarget } from "@/lib/link-preview-url";

type Preview = {
  url: string;
  host: string;
  siteName: string;
  title: string;
  description: string | null;
  image: string | null;
  video: boolean;
};

// One request per address for the whole page, however many comments repeat it. A miss is forgotten after a minute so a
// busy moment or a lost connection does not hide the card for the rest of the visit.
const requests = new Map<string, Promise<Preview | null>>();

function loadPreview(href: string) {
  const known = requests.get(href);
  if (known) return known;
  const request = fetch(`/api/link-preview?url=${encodeURIComponent(href)}`)
    .then((response) => (response.ok ? (response.json() as Promise<{ preview?: Preview | null }>) : null))
    .then((body) => body?.preview ?? null)
    .catch(() => null);
  requests.set(href, request);
  void request.then((value) => {
    if (!value) setTimeout(() => requests.delete(href), 60_000);
  });
  if (requests.size > 200) {
    const oldest = requests.keys().next().value;
    if (oldest !== undefined) requests.delete(oldest);
  }
  return request;
}

/**
 * A preview card (picture, site, title, description) for the first ordinary link in a comment, like the cards other
 * social sites show. It is read from the server only when the comment scrolls into view, only for signed-in people, and
 * nothing is shown while it loads or when there is nothing to show, so the link in the text always remains. The picture
 * comes through DawnClips (never straight from the other site). The whole card is one link that opens in a new tab with
 * the same protections as any link in a comment.
 */
export function LinkPreviewCard({ text, enabled }: { text: string | null; enabled: boolean }) {
  const href = useMemo(() => (enabled ? previewTarget(text) : null), [enabled, text]);
  const holder = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [loaded, setLoaded] = useState<{ href: string; preview: Preview | null } | null>(null);
  const [brokenImage, setBrokenImage] = useState<string | null>(null);

  useEffect(() => {
    if (!href || visible) return;
    const node = holder.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: "200px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [href, visible]);

  useEffect(() => {
    if (!href || !visible) return;
    let active = true;
    void loadPreview(href).then((preview) => {
      if (active) setLoaded({ href, preview });
    });
    return () => {
      active = false;
    };
  }, [href, visible]);

  if (!href) return null;
  const preview = loaded?.href === href ? loaded.preview : null;
  if (!preview) return <div ref={holder} aria-hidden="true" />;
  const showImage = preview.image && brokenImage !== preview.image;

  return (
    <a
      href={preview.url}
      target="_blank"
      rel="noopener noreferrer nofollow ugc"
      onClick={(event) => event.stopPropagation()}
      className="mt-2 block max-w-md overflow-hidden rounded-xl border bg-card transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-text"
    >
      {showImage ? (
        <span className="relative block aspect-[1.91/1] w-full overflow-hidden bg-hover">
          {/* The proxied picture is a different size for every site, so next/image optimisation does not apply. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={preview.image as string}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setBrokenImage(preview.image)}
            className="h-full w-full object-cover"
          />
          {preview.video ? (
            <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/65 text-white">
                <Play className="ml-0.5 h-5 w-5" fill="currentColor" />
              </span>
            </span>
          ) : null}
        </span>
      ) : null}
      <span className="block space-y-0.5 px-3 py-2.5">
        <span className="block truncate text-xs uppercase tracking-wide text-muted">{preview.siteName}</span>
        <span className="line-clamp-2 block break-words text-sm font-semibold leading-5">{preview.title}</span>
        {preview.description ? <span className="line-clamp-2 block break-words text-xs leading-5 text-muted">{preview.description}</span> : null}
      </span>
    </a>
  );
}
