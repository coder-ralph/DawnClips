/**
 * When the player reports a view (phase 28). A view is one legitimate playback session, not one play request:
 *  - it is reported once the video has really played for a few seconds, not when it merely starts (a feed that autoplays
 *    through clips while someone scrolls must not count every card it flashes past);
 *  - it is reported once per session: a loop, a pause and resume, or a seek is the same session. A session ends when the
 *    video ends, scrolls out of the active spot or the page is hidden (the player resets its flag there);
 *  - the same clip is not reported again by this browser within a minute, so the feed card turning into the viewer, the
 *    viewer turning into the mini player, a remount and a refresh-and-play do not send a second request.
 * The database makes the final decision (one clip length between views per viewer, and caps), so this only keeps honest
 * traffic and duplicate requests off the server.
 */

/** Real playback needed before a view is reported. */
export const VIEW_MIN_PLAY_MS = 3000;
/** The same clip is not reported again by this browser sooner than this (the database waits longer for longer clips). */
export const VIEW_REPORT_COOLDOWN_MS = 60_000;

const reportedAt = new Map<string, number>();
const MAX_TRACKED = 200;

export type ViewDecision = "wait" | "skip" | "send";

/**
 * "wait": not enough playback yet, ask again later. "send": report it now. "skip": this session is already covered by a
 * recent report, do not send, and do not ask again for this session.
 */
export function claimView(clipId: string, playedMs: number, durationSeconds: number | null | undefined, now = Date.now()): ViewDecision {
  // A clip shorter than the minimum counts when most of it has played.
  const shortClip = durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds * 800 : Infinity;
  if (playedMs < Math.min(VIEW_MIN_PLAY_MS, shortClip)) return "wait";
  const last = reportedAt.get(clipId);
  if (last !== undefined && now - last < VIEW_REPORT_COOLDOWN_MS) return "skip";
  reportedAt.delete(clipId);
  reportedAt.set(clipId, now);
  if (reportedAt.size > MAX_TRACKED) {
    const oldest = reportedAt.keys().next().value;
    if (oldest !== undefined) reportedAt.delete(oldest);
  }
  return "send";
}

/** Sends the report. keepalive lets it finish when the page is being left. */
export function sendView(clipId: string) {
  void fetch(`/api/clips/${clipId}/view`, { method: "POST", keepalive: true }).catch(() => undefined);
}

/** For tests. */
export function resetViewSessions() {
  reportedAt.clear();
}
