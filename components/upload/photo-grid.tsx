"use client";

import { Check, Maximize2, TriangleAlert, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { autoScrollSpeed, indexAtPoint, moveIndex, moveToFront } from "@/lib/photo-order";
import { cn } from "@/lib/utils";

export type GridPhoto = {
  key: number;
  preview: string;
  state: "ready" | "uploading" | "done" | "failed";
  progress: number;
};

const MOUSE_DRAG_PX = 6;
const TOUCH_HOLD_MS = 220;
const TOUCH_CANCEL_PX = 10;
const SWAP_PAUSE_MS = 140;

type Session = {
  key: number;
  pointerId: number;
  touch: boolean;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  /** The order the photos are in right now while one is being dragged. */
  order: number[];
  lastSwap: number;
  timer: ReturnType<typeof setTimeout> | null;
  raf: number;
  cleanup: () => void;
};

/**
 * The photos of a post as a grid that can be put in order by dragging: press and drag with a mouse, or touch and hold a
 * photo for a moment and then drag. The photo being moved follows the pointer, the others make room as it passes over
 * them, and the grid scrolls when it is held near the top or bottom edge. Clicking a photo makes it the cover (the
 * first photo); the cover has a ring and a "Cover" badge. Keyboard: Enter or Space sets the cover, Shift plus the arrow
 * keys moves the focused photo. The photos' own state lives in the caller; this component reports the new order.
 */
export function PhotoGrid({
  photos,
  disabled = false,
  onReorder,
  onRemove,
  onPreview,
  children,
}: {
  photos: GridPhoto[];
  disabled?: boolean;
  /** Called with all keys in their new order. */
  onReorder: (keys: number[]) => void;
  onRemove: (key: number) => void;
  onPreview: (key: number) => void;
  /** Extra grid cells after the photos (the "add more" tile). */
  children?: React.ReactNode;
}) {
  const hintId = useId();
  const list = useRef<HTMLUListElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const session = useRef<Session | null>(null);
  const suppressClick = useRef(false);
  const focusKey = useRef<number | null>(null);
  const layout = useRef<{ sig: string; boxes: Map<number, { left: number; top: number }> }>({ sig: "", boxes: new Map() });
  const latest = useRef({ photos, onReorder });
  const [order, setOrder] = useState<number[] | null>(null);
  const [ghostBox, setGhostBox] = useState<{ key: number; width: number; height: number; x: number; y: number } | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    latest.current = { photos, onReorder };
  });

  useEffect(() => () => session.current?.cleanup(), []);

  const byKey = new Map(photos.map((photo) => [photo.key, photo]));
  const shown = order ? order.map((key) => byKey.get(key)).filter((photo): photo is GridPhoto => Boolean(photo)) : photos;
  const sig = shown.map((photo) => photo.key).join(",");

  // Tiles slide to their new place instead of jumping (skipped when the person asks for less motion).
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const origin = node.getBoundingClientRect();
    const next = new Map<number, { left: number; top: number }>();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const moved = layout.current.sig !== "" && layout.current.sig !== sig;
    node.querySelectorAll<HTMLElement>("[data-photo-key]").forEach((tile) => {
      const key = Number(tile.dataset.photoKey);
      const box = tile.getBoundingClientRect();
      const at = { left: box.left - origin.left, top: box.top - origin.top };
      next.set(key, at);
      const before = layout.current.boxes.get(key);
      if (moved && !reduced && before && (Math.abs(before.left - at.left) > 1 || Math.abs(before.top - at.top) > 1) && typeof tile.animate === "function") {
        tile.animate(
          [{ transform: `translate(${before.left - at.left}px, ${before.top - at.top}px)` }, { transform: "none" }],
          { duration: 160, easing: "ease-out" },
        );
      }
    });
    layout.current = { sig, boxes: next };
  });

  useLayoutEffect(() => {
    if (focusKey.current === null) return;
    const tile = list.current?.querySelector<HTMLElement>(`[data-photo-key="${focusKey.current}"] [data-photo-tile]`);
    focusKey.current = null;
    tile?.focus();
  });

  function scroller() {
    return list.current?.closest<HTMLElement>(".overflow-y-auto") ?? null;
  }

  function begin(event: React.PointerEvent<HTMLButtonElement>, key: number) {
    if (disabled || session.current || !event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
    const tile = event.currentTarget.closest<HTMLElement>("[data-photo-key]");
    if (!tile) return;
    const box = tile.getBoundingClientRect();
    const touch = event.pointerType !== "mouse";
    const s: Session = {
      key,
      pointerId: event.pointerId,
      touch,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      order: latest.current.photos.map((photo) => photo.key),
      lastSwap: 0,
      timer: null,
      raf: 0,
      cleanup: () => undefined,
    };
    const offsetX = event.clientX - box.left;
    const offsetY = event.clientY - box.top;

    const place = () => {
      if (ghost.current) ghost.current.style.transform = `translate(${s.x - offsetX}px, ${s.y - offsetY}px) scale(1.05)`;
    };

    const rearrange = () => {
      if (!list.current || performance.now() - s.lastSwap < SWAP_PAUSE_MS) return;
      const tiles = Array.from(list.current.querySelectorAll<HTMLElement>("[data-photo-key]"));
      const boxes = tiles.map((tile) => tile.getBoundingClientRect());
      const over = indexAtPoint(boxes, s.x, s.y);
      if (over < 0) return;
      const overKey = Number(tiles[over].dataset.photoKey);
      if (overKey === s.key) return;
      const from = s.order.indexOf(s.key);
      const to = s.order.indexOf(overKey);
      if (from < 0 || to < 0) return;
      s.order = moveIndex(s.order, from, to);
      s.lastSwap = performance.now();
      setOrder(s.order);
    };

    const tick = () => {
      if (!s.active) return;
      const container = scroller();
      if (container) {
        const bounds = container.getBoundingClientRect();
        const speed = autoScrollSpeed(s.y, bounds.top, bounds.bottom);
        if (speed !== 0) {
          container.scrollTop += speed;
          rearrange();
        }
      }
      s.raf = requestAnimationFrame(tick);
    };

    const activate = () => {
      if (s.active) return;
      s.active = true;
      suppressClick.current = true;
      if (s.timer) clearTimeout(s.timer);
      s.timer = null;
      setOrder(s.order);
      setGhostBox({ key, width: box.width, height: box.height, x: s.x - offsetX, y: s.y - offsetY });
      setMessage(`Picked up photo ${s.order.indexOf(key) + 1}. Drag it to a new place and let go.`);
      if (s.touch && typeof navigator.vibrate === "function") navigator.vibrate(8);
      s.raf = requestAnimationFrame(tick);
    };

    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== s.pointerId) return;
      s.x = move.clientX;
      s.y = move.clientY;
      if (!s.active) {
        const distance = Math.hypot(s.x - s.startX, s.y - s.startY);
        if (s.touch) {
          // Moving before the hold is over means the finger is scrolling the page.
          if (distance > TOUCH_CANCEL_PX) finish(false);
          return;
        }
        if (distance < MOUSE_DRAG_PX) return;
        activate();
      }
      place();
      rearrange();
    };

    const onTouchMove = (move: TouchEvent) => {
      if (s.active && move.cancelable) move.preventDefault();
    };

    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== s.pointerId) return;
      finish(up.type === "pointerup");
    };

    function finish(commit: boolean) {
      s.cleanup();
      session.current = null;
      if (!s.active) return;
      setOrder(null);
      setGhostBox(null);
      const before = latest.current.photos.map((photo) => photo.key);
      const changed = commit && s.order.some((value, index) => value !== before[index]);
      if (changed) {
        latest.current.onReorder(s.order);
        setMessage(`Photo moved to position ${s.order.indexOf(key) + 1} of ${s.order.length}.`);
        focusKey.current = key;
      } else {
        setMessage("Photo put back.");
      }
      // The click that follows a drag must not also set the cover.
      setTimeout(() => {
        suppressClick.current = false;
      }, 60);
    }

    s.cleanup = () => {
      if (s.timer) clearTimeout(s.timer);
      cancelAnimationFrame(s.raf);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("touchmove", onTouchMove);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    // Registered now, not when the hold ends, so the browser knows from the first touch that scrolling may be cancelled.
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    if (touch) s.timer = setTimeout(activate, TOUCH_HOLD_MS);
    session.current = s;
  }

  function setCover(key: number) {
    const keys = photos.map((photo) => photo.key);
    const from = keys.indexOf(key);
    if (from <= 0) return;
    onReorder(moveToFront(keys, from));
    setMessage(`Photo ${from + 1} is now the cover.`);
  }

  function onTileKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, key: number) {
    if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const keys = photos.map((photo) => photo.key);
    const from = keys.indexOf(key);
    const to = from + step;
    if (from < 0 || to < 0 || to >= keys.length) return;
    onReorder(moveIndex(keys, from, to));
    focusKey.current = key;
    setMessage(`Photo moved to position ${to + 1} of ${keys.length}.`);
  }

  return (
    <>
      <ul ref={list} className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="Selected photos">
        {shown.map((photo, index) => {
          const cover = index === 0;
          const lifted = ghostBox?.key === photo.key;
          return (
            <li
              key={photo.key}
              data-photo-key={photo.key}
              data-testid="photo-item"
              data-cover={cover ? "true" : undefined}
              className={cn(
                "group relative aspect-square select-none overflow-hidden rounded-lg bg-card [-webkit-touch-callout:none]",
                cover && "ring-2 ring-accent-text ring-offset-2 ring-offset-background",
                lifted && "opacity-40",
              )}
            >
              <button
                type="button"
                data-photo-tile
                disabled={disabled}
                aria-describedby={hintId}
                aria-label={cover ? `Photo ${index + 1} of ${shown.length}, the cover` : `Photo ${index + 1} of ${shown.length}, set as cover`}
                onPointerDown={(event) => begin(event, photo.key)}
                onContextMenu={(event) => event.preventDefault()}
                onClick={() => {
                  if (suppressClick.current) return;
                  setCover(photo.key);
                }}
                onKeyDown={(event) => onTileKeyDown(event, photo.key)}
                className={cn(
                  "absolute inset-0 block h-full w-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-text",
                  disabled ? "cursor-default" : "cursor-grab active:cursor-grabbing",
                )}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={photo.preview} alt="" draggable={false} className="pointer-events-none h-full w-full object-cover" />
              </button>

              {cover ? (
                <span className="pointer-events-none absolute left-1.5 top-1.5 flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-fg shadow">
                  <Check aria-hidden="true" className="h-3 w-3" strokeWidth={3} /> Cover
                </span>
              ) : (
                <span className="pointer-events-none absolute left-1.5 top-1.5 rounded-full bg-black/70 px-2 py-0.5 text-[11px] font-medium tabular-nums text-white">{index + 1}</span>
              )}

              {!cover && !disabled && !ghostBox ? (
                <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                  <span className="rounded-full bg-black/75 px-2.5 py-1 text-xs font-medium text-white">Set as cover</span>
                </span>
              ) : null}

              {photo.state === "failed" ? (
                <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-danger-soft/80 text-danger">
                  <TriangleAlert aria-label="Upload failed" className="h-6 w-6" />
                </span>
              ) : null}
              {photo.state === "uploading" || photo.state === "done" ? (
                <span className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/40">
                  <span className="block h-full bg-accent transition-[width]" style={{ width: `${Math.round((photo.state === "done" ? 1 : photo.progress) * 100)}%` }} />
                </span>
              ) : null}

              {!disabled ? (
                <>
                  <button
                    type="button"
                    onClick={() => onRemove(photo.key)}
                    aria-label={`Remove photo ${index + 1}`}
                    className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black"
                  >
                    <X aria-hidden="true" className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onPreview(photo.key)}
                    aria-label={`Preview photo ${index + 1}`}
                    className="absolute bottom-1 right-1 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black"
                  >
                    <Maximize2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </>
              ) : null}
            </li>
          );
        })}
        {children}
      </ul>

      <p id={hintId} className="sr-only">
        Click to make this photo the cover. Drag to reorder, or hold Shift and press an arrow key to move it.
      </p>
      <p className="sr-only" role="status" aria-live="polite">{message}</p>

      {ghostBox ? (
        <div
          ref={ghost}
          aria-hidden="true"
          data-testid="photo-drag-ghost"
          className="pointer-events-none fixed left-0 top-0 z-50 overflow-hidden rounded-lg shadow-2xl ring-2 ring-accent-text"
          style={{ width: ghostBox.width, height: ghostBox.height, transform: `translate(${ghostBox.x}px, ${ghostBox.y}px) scale(1.05)` }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={byKey.get(ghostBox.key)?.preview} alt="" draggable={false} className="h-full w-full object-cover" />
        </div>
      ) : null}
    </>
  );
}
