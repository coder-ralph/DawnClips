import "server-only";
import { cache } from "react";
import { assertOwner } from "@/lib/admin/auth";
import { mergeActivity, type ActivityItem } from "@/lib/admin/activity-merge";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

export type ActivityResult = { ok: true; items: ActivityItem[] } | { ok: false };

const PER_SOURCE = 8;
const SHOWN = 8;

type OwnerRow = { username: string } | { username: string }[] | null;
const nameOf = (row: OwnerRow) => (Array.isArray(row) ? row[0]?.username : row?.username) ?? null;

/**
 * The latest registrations, published videos and published photo posts, straight from their own tables (each already
 * has a created_at), merged by time. There is no separate activity log to keep in step: nothing can drift, and nothing is
 * invented. Private content is listed without a link, and no titles are shown.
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
        .select("id, kind, visibility, created_at, profiles(username)")
        .eq("status", "published")
        .order("created_at", { ascending: false })
        .limit(PER_SOURCE * 2),
    ]);
    if (users.error || content.error) return { ok: false };
    return {
      ok: true,
      items: mergeActivity(
        (users.data ?? []).map((row) => ({ id: String(row.id), username: String(row.username), at: String(row.created_at) })),
        (content.data ?? []).map((row) => ({
          id: String(row.id),
          kind: row.kind === "photo" ? ("photo" as const) : ("video" as const),
          visibility: String(row.visibility),
          username: nameOf(row.profiles as OwnerRow),
          at: String(row.created_at),
        })),
        SHOWN,
      ),
    };
  } catch {
    return { ok: false };
  }
});
