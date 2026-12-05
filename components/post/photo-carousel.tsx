"use client";

import { ChevronLeft, ChevronRight, ImageOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useImageZoom, ZoomControls, ZoomPane } from "@/components/post/zoom-pane";
import { LoadingImage } from "@/components/ui/loading-image";
import { carouselRatio, shouldLoadImage, widenRange } from "@/lib/carousel";
import { cn } from "@/lib/utils";
import type { PostImage } from "@/types/clips";

/** Previous / next buttons: always on screen for a mouse, quiet and out of the swipe's way on a touch screen (still reachable by keyboard focus). */
const arrowClass =
  "absolute top-1/2 z-10 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white opacity-80 transition-opacity hover:bg-black/80 hover:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:pointer-events-none [@media(pointer:coarse)]:opacity-0 [@media(pointer:coarse)]:focus-visible:opacity-100";

/**
 * The images of a photo post, one at a time. Every image keeps its own aspect ratio (nothing is cropped to a shared
 * shape): the frame follows the image that is showing, and a portrait or landscape image is letterboxed inside it.
 *
 * Swiping and scrolling are the browser's own scroll-snap, so touch works without handlers; the arrows, the keyboard
 * and the position counter drive the same scroller.
 *
 * `inline` sizes the frame to the current image (feed cards); `fill` fills the box it is placed in (the post viewer).
 * Only the viewer zooms: Zoom in / Zoom out buttons from `md` up, pinch and double tap on a touch screen, drag to move a
 * zoomed photo (see `ZoomPane`). Moving to another photo starts it unzoomed.
 *
 * The previous / next buttons are on screen for a mouse (brighter under the pointer) and for keyboard focus. On a touch
 * screen they stay out of the way: swiping is the gesture there, and the counter and dots show where you are.
 */
