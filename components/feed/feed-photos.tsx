"use client";

import { Images } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { SeededLink } from "@/components/feed/seeded-link";
import { PhotoCarousel } from "@/components/post/photo-carousel";
import { carouselRatio } from "@/lib/carousel";
import { cachedPostMedia, loadPostMedia } from "@/lib/post-media-client";
import { clipPath } from "@/lib/routes";
import { withLoadedCover } from "@/lib/viewer-seed";
import type { FeedClip, PostImage } from "@/types/clips";

/**
 * A photo post's picture in a list: its first image at the image's own proportions (never cropped to a shared shape),
 * with a badge when the post holds several photos. On a phone it runs to both screen edges. Opening it shows the post.
 */
function PhotoPreview({ clip, title }: { clip: FeedClip; title: string }) {
  const cover = clip.cover;
  return (
    <SeededLink
      href={clipPath(clip)}
      seed={clip}
      aria-label={`Open ${title || "photo post"}${clip.mediaCount > 1 ? `, ${clip.mediaCount} photos` : ""}`}
      className="relative block w-full overflow-hidden bg-card sm:rounded-xl"
      style={{ aspectRatio: String(cover ? carouselRatio(cover.width, cover.height) : 1), maxHeight: "min(80dvh, 720px)" }}
    >
      {cover ? (
        // Signed R2 URLs are per viewer and expire, so next/image optimisation does not apply.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={cover.url} alt="" width={cover.width} height={cover.height} loading="lazy" decoding="async" className="h-full w-full object-contain" />
      ) : (
        <span className="flex h-full w-full items-center justify-center text-muted">
          <Images aria-hidden="true" className="h-8 w-8" />
        </span>
      )}
      {clip.mediaCount > 1 ? (
        <span className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-1 text-xs font-medium tabular-nums text-white" data-testid="carousel-indicator">
          <Images aria-hidden="true" className="h-3.5 w-3.5" />
          1/{clip.mediaCount}
        </span>
      ) : null}
    </SeededLink>
  );
}

/**
 * A photo post in the feed. A single photo is just the picture. A post with several photos can be flipped through right
 * here, without opening it: previous / next buttons for a mouse, a swipe on a touch screen, the arrow keys on focus.
 * Clicking or tapping a photo opens the post on that photo.
 *
 * The other images are fetched shortly before the card scrolls into view; until they arrive (or if that fails) the cover
 * shows with its "1/N" badge and opens the post as before. Only the photo on screen and its neighbours are downloaded.
 */
export function FeedPhotos({ clip, title }: { clip: FeedClip; title: string }) {
  const multiple = clip.mediaCount > 1;
  const frame = useRef<HTMLDivElement>(null);
  const lastRefresh = useRef(0);
  const [images, setImages] = useState<PostImage[] | null>(() => (multiple ? cachedPostMedia(clip.id) : null));

  const load = useCallback(
    async (fresh = false) => {
      const result = await loadPostMedia(clip.id, fresh);
      if (!result || result.length < 2) return;
      // The cover keeps the URL the card already loaded (it is in the browser cache), so the first photo does not flash.
      setImages(withLoadedCover(result, { id: clip.id, kind: "photo", title: "", imageUrl: null, cover: clip.cover }));
    },
    [clip.id, clip.cover],
  );

  useEffect(() => {
    const node = frame.current;
    if (!multiple || images || !node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void load();
        }
      },
      { rootMargin: "500px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [multiple, images, load]);

  const label = title ? `Photos: ${title}` : "Photos";
  return (
    // A mouse over a card whose images have not arrived (a failed request) tries again.
    <div ref={frame} onPointerEnter={multiple && !images ? () => void load() : undefined}>
      {images ? (
        <PhotoCarousel
          images={images}
          bleed
          loadAhead={1}
          label={label}
          wrapImage={(picture, position) => (
            <SeededLink
              href={clipPath(clip, position > 0 ? `?i=${position}` : "")}
              seed={clip}
              draggable={false}
              aria-label={`Open ${title || "photo post"}, photo ${position + 1} of ${images.length}`}
              className="block h-full w-full"
            >
              {picture}
            </SeededLink>
          )}
          onImageError={() => {
            // A signed URL expired while the card stayed on screen: ask once in a while for new ones.
            if (Date.now() - lastRefresh.current < 30_000) return;
            lastRefresh.current = Date.now();
            void load(true);
          }}
        />
      ) : (
        <PhotoPreview clip={clip} title={title} />
      )}
    </div>
  );
}
