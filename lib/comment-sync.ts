import { threadReplies, threadRootId } from "@/lib/comment-tree";

/**
 * Merging a fresh list from the server into the comments already on screen, without redrawing what did not change and
 * without undoing what the person is doing right now.
 */
type Row = {
  id: string;
  parent_id: string | null;
  content: string | null;
  created_at: string;
  edited_at?: string | null;
  /** Whole seconds into the clip for a timed comment; null or missing for an ordinary one. */
  clip_seconds?: number | null;
  deleted: boolean;
  is_own: boolean;
  likes_count: number;
  liked: boolean;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  media?: { id: string } | null;
};

export const isTemporaryId = (id: string) => id.startsWith("temp-");

/** The fields a person can see change. Signed image addresses are left out on purpose: every response signs them anew. */
function same(a: Row, b: Row) {
  return (
    a.parent_id === b.parent_id &&
    a.content === b.content &&
    (a.edited_at ?? null) === (b.edited_at ?? null) &&
    (a.clip_seconds ?? null) === (b.clip_seconds ?? null) &&
    a.deleted === b.deleted &&
    a.is_own === b.is_own &&
    a.likes_count === b.likes_count &&
    a.liked === b.liked &&
    a.username === b.username &&
    a.display_name === b.display_name &&
    (a.avatar_url ?? null) === (b.avatar_url ?? null) &&
    (a.media?.id ?? null) === (b.media?.id ?? null)
  );
}

export type MergeResult<T> = {
  /** The list to show. The very same array as `local` when nothing a person can see has changed. */
  comments: T[];
  /** Comments that were not on screen before (posted elsewhere, or on another device of this account). */
  added: T[];
  /** Comments that are no longer on the server (deleted, or no longer visible to this viewer). */
  removed: T[];
};

/**
 * `server` is the list the server just sent (already cleaned of deleted comments). `local` is what is on screen.
 *   - A comment still being posted from this device (temporary id) stays, after the server's comments.
 *   - A comment that is being deleted from this device is not brought back.
 *   - A comment whose like is being sent keeps the like state shown, since the server may not have seen it yet.
 *   - An image keeps the signed address it already has, so a refresh never reloads a picture.
 */
export function mergeServerComments<T extends Row>(
  local: T[],
  server: T[],
  busy: { likes?: ReadonlySet<string>; deletes?: ReadonlySet<string> } = {},
): MergeResult<T> {
  const before = new Map(local.map((item) => [item.id, item]));
  const incoming = new Set(server.map((item) => item.id));
  const merged: T[] = [];
  const added: T[] = [];

  for (const item of server) {
    if (busy.deletes?.has(item.id)) continue;
    const known = before.get(item.id);
    if (!known) {
      merged.push(item);
      added.push(item);
      continue;
    }
    let next: T = { ...item, media: item.media && known.media?.id === item.media.id ? known.media : item.media };
    if (busy.likes?.has(item.id)) next = { ...next, liked: known.liked, likes_count: known.likes_count };
    merged.push(same(known, next) ? known : next);
  }

  const removed = local.filter((item) => !isTemporaryId(item.id) && !incoming.has(item.id));
  const pending = local.filter((item) => isTemporaryId(item.id));
  const next = [...merged, ...pending];

  const unchanged = added.length === 0 && removed.length === 0 && next.length === local.length && next.every((item, index) => item === local[index]);
  return { comments: unchanged ? local : next, added, removed };
}

/**
 * Replies that arrive under a conversation the person has already opened all the way are shown right away (as when they
 * post one themselves). Under a conversation that is still folded, or only partly opened, they only add to the count on
 * the button. `shown` is how many replies are open under each top-level comment.
 */
export function revealAfterSync<T extends Pick<Row, "id" | "parent_id" | "created_at">>(
  shown: Record<string, number>,
  before: T[],
  after: T[],
  added: T[],
): Record<string, number> {
  let next = shown;
  for (const item of added) {
    if (!item.parent_id) continue;
    const root = threadRootId(after, item.id);
    if (!root || root === item.id) continue;
    const had = threadReplies(before, root).length;
    const open = next[root] ?? 0;
    if (had > 0 && open >= had && open !== Infinity) next = { ...next, [root]: Infinity };
  }
  return next;
}
