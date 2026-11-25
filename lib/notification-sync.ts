import { createMutationTracker } from "@/lib/live-sync";

/**
 * Keeps the notification list and the unread badge in step across devices.
 *
 * Reading a notification is optimistic on the device where it happens. A refresh that was started before that (or is
 * answered while the request is still running) would show the old state for a moment, so local changes are recorded
 * here and such a refresh is dropped and tried again shortly.
 */
const tracker = createMutationTracker();

/** Call when this device starts changing notifications (reading one, reading all). Returns the function to call when it ends. */
export const beginLocalChange = () => tracker.begin();

/** True when an answer for a refresh started at `startedAt` must not be applied. */
export const refreshIsStale = (startedAt: number) => tracker.isStale(startedAt);

/** Test helper. */
export const resetNotificationSync = () => tracker.reset();

type Item = { id: string; is_read: boolean; created_at: string };

/**
 * The server's list, with one rule on top: a notification that is read stays read. Reading is one-way, so a stale
 * answer can never turn a read notification back into an unread one.
 */
export function mergeNotifications<T extends Item>(local: T[], server: T[]): T[] {
  const readHere = new Set(local.filter((item) => item.is_read).map((item) => item.id));
  const next = server.map((item) => (!item.is_read && readHere.has(item.id) ? { ...item, is_read: true } : item));
  const unchanged =
    next.length === local.length &&
    next.every((item, index) => {
      const old = local[index];
      return old && old.id === item.id && old.is_read === item.is_read;
    });
  return unchanged ? local : next;
}
