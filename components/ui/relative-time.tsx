"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeCard } from "@/lib/profile-preview";
import { isWithinTheHour, useClock } from "@/lib/use-clock";
import { formatAbsoluteTime, formatCompactRelativeTime, formatRelativeTime } from "@/lib/video";

const HOVER_DELAY_MS = 200;

let openTip: { id: string; close: () => void } | null = null;

function clippedByScrollParent(node: HTMLElement) {
  const rect = node.getBoundingClientRect();
  let parent = node.parentElement;
  while (parent && parent !== document.body) {
    const style = getComputedStyle(parent);
    const scrolls = style.overflowX === "auto" || style.overflowX === "scroll" || style.overflowY === "auto" || style.overflowY === "scroll";
    if (scrolls) {
      const box = parent.getBoundingClientRect();
      if (rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right) return true;
    }
    parent = parent.parentElement;
  }
  return false;
}

/**
 * Relative post time that keeps its current label, and reveals the full local date and time on hover,
 * keyboard focus, or tap. The popup is portaled so scroll containers and the viewer cannot clip it.
 */
export function RelativeTime({ value, compact = false }: { value: string; /** "9h" instead of "9h ago", for dense lists. The hover and tap tooltip is the same. */ compact?: boolean }) {
  // A label that can still change within the hour ("just now", "1m ago", "2m ago") keeps itself up to date.
  useClock(isWithinTheHour(value));
  const label = compact ? formatCompactRelativeTime(value) : formatRelativeTime(value);
  const absolute = formatAbsoluteTime(value);
  const tipId = useId();
  const anchor = useRef<HTMLTimeElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const fromTouch = useRef(false);
  const hovering = useRef(false);
  const focused = useRef(false);
  const focusedAt = useRef(0);
  const openRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);

  const close = useCallback(() => {
    window.clearTimeout(hoverTimer.current);
    openRef.current = false;
    setOpen(false);
    setPosition(null);
    if (openTip?.id === tipId) openTip = null;
  }, [tipId]);

  const hideIfIdle = useCallback(() => {
    if (hovering.current || focused.current) return;
    close();
  }, [close]);

  const show = useCallback(() => {
    if (!absolute) return;
    if (openTip && openTip.id !== tipId) openTip.close();
    openTip = { id: tipId, close };
    openRef.current = true;
    setOpen(true);
  }, [absolute, close, tipId]);

  useLayoutEffect(() => {
    if (!open || !anchor.current || !tip.current) return;
    const place = () => {
      if (!anchor.current || !tip.current) return;
      const trigger = anchor.current.getBoundingClientRect();
      const offscreen =
        trigger.bottom <= 0 ||
        trigger.top >= window.innerHeight ||
        trigger.right <= 0 ||
        trigger.left >= window.innerWidth ||
        clippedByScrollParent(anchor.current);
      if (offscreen) {
        close();
        return;
      }
      const size = tip.current.getBoundingClientRect();
      const next = placeCard(trigger, { width: size.width, height: size.height }, { width: window.innerWidth, height: window.innerHeight }, 6, 8);
      setPosition((current) => (current?.top === next.top && current.left === next.left ? current : { top: next.top, left: next.left }));
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, close]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (anchor.current?.contains(target)) return;
      close();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [open, close]);

  useEffect(
    () => () => {
      window.clearTimeout(hoverTimer.current);
      if (openTip?.id === tipId) openTip = null;
    },
    [tipId],
  );

  if (!label || !absolute) return null;

  return (
    <>
      <time
        ref={anchor}
        dateTime={value}
        tabIndex={0}
        suppressHydrationWarning
        aria-describedby={open ? tipId : undefined}
        className="rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-500"
        onPointerDown={(event) => {
          fromTouch.current = event.pointerType === "touch";
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === "touch" || fromTouch.current) return;
          hovering.current = true;
          window.clearTimeout(hoverTimer.current);
          hoverTimer.current = window.setTimeout(show, HOVER_DELAY_MS);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "touch" || fromTouch.current) return;
          hovering.current = false;
          window.clearTimeout(hoverTimer.current);
          hideIfIdle();
        }}
        onFocus={() => {
          focused.current = true;
          focusedAt.current = Date.now();
          show();
        }}
        onBlur={() => {
          focused.current = false;
          hideIfIdle();
        }}
        onClickCapture={(event) => {
          if (!fromTouch.current) return;
          event.preventDefault();
          event.stopPropagation();
          if (Date.now() - focusedAt.current < 400) return;
          if (openRef.current) close();
          else show();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
      >
        {label}
      </time>
      {open
        ? createPortal(
            <span
              ref={tip}
              id={tipId}
              role="tooltip"
              style={{ top: position?.top ?? -9999, left: position?.left ?? 0 }}
              className={`pointer-events-none fixed z-[70] max-w-[calc(100vw-1rem)] whitespace-nowrap rounded-md border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs text-zinc-100 shadow-md ${position ? "opacity-100" : "opacity-0"}`}
            >
              {absolute}
            </span>,
            document.body,
          )
        : null}
    </>
  );
}
