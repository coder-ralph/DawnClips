"use client";

import { useSyncExternalStore } from "react";

/**
 * A shared clock for labels like "just now" and "3m ago", which are only right for a moment. One timer for the whole
 * page, running only while something that is less than an hour old is on screen; everything older keeps its label.
 */
const TICK_MS = 10_000;
const HOUR_MS = 3_600_000;

let ticks = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (timer === undefined) {
    timer = setInterval(() => {
      ticks += 1;
      for (const notify of listeners) notify();
    }, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const never = () => () => undefined;

/** Whether a time (ISO string) is less than an hour ago, i.e. whether its label can still change from minute to minute. */
export function isWithinTheHour(value: string) {
  const then = new Date(value).getTime();
  return !Number.isNaN(then) && Date.now() - then < HOUR_MS;
}

/** Re-renders the component every few seconds while `active`. */
export function useClock(active: boolean) {
  return useSyncExternalStore(active ? subscribe : never, () => ticks, () => 0);
}
