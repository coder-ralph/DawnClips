/**
 * Timing rules for keeping a page in step with the database while it is open. Pure values and helpers, so they can be
 * tested without a browser or a socket (the socket itself lives in `use-live-sync.ts`).
 *
 * The socket only says "something changed"; the page then asks the server again through the same API it used to load.
 * Supabase does not promise that every message is delivered, so a slow refresh runs in the background as a safety net,
 * and a faster one takes over when the socket is not connected.
 */

/** Refresh interval while the socket is connected: only a safety net (a missed message, or a deletion, which is not pushed). */
export const LIVE_POLL_MS = 60_000;
/** Refresh interval while the socket is not connected (not set up yet, offline, rejected): this is then the only way in. */
export const FALLBACK_POLL_MS = 15_000;
/** A tab hidden for this long closes its socket, so a forgotten tab does not hold a connection. It reconnects on return. */
export const HIDDEN_GRACE_MS = 60_000;
/** A burst of changes (mark all as read touches every row) is answered with one refresh. */
export const SIGNAL_DEBOUNCE_MS = 300;
/** The session token is short-lived, so the socket is given a fresh one before the old one runs out. */
export const TOKEN_REFRESH_MS = 40_000;

export function pollInterval(connected: boolean) {
  return connected ? LIVE_POLL_MS : FALLBACK_POLL_MS;
}

/** Whether a Supabase channel status means the socket is delivering changes. */
export function isConnected(status: string) {
  return status === "SUBSCRIBED";
}

export type LiveReason = "realtime" | "poll" | "resume";

/** What a page wants to hear about: one table, one kind of change, and the row filter that narrows it. */
export type LiveChange = {
  table: "comments" | "notifications";
  event: "INSERT" | "UPDATE";
  filter: string;
};

/** Runs `run` once, `ms` after the last call, however many calls came in between. */
export function createCoalescer(run: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    push() {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        run();
      }, ms);
    },
    cancel() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * Decides whether a refresh that was started at `startedAt` may be applied. Anything the person did on this device
 * while it was running (or is still doing) is newer than what the server answered, so applying the answer would
 * undo it for a moment.
 */
export function isStaleRefresh(startedAt: number, lastLocalChangeAt: number, localChangesRunning: number) {
  return localChangesRunning > 0 || startedAt <= lastLocalChangeAt;
}

/**
 * Remembers what this device is changing right now, so a refresh can be judged with `isStaleRefresh`. `begin` is called
 * when a change starts and returns the function to call when it ends.
 */
export function createMutationTracker() {
  let lastAt = 0;
  let running = 0;
  return {
    begin() {
      running += 1;
      lastAt = Date.now();
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        running = Math.max(0, running - 1);
        lastAt = Date.now();
      };
    },
    /** True when an answer for a refresh started at `startedAt` must not be applied. */
    isStale(startedAt: number) {
      return isStaleRefresh(startedAt, lastAt, running);
    },
    reset() {
      lastAt = 0;
      running = 0;
    },
  };
}
