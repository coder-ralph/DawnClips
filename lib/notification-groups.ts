/**
 * The Notifications page groups its rows by when they happened, like the Instagram inbox: Today, Last 7 days, Last 30
 * days, Earlier. Pure functions (no server or browser APIs), so the boundaries can be tested exactly.
 */

export type NotificationGroupKey = "today" | "week" | "month" | "earlier";

export type NotificationGroup<T> = { key: NotificationGroupKey; label: string; items: T[] };

/** Newest bucket first. A bucket with no rows is never returned, so the page never shows an empty header. */
const BUCKETS: Array<{ key: NotificationGroupKey; label: string }> = [
  { key: "today", label: "Today" },
  { key: "week", label: "Last 7 days" },
  { key: "month", label: "Last 30 days" },
  { key: "earlier", label: "Earlier" },
];

const DAY_MS = 86_400_000;

/** Whole calendar days from `date` to `now` in the viewer's own time zone (a daylight-saving change cannot skew it). */
function calendarDaysAgo(date: Date, now: Date) {
  const day = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  return Math.round((day(now) - day(date)) / DAY_MS);
}

/**
 * Which bucket a notification belongs to, by calendar day in the viewer's time zone:
 *   Today          the same calendar day as now (a time slightly in the future, from a clock that is off, counts too)
 *   Last 7 days    1 to 7 calendar days ago
 *   Last 30 days   8 to 30 calendar days ago
 *   Earlier        anything older, and a date that cannot be read
 */
export function notificationBucket(createdAt: string, now: Date = new Date()): NotificationGroupKey {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "earlier";
  const days = calendarDaysAgo(date, now);
  if (days <= 0) return "today";
  if (days <= 7) return "week";
  if (days <= 30) return "month";
  return "earlier";
}

/** The buckets in a fixed order, newest first. The rows inside a bucket keep the order they came in (newest first). */
export function groupNotificationsByTime<T extends { created_at: string }>(items: T[], now: Date = new Date()): NotificationGroup<T>[] {
  const byKey = new Map<NotificationGroupKey, T[]>();
  for (const item of items) {
    const key = notificationBucket(item.created_at, now);
    const bucket = byKey.get(key);
    if (bucket) bucket.push(item);
    else byKey.set(key, [item]);
  }
  return BUCKETS.flatMap(({ key, label }) => {
    const bucket = byKey.get(key);
    return bucket ? [{ key, label, items: bucket }] : [];
  });
}
