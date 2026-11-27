"use client";

import { useEffect, useState } from "react";

/**
 * How long media may take before a spinner appears. On a fast connection a video starts or a picture shows well inside
 * this time, so nothing flashes; on a slow one the person is told that something is on its way.
 */
export const SPINNER_DELAY_MS = 500;

/**
 * True once `active` has stayed true for `delay` ms without interruption, false as soon as it ends.
 * `stillPending` is asked when the delay runs out, for things the browser may already have finished without telling us
 * (a cached picture whose load event came before this component was ready).
 */
export function useDelayedFlag(active: boolean, delay: number = SPINNER_DELAY_MS, stillPending?: () => boolean) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      if (!stillPending || stillPending()) setShown(true);
    }, delay);
    return () => {
      window.clearTimeout(timer);
      setShown(false);
    };
    // `stillPending` is a fresh closure on every render; only a change of `active` or `delay` restarts the wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, delay]);
  return active && shown;
}
