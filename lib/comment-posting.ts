/** Longest clip a timestamp can point into (24 hours), matching the database check on comments.clip_seconds. */
export const MAX_CLIP_SECONDS = 86400;

/** "0:05", "12:07", "1:02:03": the time shown in a comment's amber badge. */
export function formatClipTime(seconds: number) {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const two = (value: number) => value.toString().padStart(2, "0");
  return hours > 0 ? `${hours}:${two(minutes)}:${two(rest)}` : `${minutes}:${two(rest)}`;
}

/** A timestamp from the player or the server as whole seconds, or null when there is none (an ordinary comment). */
export function normalizeClipSeconds(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.min(Math.floor(value), MAX_CLIP_SECONDS);
}

/** What is put in the reply box when Reply is pressed: the author's @name and a space, so the person can start typing. */
export function replyPrefill(username: string) {
  return username ? `@${username} ` : "";
}

/** True when the text already begins with that person's @name (so the name is not shown a second time in front of it). */
export function startsWithMention(content: string | null | undefined, username: string) {
  if (!content || !username) return false;
  const text = content.trimStart().toLowerCase();
  const name = `@${username.toLowerCase()}`;
  return text.startsWith(name) && !/[a-z0-9_]/.test(text.charAt(name.length));
}

/** Where a comment is in its trip to the server: `posting` while the request runs, `failed` after it did not go through. */
export type PostStatus = "posting" | "failed";

/**
 * The same list with one comment's status (and failure note) changed. Other comments are the very same objects.
 * `refused` marks a failure that sending again cannot fix: the text names someone who does not allow @mentions from this
 * person, so the comment offers Edit (the text goes back into the box) instead of Retry.
 */
export function withPostStatus<T extends { id: string; post_status?: PostStatus; post_error?: string; post_refused?: boolean }>(
  list: T[],
  id: string,
  status: PostStatus | undefined,
  error?: string,
  refused?: boolean,
): T[] {
  return list.map((item) => {
    if (item.id !== id) return item;
    const { post_status: _status, post_error: _error, post_refused: _refused, ...rest } = item;
    void _status;
    void _error;
    void _refused;
    return { ...rest, ...(status ? { post_status: status } : {}), ...(error ? { post_error: error } : {}), ...(refused ? { post_refused: true } : {}) } as T;
  });
}

/**
 * The count to show once the server has saved a comment. The server's total does not include comments that are still
 * on their way from this device (each already added to the count when it was posted), so those are added back.
 */
export function countAfterSave(serverTotal: number, stillPosting: number) {
  return Math.max(0, serverTotal) + Math.max(0, stillPosting);
}
