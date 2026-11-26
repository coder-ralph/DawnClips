import "server-only";
import { cache } from "react";
import { assertOwner } from "@/lib/admin/auth";
import { mergeActivity, type ActivityItem } from "@/lib/admin/activity-merge";
import { logDbError } from "@/lib/db-log";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

export type ActivityResult = { ok: true; items: ActivityItem[] } | { ok: false };

const PER_SOURCE = 8;
const SHOWN = 8;

/**
 * The latest registrations, published videos and published photo posts, straight from their own tables (each already
 * has a created_at), merged by time. There is no separate activity log to keep in step: nothing can drift, and nothing is
 * invented. Private content is listed without a link, and no titles are shown.
 *
 * The author's name is read with a second plain query instead of an embedded `profiles(username)` select. PostgREST
 * refuses an embed when it finds more than one way to join the two tables (clips.user_id, but also every table that
 * links a clip to a profile, such as likes or bookmarks), and that made this card show "Could not load" while the counts
 * above it worked. Failures are logged by code and message only, so a cause shows up in the server log.
 */
export const getRecentActivity = cache(async (): Promise<ActivityResult> => {
  await assertOwner();
  const admin = createAdminSupabaseClient();
  if (!admin) return { ok: false };
  try {
    const [users, content] = await Promise.all([
      admin.from("profiles").select("id, username, created_at").eq("deletion_status", "active").order("created_at", { ascending: false }).limit(PER_SOURCE),
      admin
        .from("clips")
        .select("id, kind, visibility, created_at, user_id")
        .eq("status", "published")
        .order("created_at", { ascending: false })
        .limit(PER_SOURCE * 2),
    ]);
    if (users.error || content.error) {
      logDbError("[admin] recent activity failed", (users.error ?? content.error)!);
      return { ok: false };
    }
    const rows = content.data ?? [];
    const authorIds = [...new Set(rows.map((row) => String(row.user_id)))];
    const names = new Map<string, string>();
    if (authorIds.length > 0) {
      const authors = await admin.from("profiles").select("id, username").in("id", authorIds);
      if (authors.error) {
        logDbError("[admin] recent activity authors failed", authors.error);
        return { ok: false };
      }
      for (const author of authors.data ?? []) names.set(String(author.id), String(author.username));
    }
    return {
      ok: true,
      items: mergeActivity(
        (users.data ?? []).map((row) => ({ id: String(row.id), username: String(row.username), at: String(row.created_at) })),
        rows.map((row) => ({
          id: String(row.id),
          kind: row.kind === "photo" ? ("photo" as const) : ("video" as const),
          visibility: String(row.visibility),
          username: names.get(String(row.user_id)) ?? null,
          at: String(row.created_at),
        })),
        SHOWN,
      ),
    };
  } catch (caught) {
    console.error("[admin] recent activity failed", caught instanceof Error ? caught.name : "unknown");
    return { ok: false };
  }
});
