"use client";

import { useEffect, useRef } from "react";

/** How long a new comment keeps its mark after it has been on screen. */
export const FRESH_SEEN_MS = 8_000;
/** The longest a mark stays if the comment was never looked at (scrolled far away, tab in the background). */
export const FRESH_MAX_MS = 5 * 60_000;

/**
 * The yellow line beside a comment that appeared while the conversation was open. It goes away by itself once the
 * comment has been visible for a few seconds, so it marks "new since you looked" without ever becoming permanent.
 * `onDone` is called once, when the mark should be dropped.
 */
export function FreshBar({ onDone, className }: { onDone: () => void; className?: string }) {
  const node = useRef<HTMLSpanElement>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });

  useEffect(() => {
    const element = node.current;
    if (!element) return;
    let seen = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    const start = () => {
      if (timer === undefined && seen && !document.hidden) timer = setTimeout(() => done.current(), FRESH_SEEN_MS);
    };
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            ([entry]) => {
              seen = Boolean(entry?.isIntersecting);
              if (seen) start();
              else stop();
            },
            { threshold: 0.25 },
          );
    observer?.observe(element);
    const onVisibility = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", onVisibility);
    // Without IntersectionObserver there is no way to know it was seen, so the cap alone ends it.
    const cap = setTimeout(() => done.current(), FRESH_MAX_MS);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimeout(cap);
      stop();
    };
  }, []);

  return (
    <span ref={node} data-fresh-comment className={className}>
      <span className="sr-only">New comment</span>
    </span>
  );
}