export function PhotoCarousel({
  images,
  variant = "inline",
  label = "Photos",
  className,
  bleed = false,
  startIndex = 0,
  loadAhead = Number.POSITIVE_INFINITY,
  wrapImage,
  onImageError,
  onIndexChange,
}: {
  images: PostImage[];
  variant?: "inline" | "fill";
  label?: string;
  className?: string;
  /** Inline only: on a phone the frame runs to both screen edges without rounded corners (from `sm` up it is a rounded card). */
  bleed?: boolean;
  /** The image to open on (0-based). */
  startIndex?: number;
  /** How many pictures on each side of the one showing are loaded. Default: all of them. The feed uses 1. */
  loadAhead?: number;
  /** Wraps each picture, for example in a link that opens the post. Receives the picture and its 0-based position. */
  wrapImage?: (picture: React.ReactNode, position: number) => React.ReactNode;
  /** Called when an image fails to load (for example an expired signed URL) so the parent can fetch new ones. */
  onImageError?: () => void;
  onIndexChange?: (index: number) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  // The image a button or key press is scrolling towards, so a second press while the first is still animating
  // continues from there instead of from the image that was showing when the first one started.
  const target = useRef<number | null>(null);
  const count = images.length;
  const first = Math.max(0, Math.min(count - 1, Math.floor(startIndex) || 0));
  const [index, setIndex] = useState(first);
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const latest = useRef({ index: first, onIndexChange });
  useEffect(() => {
    latest.current = { index, onIndexChange };
  });
  // The images that have been showing so far; pictures near them are loaded and stay loaded (see `loadAhead`).
  const [shown, setShown] = useState({ low: first, high: first });
  const widened = widenRange(shown, index);
  if (widened !== shown) setShown(widened);

  // The scroller is the source of truth for which image is showing; `index` only mirrors it for the counter, the dots
  // and the arrows. Reading the position back from the DOM (instead of trusting the number) keeps the two together
  // when something moves the scroller without a scroll event: the viewer being hidden and shown again, a resize.
  const positionFromScroller = useCallback(() => {
    const node = scroller.current;
    if (!node || node.clientWidth === 0) return null;
    const last = Math.max(0, node.children.length - 1);
    return Math.max(0, Math.min(last, Math.round(node.scrollLeft / node.clientWidth)));
  }, []);

  const syncIndex = useCallback(() => {
    const next = positionFromScroller();
    if (next === null || next === latest.current.index) return;
    latest.current.index = next;
    setIndex(next);
    latest.current.onIndexChange?.(next);
  }, [positionFromScroller]);

  const goTo = useCallback((next: number) => {
    const node = scroller.current;
    if (!node) return;
    const clamped = Math.max(0, Math.min(count - 1, next));
    const left = clamped * node.clientWidth;
    target.current = clamped;
    if (Math.abs(node.scrollLeft - left) < 1) {
      // Already there: no scroll event will follow, so the counter is brought in line here.
      target.current = null;
      syncIndex();
      return;
    }
    node.scrollTo({ left, behavior: "smooth" });
  }, [count, syncIndex]);

  const step = useCallback((delta: number) => goTo((target.current ?? positionFromScroller() ?? latest.current.index) + delta), [goTo, positionFromScroller]);

  // A carousel that (re)appears starts at the image it was asked to open on (the first by default), and the layout is watched
  // for as long as it is on screen.
  // The router keeps a closed viewer alive (hidden) so going back is instant; its state survives, but the browser
  // resets the scroller, which is how the counter used to say "2/2" over the first image with a dead Previous button.
  // Effects run again when the viewer is shown, so this also runs for every reopen.
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    node.scrollLeft = first * node.clientWidth;
    target.current = null;
    let width = 0;
    let placed = node.clientWidth > 0 || first === 0;
    const observer = new ResizeObserver(() => {
      const next = node.clientWidth;
      if (!placed && next > 0) {
        // Shown for the first time after being hidden: now the width is known, move to the image that was asked for.
        placed = true;
        node.scrollLeft = first * next;
      } else if (width > 0 && next > 0 && next !== width) {
        // The frame was resized (details panel hidden or shown, window resized, phone turned): stay on the same image.
        node.scrollTo({ left: latest.current.index * next, behavior: "instant" });
      }
      width = next;
      syncIndex();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [syncIndex, first]);

  // In the post viewer the arrow keys work as soon as it opens (focus starts on the close button, not the carousel),
  // unless the person is typing, or a menu or dialog is open on top.
  useEffect(() => {
    if (variant !== "fill" || count < 2) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const el = event.target instanceof HTMLElement ? event.target : null;
      if (el?.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='menu'], [role='slider']")) return;
      if (document.querySelector('[role="menu"], dialog[open]')) return;
      event.preventDefault();
      step(event.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [variant, count, step]);

  function onScroll() {
    const position = positionFromScroller();
    if (position === target.current) target.current = null;
    syncIndex();
  }

  const current = images[Math.min(index, count - 1)];
  const ratio = current ? carouselRatio(current.width, current.height) : 1;
  const zoom = useImageZoom(index, current);
  const currentFailed = !current || Boolean(failed[current.url]);

  // + / - / 0 zoom the photo in the post viewer, with the same guards as the arrow keys above.
  const { zoomIn, zoomOut, reset: resetZoom } = zoom;
  useEffect(() => {
    if (variant !== "fill") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const action = event.key === "+" || event.key === "=" ? zoomIn : event.key === "-" || event.key === "_" ? zoomOut : event.key === "0" ? resetZoom : null;
      if (!action) return;
      const el = event.target instanceof HTMLElement ? event.target : null;
      if (el?.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='menu'], [role='slider']")) return;
      if (document.querySelector('[role="menu"], dialog[open]')) return;
      event.preventDefault();
      action();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [variant, zoomIn, zoomOut, resetZoom]);

  return (
    <div
      role="group"
      aria-roledescription="carousel"
      aria-label={label}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          step(-1);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          step(1);
        }
      }}
      className={cn(
        "group/carousel relative overflow-hidden bg-card outline-offset-2",
        variant === "fill" ? "h-full w-full rounded-none bg-black" : bleed ? "w-full rounded-none sm:rounded-xl" : "w-full rounded-xl",
        className,
      )}
      style={variant === "inline" ? { aspectRatio: String(ratio), maxHeight: "min(80dvh, 720px)" } : undefined}
    >
      <div
        ref={scroller}
        onScroll={onScroll}
        // A swipe or a wheel turn takes over from any button or key animation that is still running.
        onPointerDown={() => { target.current = null; }}
        onWheel={() => { target.current = null; }}
        className="no-scrollbar flex h-full w-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain"
        data-testid="carousel-track"
      >
        {images.map((image, position) => {
          const picture = failed[image.url] ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted">
              <ImageOff aria-hidden="true" className="h-7 w-7" />
              This photo could not be loaded.
            </div>
          ) : shouldLoadImage(position, widened, loadAhead) ? (
            <LoadingImage
              src={image.url}
              alt={`Photo ${position + 1} of ${count}`}
              width={image.width}
              height={image.height}
              loading={Math.abs(position - index) <= 1 ? "eager" : "lazy"}
              decoding="async"
              draggable={false}
              onError={() => {
                // Keyed by URL: refreshed (new) URLs for the same image get another chance.
                setFailed((previous) => ({ ...previous, [image.url]: true }));
                onImageError?.();
              }}
              className="h-full w-full select-none object-contain"
            />
          ) : (
            // Too far away to download yet; it is loaded when the carousel gets within `loadAhead` of it.
            <span aria-hidden="true" className="block h-full w-full" />
          );
          const content = wrapImage && !failed[image.url] ? wrapImage(picture, position) : picture;
          return (
            <div
              key={image.id}
              role="group"
              aria-roledescription="slide"
              aria-label={`${position + 1} of ${count}`}
              className="flex h-full w-full shrink-0 snap-center snap-always items-center justify-center bg-black/5 dark:bg-white/5"
            >
              {variant === "fill" ? (
                <ZoomPane zoom={zoom} active={position === index && !failed[image.url]}>
                  {content}
                </ZoomPane>
              ) : (
                content
              )}
            </div>
          );
        })}
      </div>

      {variant === "fill" ? <ZoomControls zoom={zoom} disabled={currentFailed} /> : null}

      {count > 1 ? (
        <>
          <p
            className={cn(
              "pointer-events-none absolute right-2.5 top-2.5 rounded-full bg-black/65 px-2.5 py-1 text-xs font-medium tabular-nums text-white",
              // In the post viewer the hide/show-details button sits in the top right corner at these sizes; the counter moves
              // left of it so the position (1/2, 2/2) stays visible.
              variant === "fill" && "landscape-short:right-16 landscape-short:top-5 lg:right-16 lg:top-5",
            )}
            aria-live="polite"
            data-testid="carousel-counter"
          >
            {index + 1}/{count}
          </p>
          {index > 0 ? (
            <button
              type="button"
              onClick={() => step(-1)}
              aria-label="Previous photo"
              className={cn(arrowClass, "left-2")}
            >
              <ChevronLeft aria-hidden="true" className="h-5 w-5" />
            </button>
          ) : null}
          {index < count - 1 ? (
            <button
              type="button"
              onClick={() => step(1)}
              aria-label="Next photo"
              className={cn(arrowClass, "right-2")}
            >
              <ChevronRight aria-hidden="true" className="h-5 w-5" />
            </button>
          ) : null}
          <div className="pointer-events-none absolute inset-x-0 bottom-2.5 flex justify-center gap-1.5" aria-hidden="true">
            {images.map((image, position) => (
              <span
                key={image.id}
                className={cn("h-1.5 rounded-full bg-white/60 transition-all", position === index ? "w-4 bg-white" : "w-1.5")}
              />
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
