/**
 * What the Notifications page shows on top of the rows `list_notifications` returns: a picture of the post, a short
 * piece of the comment, and whether you already follow the person. This file holds the shape and the rules that can be
 * tested without a database; `lib/notification-details.ts` does the reading.
 */

export type NoticeType = "like" | "comment" | "reply" | "follow" | "comment_like" | "mention_post" | "mention_comment";

export type Notice = {
  id: string;
  type: NoticeType;
  /** The clip or photo post for every type except follow; for follow, the follower. */
  reference_id: string | null;
  /** For comment_like and mention_comment: the comment that was liked or that mentions you. */
  comment_id?: string | null;
  /** For every type except follow: whether the clip is a video or a photo post. */
  clip_kind?: "video" | "photo" | null;
  is_read: boolean;
  created_at: string;
  /** Who did it. Needed for the Follow back button. */
  actor_id?: string | null;
  username: string | null;
  display_name: string | null;
  avatar_url?: string | null;
  /** The post's poster or cover, when the viewer may see it. Photo covers are signed per request, so this is not a stable address. */
  thumbnail_url?: string | null;
  /** A short piece of the comment the notification is about. */
  snippet?: string | null;
  /** Follow notifications only: whether the viewer already follows the person. */
  following?: boolean | null;
};

/** Enough of the row to find its comment. */
export type NoticeKey = Pick<Notice, "id" | "type" | "reference_id" | "comment_id" | "created_at" | "actor_id">;

export type CommentRow = { id: string; clip_id: string; user_id: string; parent_id: string | null; content: string; created_at: string };

export const SNIPPET_MAX = 140;

/**
 * The text of a comment as one short line: whitespace collapsed, cut at SNIPPET_MAX characters with an ellipsis, and
 * null when nothing is left (a comment that is only a picture has no text to show).
 */
export function toSnippet(content: unknown): string | null {
  if (typeof content !== "string") return null;
  const text = content.replace(/\s+/g, " ").trim();
  if (!text) return null;
  const chars = Array.from(text);
  return chars.length <= SNIPPET_MAX ? text : `${chars.slice(0, SNIPPET_MAX - 1).join("").trimEnd()}…`;
}

/** A comment is written just before its notification is; this much slack keeps the two clocks from missing each other. */
const MATCH_SLACK_MS = 5_000;

/**
 * The comment a notification is about.
 *  - comment_like and mention_comment point at the comment itself (`comment_id`).
 *  - comment and reply do not store the comment. They are matched to the newest live comment by that person on that post
 *    (a reply for `reply`, a top-level comment for `comment`) written at or before the notification. The text is for
 *    display only, so an unmatched row simply has no snippet.
 * Any other type has no comment.
 */
export function snippetForNotice(notice: NoticeKey, comments: CommentRow[]): string | null {
  if (notice.type === "comment_like" || notice.type === "mention_comment") {
    const row = notice.comment_id ? comments.find((comment) => comment.id === notice.comment_id) : undefined;
    return row ? toSnippet(row.content) : null;
  }
  if (notice.type !== "comment" && notice.type !== "reply") return null;
  if (!notice.reference_id || !notice.actor_id) return null;
  const limit = new Date(notice.created_at).getTime() + MATCH_SLACK_MS;
  if (Number.isNaN(limit)) return null;
  let best: CommentRow | null = null;
  let bestTime = -Infinity;
  for (const comment of comments) {
    if (comment.clip_id !== notice.reference_id || comment.user_id !== notice.actor_id) continue;
    if ((notice.type === "reply") !== (comment.parent_id !== null)) continue;
    const time = new Date(comment.created_at).getTime();
    if (Number.isNaN(time) || time > limit || time <= bestTime) continue;
    best = comment;
    bestTime = time;
  }
  return best ? toSnippet(best.content) : null;
}
