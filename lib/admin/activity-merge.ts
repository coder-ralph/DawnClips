import { clipPath } from "@/lib/routes";

/** Turning rows from three tables into one feed, newest first. Pure. */
export type ActivityKind = "user" | "clip" | "post";
export type ActivityItem = {
  key: string;
  kind: ActivityKind;
  /** "New user registered", "New clip uploaded", "Photo post published". */
  title: string;
  username: string | null;
  at: string;
  /** Where the record lives, or null when the owner could not open it (private content). */
  href: string | null;
};

export const activityTitles: Record<ActivityKind, string> = {
  user: "New user registered",
  clip: "New clip uploaded",
  post: "Photo post published",
};

export function mergeActivity(
  users: Array<{ id: string; username: string; at: string }>,
  content: Array<{ id: string; kind: "video" | "photo"; visibility: string; username: string | null; at: string }>,
  limit: number,
): ActivityItem[] {
  const items: ActivityItem[] = [
    ...users.map<ActivityItem>((row) => ({
      key: `user:${row.id}`,
      kind: "user",
      title: activityTitles.user,
      username: row.username,
      at: row.at,
      href: `/profile/${row.username}`,
    })),
    ...content.map<ActivityItem>((row) => {
      const kind: ActivityKind = row.kind === "photo" ? "post" : "clip";
      return {
        key: `${kind}:${row.id}`,
        kind,
        title: activityTitles[kind],
        username: row.username,
        at: row.at,
        href: row.visibility === "private" ? null : clipPath({ id: row.id, kind: row.kind }),
      };
    }),
  ];
  return items
    .filter((item) => !Number.isNaN(Date.parse(item.at)))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.key.localeCompare(b.key))
    .slice(0, limit);
}
