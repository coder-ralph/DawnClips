import { clipPath } from "@/lib/routes";

/**
 * The Comments tab of a profile: turning the database rows into plain items, filtering them, and grouping them by when
 * they were written. Pure functions (no server or browser APIs), so the rules can be tested exactly.
 */

export type CommentFilter = "all" | "clip" | "post";

export type MediaCover = { id: string; width: number; height: number; mime_type: string };

/** A comment as the tab shows it. `thumbnailUrl` is added on the server (photo covers are private and signed per viewer). */
export type ProfileComment = {
  id: string;
  /** The post or clip the comment is on (its thumbnail falls back to the video's own first frame, which is looked up by this id). */
  clipId: string;
  kind: "video" | "photo";
  /** Where "Jump to thread" and "Open full thread" go: the post or clip, at its comments. */
  href: string;
  title: string;
  body: string;
  createdAt: string;
  likes: number;
  replies: number;
  owner: { username: string; displayName: string };
  description: string;
  clipCreatedAt: string;
  thumbnailUrl: string | null;
};

/** A parsed row before its thumbnail is signed. */
export type ParsedComment = Omit<ProfileComment, "thumbnailUrl"> & {
  clipUserId: string;
  videoThumbnailUrl: string | null;
  cover: MediaCover | null;
};

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function count(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function cover(value: unknown): MediaCover | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.mime_type !== "string") return null;
  return { id: row.id, width: count(row.width), height: count(row.height), mime_type: row.mime_type };
}

/** Rows from `profile_activity(..., 'comments')`. A row without an id, post or date is skipped rather than shown broken. */
export function parseProfileComments(rows: unknown): ParsedComment[] {
  if (!Array.isArray(rows)) return [];
  const parsed: ParsedComment[] = [];
  for (const entry of rows) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const id = text(row.id);
    const clipId = text(row.clip_id);
    const createdAt = text(row.created_at);
    if (!id || !clipId || Number.isNaN(new Date(createdAt).getTime())) continue;
    const kind = row.kind === "photo" ? "photo" : "video";
    parsed.push({
      id,
      clipId,
      kind,
      href: clipPath({ id: clipId, kind }, "#comments"),
      title: text(row.title),
      body: text(row.content),
      createdAt,
      likes: count(row.likes_count),
      replies: count(row.replies_count),
      owner: { username: text(row.clip_username), displayName: text(row.clip_display_name) },
      description: text(row.clip_description),
      clipCreatedAt: text(row.clip_created_at),
      clipUserId: text(row.clip_user_id),
      videoThumbnailUrl: kind === "video" && typeof row.thumbnail_url === "string" && row.thumbnail_url ? row.thumbnail_url : null,
      cover: kind === "photo" ? cover(row.cover) : null,
    });
  }
  return parsed;
}

export function commentCounts(items: Array<{ kind: "video" | "photo" }>) {
  const clips = items.filter((item) => item.kind === "video").length;
  return { all: items.length, clip: clips, post: items.length - clips };
}

export function filterComments<T extends { kind: "video" | "photo" }>(items: T[], filter: CommentFilter) {
  if (filter === "all") return items;
  return items.filter((item) => (filter === "clip" ? item.kind === "video" : item.kind === "photo"));
}

export type CommentGroup<T> = { key: string; label: string; items: T[] };

const DAY_MS = 86_400_000;

/** Whole calendar days from `date` to `now` in the viewer's own time zone (a daylight-saving change cannot skew it). */
function calendarDaysAgo(date: Date, now: Date) {
  const day = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  return Math.round((day(now) - day(date)) / DAY_MS);
}

const monthYear = new Intl.DateTimeFormat("en", { month: "long", year: "numeric" });

/**
 * Where a comment goes when the list is grouped by time. Calendar days in the viewer's time zone:
 *   Today         the same calendar day as now
 *   This week     1 to 7 calendar days ago
 *   This month    earlier in the current calendar month, and more than 7 days ago
 *   November 2026 an earlier month of the current year
 *   2025          an earlier year
 * A comment dated in the future (a clock that is slightly off) counts as Today.
 */
export function commentGroup(createdAt: string, now: Date = new Date()): { key: string; label: string; order: number } {
  const date = new Date(createdAt);
  const days = calendarDaysAgo(date, now);
  if (days <= 0) return { key: "today", label: "Today", order: 3e6 };
  if (days <= 7) return { key: "week", label: "This week", order: 2e6 };
  const sameYear = date.getFullYear() === now.getFullYear();
  if (sameYear && date.getMonth() === now.getMonth()) return { key: "month", label: "This month", order: 1e6 };
  if (sameYear) return { key: `month-${date.getFullYear()}-${date.getMonth()}`, label: monthYear.format(date), order: 1e5 + date.getMonth() };
  return { key: `year-${date.getFullYear()}`, label: String(date.getFullYear()), order: date.getFullYear() };
}

/** Newest group first, and the items inside each group keep the order they came in (newest first). */
export function groupCommentsByTime<T extends { createdAt: string }>(items: T[], now: Date = new Date()): CommentGroup<T>[] {
  const groups = new Map<string, CommentGroup<T> & { order: number }>();
  for (const item of items) {
    const { key, label, order } = commentGroup(item.createdAt, now);
    const group = groups.get(key) ?? { key, label, order, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.order - a.order).map(({ key, label, items: grouped }) => ({ key, label, items: grouped }));
}

/** "Commented on “Title”", or "Commented on a photo post" when a post has no title. */
export function commentTarget(item: { title: string; kind: "video" | "photo" }) {
  const title = item.title.trim();
  return title ? { quoted: true, text: title } : { quoted: false, text: item.kind === "photo" ? "a photo post" : "a clip" };
}

export function pluralCount(value: number, one: string, many: string) {
  return `${value} ${value === 1 ? one : many}`;
}
