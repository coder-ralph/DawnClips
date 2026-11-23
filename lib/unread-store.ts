"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * The unread-notifications badge lives in the sidebar and the bottom bar, which the server renders once with the count
 * it had at that moment. Reading a notification happens in a different part of the page, so without a shared place the
 * badge kept the old number until a full reload. This is that place: a tiny client store both bars read from and the
 * notification list writes to.
 *
 * `seed` is the server's count the current value was based on. When the server hands over a different count (a new
 * render with fresh data) the store starts again from it; until then local changes (reading one, reading all) win.
 */
type State = { seed: number | null; value: number };

let state: State = { seed: null, value: 0 };
const listeners = new Set<() => void>();

function set(next: State) {
  if (next.seed === state.seed && next.value === state.value) return;
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Starts the store from the server's count unless it already is based on that exact count. */
export function syncUnread(server: number) {
  const value = Math.max(0, Math.trunc(server) || 0);
  if (state.seed === value) return;
  set({ seed: value, value });
}

export function getUnread() {
  return state.value;
}

export function setUnread(value: number) {
  set({ ...state, value: Math.max(0, Math.trunc(value) || 0) });
}

/** One notification was read. Never goes below zero. */
export function decrementUnread(by = 1) {
  set({ ...state, value: Math.max(0, state.value - by) });
}

export function clearUnread() {
  set({ ...state, value: 0 });
}

/** Test helper: forget everything, as a fresh page load would. */
export function resetUnread() {
  state = { seed: null, value: 0 };
  for (const listener of listeners) listener();
}

/** The badge number. `server` is the count the server rendered; before the store has seen it, that is what shows. */
export function useUnreadCount(server: number) {
  useEffect(() => {
    syncUnread(server);
  }, [server]);
  return useSyncExternalStore(
    subscribe,
    () => (state.seed === null || state.seed !== Math.max(0, Math.trunc(server) || 0) ? server : state.value),
    () => server,
  );
}
