/**
 * "Hide comment" is a personal choice kept on this device: a hidden comment shows "This comment was hidden" to the person
 * who hid it, and nobody else sees any change. The ids are kept per account in the browser, so signing in as someone else
 * on the same browser starts with nothing hidden. Storage can be missing or refuse writes (private windows, blocked site
 * data); then hiding still works until the page is closed.
 */

export const HIDDEN_COMMENTS_LIMIT = 500;

const keyFor = (userId: string) => `dawnclips:hidden-comments:${userId}`;

type Store = Pick<Storage, "getItem" | "setItem">;

/** Reads a saved list, ignoring anything that is not a list of short strings. */
export function parseHidden(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 64).slice(-HIDDEN_COMMENTS_LIMIT);
  } catch {
    return [];
  }
}

/** Adds or removes one id. The oldest ids go first once the list is full, so storage stays small. */
export function withHidden(list: readonly string[], id: string, hidden: boolean): string[] {
  const rest = list.filter((item) => item !== id);
  return hidden ? [...rest, id].slice(-HIDDEN_COMMENTS_LIMIT) : rest;
}

export function readHidden(store: Store | null, userId: string): string[] {
  try {
    return parseHidden(store?.getItem(keyFor(userId)) ?? null);
  } catch {
    return [];
  }
}

export function writeHidden(store: Store | null, userId: string, list: readonly string[]) {
  try {
    store?.setItem(keyFor(userId), JSON.stringify(list));
  } catch {
    // The choice still applies for this visit.
  }
}

/** The browser's storage, or null where reading it throws or it does not exist (server render, blocked site data). */
export function browserStorage(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
