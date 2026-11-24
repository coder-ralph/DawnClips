type TreeComment = { id: string; parent_id: string | null; created_at: string; deleted?: boolean };

/** Ids of a comment and every reply beneath it, however deep. */
export function subtreeIds(comments: TreeComment[], rootId: string) {
  const children = new Map<string, string[]>();
  for (const item of comments) {
    if (!item.parent_id) continue;
    const siblings = children.get(item.parent_id);
    if (siblings) siblings.push(item.id);
    else children.set(item.parent_id, [item.id]);
  }
  const seen = new Set<string>();
  const queue = [rootId];
  while (queue.length > 0) {
    const id = queue.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(children.get(id) ?? []));
  }
  return seen;
}

/** Splits the list into what stays and what goes when a comment is deleted (the comment and all of its replies). */
export function removeSubtree<T extends TreeComment>(comments: T[], rootId: string) {
  const doomed = subtreeIds(comments, rootId);
  return {
    remaining: comments.filter((item) => !doomed.has(item.id)),
    removed: comments.filter((item) => doomed.has(item.id)),
  };
}

/** Puts removed comments back after a failed delete, in their original order, without touching anything else. */
export function restoreComments<T extends TreeComment>(current: T[], removed: T[]) {
  const present = new Set(current.map((item) => item.id));
  const merged = [...current, ...removed.filter((item) => !present.has(item.id))];
  return merged.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

/** Drops anything the server marks as deleted, together with its replies, so no placeholder is ever shown. */
export function visibleComments<T extends TreeComment>(comments: T[]) {
  const hidden = new Set<string>();
  for (const item of comments) {
    if (item.deleted) for (const id of subtreeIds(comments, item.id)) hidden.add(id);
  }
  return comments.filter((item) => !hidden.has(item.id));
}

/** Replies are shown this many at a time. */
export const REPLY_PAGE_SIZE = 10;

function byTime<T extends TreeComment>(a: T, b: T) {
  const x = Date.parse(a.created_at);
  const y = Date.parse(b.created_at);
  const difference = (Number.isNaN(x) ? 0 : x) - (Number.isNaN(y) ? 0 : y);
  // The same moment (a batch inserted together) keeps one fixed order, so a list never shuffles between loads.
  return difference !== 0 ? difference : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Every reply beneath a comment, at any depth, as one flat list, oldest first. A reply to a reply is in the same list
 * (its @name tells whom it answers), so one list holds a whole conversation and the order never depends on how the
 * replies were nested or when anyone opened them.
 */
export function threadReplies<T extends TreeComment>(comments: T[], rootId: string): T[] {
  const inside = subtreeIds(comments, rootId);
  inside.delete(rootId);
  return comments.filter((item) => inside.has(item.id)).sort(byTime);
}

/** The top-level comment a comment belongs to (the comment itself when it is top-level), or null if it is not in the list. */
export function threadRootId(comments: TreeComment[], id: string): string | null {
  const byId = new Map(comments.map((item) => [item.id, item]));
  let current = byId.get(id);
  for (let steps = 0; current && steps <= comments.length; steps += 1) {
    if (!current.parent_id) return current.id;
    current = byId.get(current.parent_id);
  }
  return null;
}

/** The text of the button under a comment that has replies: "View 1 reply", "View 51 replies". */
export function replyToggleLabel(count: number) {
  return count === 1 ? "View 1 reply" : `View ${count.toLocaleString("en-US")} replies`;
}

/** How many replies to show after one more click: the next page, never more than there are. */
export function nextRevealCount(shown: number, total: number) {
  return Math.min(total, Math.max(0, shown) + REPLY_PAGE_SIZE);
}
