import { useCallback, useSyncExternalStore } from "react";

/**
 * What this tab knows about a clip's like and comment numbers, shared by everything on screen that shows them.
 *
 * Why it exists: a feed card gets its numbers from props once, and the clip viewer (which opens on top of the feed, or
 * as its own page) loads its own copy from the server. With Cache Components the page behind a viewer is kept mounted
 * and hidden, so the card kept showing the numbers it had at load, however the viewer changed them. One small store
 * per tab fixes that: the like button, the comment section and the viewer write what they learn (an optimistic click,
 * the server's answer, a fresh load) and every card, viewer and seed reads it.
 *
 * It holds only what the server told this tab, or what this person just did. A clip nobody touched has no entry, so its
 * card keeps showing its props. Nothing here is stored or sent anywhere; a reload starts from the server again.
 */
export type ClipStatePatch = { liked?: boolean; likesCount?: number; commentsCount?: number };
export type ClipStateSource = "local" | "server";

const maxEntries = 500;
const fields = ["liked", "likesCount", "commentsCount"] as const;
const entries = new Map<string, ClipStatePatch>();
const listeners = new Map<string, Set<() => void>>();
// Likes whose request is still running. An older answer from the server (a viewer that finished loading a moment ago) must
// not undo a click that has not been answered yet.
const likesInFlight = new Set<string>();

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

export function getClipState(id: string): ClipStatePatch | undefined {
  return entries.get(id);
}

/**
 * Records new numbers for a clip and tells whoever shows them. Returns whether anything changed.
 * `server` patches (what a fresh load said) never overwrite the like of a clip whose like request is still running.
 */
export function publishClipState(id: string, patch: ClipStatePatch, source: ClipStateSource = "local"): boolean {
  const skipLike = source === "server" && likesInFlight.has(id);
  const next: ClipStatePatch = {};
  if (typeof patch.liked === "boolean" && !skipLike) next.liked = patch.liked;
  if (isCount(patch.likesCount) && !skipLike) next.likesCount = patch.likesCount;
  if (isCount(patch.commentsCount)) next.commentsCount = patch.commentsCount;

  const current = entries.get(id);
  const merged = { ...current, ...next };
  if (current ? fields.every((key) => current[key] === merged[key]) : Object.keys(next).length === 0) return false;

  // The newest entry goes last. Entries something is still showing are never dropped to make room.
  entries.delete(id);
  entries.set(id, merged);
  if (entries.size > maxEntries) {
    for (const key of entries.keys()) {
      if (entries.size <= maxEntries) break;
      if (key !== id && !listeners.get(key)?.size && !likesInFlight.has(key)) entries.delete(key);
    }
  }
  listeners.get(id)?.forEach((listener) => listener());
  return true;
}

/**
 * A fresh answer from the server for a clip (a viewer that just loaded it, a comment list that just counted).
 * It is recorded when this tab already has an entry for the clip, or when it differs from what the person was looking at
 * (`known`: the numbers the card showed when it was clicked). Otherwise nothing changed and nothing is stored, so clips
 * nobody touched keep following their own props.
 */
export function publishServerClipState(id: string, patch: ClipStatePatch, known?: ClipStatePatch | null) {
  // A number the card did not show at all (undefined) counts as different, so it is still recorded.
  if (!entries.has(id) && known && fields.every((key) => patch[key] === undefined || known[key] === patch[key])) return false;
  return publishClipState(id, patch, "server");
}

/** The feed just loaded a list from the server: bring the clips this tab already has an entry for up to date. */
export function refreshClipStates(clips: Array<{ id: string } & ClipStatePatch>) {
  for (const clip of clips) {
    if (entries.has(clip.id)) publishClipState(clip.id, { liked: clip.liked, likesCount: clip.likesCount, commentsCount: clip.commentsCount }, "server");
  }
}

export function beginLike(id: string) {
  likesInFlight.add(id);
}
export function endLike(id: string) {
  likesInFlight.delete(id);
}
export function isLikeInFlight(id: string) {
  return likesInFlight.has(id);
}

export function subscribeClipState(id: string, listener: () => void) {
  let set = listeners.get(id);
  if (!set) listeners.set(id, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0 && listeners.get(id) === set) listeners.delete(id);
  };
}

function useEntry(id: string) {
  const onChange = useCallback((listener: () => void) => subscribeClipState(id, listener), [id]);
  return useSyncExternalStore(
    onChange,
    () => entries.get(id),
    () => undefined,
  );
}

/** The like state and count to show: what this tab has learned, else the props the component was given. */
export function useClipLike(id: string, liked: boolean, count: number) {
  const entry = useEntry(id);
  return { liked: entry?.liked ?? liked, count: entry?.likesCount ?? count };
}

/** The comment count to show: what this tab has learned, else the props the component was given. */
export function useClipComments(id: string, count: number) {
  return useEntry(id)?.commentsCount ?? count;
}

/** For tests: forget everything. */
export function resetClipState() {
  entries.clear();
  listeners.clear();
  likesInFlight.clear();
}
