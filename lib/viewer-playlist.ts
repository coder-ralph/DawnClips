"use client";

import { useSyncExternalStore } from "react";

/**
 * Previous / next video in the viewer. Both work like YouTube's:
 *
 *   Previous  the clip watched just before this one in this viewing session.
 *   Next      the clip after this one in the session if the person went back, otherwise the first of the "More clips"
 *             list that has not been watched yet.
 *
 * "More clips" is the other way to move on: picking a clip from it adds that clip to the session, so Previous brings
 * the person back. The session lives in this tab's memory only and starts over whenever a clip is opened from anywhere
 * but this viewer (a feed card, a link, a reload), so Previous never leads to something unrelated.
 */
export type PlaylistEntry = {
  id: string;
  title: string;
  thumbnailUrl?: string | null;
  username?: string;
  displayName?: string;
  avatarUrl?: string | null;
  createdAt?: string;
  viewsCount?: number;
};

export type PlaylistState = {
  /** Clips watched in this session, oldest first. */
  trail: PlaylistEntry[];
  /** Index of the clip on screen in `trail` (-1 before the first clip is shown). */
  position: number;
  /** The clip the viewer is about to open (set when a button or a "More clips" link is used). Anything else starts over. */
  expected: string | null;
};

export const emptyPlaylist: PlaylistState = { trail: [], position: -1, expected: null };
export const MAX_TRAIL = 50;

/** A clip is now on screen. Continues the session when the viewer itself moved here, otherwise starts a new one. */
export function enter(state: PlaylistState, entry: PlaylistEntry): PlaylistState {
  if (state.trail[state.position]?.id === entry.id) return state.expected === null ? state : { ...state, expected: null };
  if (state.expected === entry.id && state.position >= 0) {
    const kept = [...state.trail.slice(0, state.position + 1), entry];
    const trail = kept.slice(-MAX_TRAIL);
    return { trail, position: trail.length - 1, expected: null };
  }
  return { trail: [entry], position: 0, expected: null };
}

/** Marks which clip the viewer is about to open. */
export const expect = (state: PlaylistState, id: string): PlaylistState => (state.expected === id ? state : { ...state, expected: id });

export type UpNext = { forId: string; items: PlaylistEntry[] };

/** What Previous and Next lead to from the clip `currentId` (none when that clip is not the one the session is on). */
export function neighbours(state: PlaylistState, upNext: UpNext | null, currentId: string) {
  const here = state.trail[state.position]?.id === currentId;
  const previous = here ? state.trail[state.position - 1] ?? null : null;
  const forward = here ? state.trail[state.position + 1] ?? null : null;
  if (forward) return { previous, next: forward, nextIsForward: true };
  const seen = new Set(here ? state.trail.map((entry) => entry.id) : [currentId]);
  seen.add(currentId);
  const fresh = upNext && upNext.forId === currentId ? upNext.items.find((item) => !seen.has(item.id)) ?? null : null;
  return { previous, next: fresh, nextIsForward: false };
}

/**
 * The clips that follow `currentId`, in the order Next would take them: the ones already ahead in the session, then the
 * "More clips" that have not been watched yet. The mini player takes this list with it when the viewer is minimized (the
 * viewer's own list goes away with it) so a video that ends can move on, like the Next arrow does.
 */
export function upcomingClips(state: PlaylistState, upNext: UpNext | null, currentId: string, limit = 20): PlaylistEntry[] {
  const here = state.trail[state.position]?.id === currentId;
  const forward = here ? state.trail.slice(state.position + 1) : [];
  const seen = new Set<string>([currentId, ...(here ? state.trail.map((entry) => entry.id) : [])]);
  const fresh = upNext && upNext.forId === currentId ? upNext.items.filter((item) => !seen.has(item.id)) : [];
  return [...forward, ...fresh].slice(0, limit);
}

/** The session after moving to `target`: back or forward through the trail, or on to a clip that is not in it yet. */
export function moveTo(state: PlaylistState, target: PlaylistEntry): PlaylistState {
  const at = state.trail.findIndex((entry) => entry.id === target.id);
  if (at >= 0 && (at === state.position - 1 || at === state.position + 1)) return { ...state, position: at, expected: target.id };
  return expect(state, target.id);
}

type Store = { state: PlaylistState; upNext: UpNext | null };

const serverStore: Store = { state: emptyPlaylist, upNext: null };
let store: Store = serverStore;
const listeners = new Set<() => void>();

function commit(next: Store) {
  if (next.state === store.state && next.upNext === store.upNext) return;
  store = next;
  for (const listener of listeners) listener();
}

export const getPlaylistStore = () => store;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The viewer shows this clip. */
export function enterViewer(entry: PlaylistEntry) {
  commit({ ...store, state: enter(store.state, entry) });
}

/** The "More clips" list of the clip on screen. */
export function registerUpNext(forId: string, items: PlaylistEntry[]) {
  commit({ ...store, upNext: { forId, items } });
}

export function clearUpNext(forId: string) {
  if (store.upNext?.forId === forId) commit({ ...store, upNext: null });
}

/** A link in the viewer is about to open this clip (a "More clips" row): keep the session going. */
export function expectViewer(id: string) {
  commit({ ...store, state: expect(store.state, id) });
}

/** Moves the session one step and returns the clip to open, or null when there is nowhere to go. */
export function step(direction: "previous" | "next", currentId: string): PlaylistEntry | null {
  const around = neighbours(store.state, store.upNext, currentId);
  const target = direction === "previous" ? around.previous : around.next;
  if (!target) return null;
  commit({ ...store, state: moveTo(store.state, target) });
  return target;
}

/** What follows the clip on screen (see upcomingClips). */
export const upcoming = (currentId: string) => upcomingClips(store.state, store.upNext, currentId);

/** The mini player moved on to this clip by itself: the session follows, so opening it again carries on from here. */
export function advanceTo(entry: PlaylistEntry) {
  commit({ ...store, state: enter(expect(store.state, entry.id), entry) });
}

/** Previous and Next for the clip on screen; updates when the "More clips" list arrives or the session moves. */
export function usePlaylist(currentId: string) {
  const current = useSyncExternalStore(subscribe, getPlaylistStore, () => serverStore);
  const around = neighbours(current.state, current.upNext, currentId);
  return { hasPrevious: around.previous !== null, hasNext: around.next !== null };
}
