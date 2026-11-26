import "server-only";
import { cache } from "react";
import { assertOwner } from "@/lib/admin/auth";
import { logDbError } from "@/lib/db-log";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

export type Metric = { ok: true; value: number } | { ok: false };
export type OverviewStats = {
  /** False when the service-role key is not set, so nothing could be asked. */
  configured: boolean;
  users: Metric;
  clips: Metric;
  posts: Metric;
  comments: Metric;
};

const failed: Metric = { ok: false };

/**
 * The four counts on the Overview page, each asked of the database separately (a head request with an exact count: no
 * rows are transferred), so one failing count shows as an error on its own card and is never shown as 0.
 *   users     profiles whose account has not been fully deleted
 *   clips     published videos (any visibility), photo posts are counted apart
 *   posts     published photo posts (rows of `clips` with kind = 'photo')
 *   comments  comments that are not deleted
 * Runs once per request however many components ask. The service-role client is only created after the owner check.
 */
export const getOverviewStats = cache(async (): Promise<OverviewStats> => {
  await assertOwner();
  const admin = createAdminSupabaseClient();
  if (!admin) return { configured: false, users: failed, clips: failed, posts: failed, comments: failed };

  const count = async (query: PromiseLike<{ count: number | null; error: unknown }>): Promise<Metric> => {
    try {
      const { count: value, error } = await query;
      if (error) logDbError("[admin] count failed", error as { code?: string | null; message?: string | null });
      return error || typeof value !== "number" ? failed : { ok: true, value };
    } catch {
      return failed;
    }
  };
  const head = { count: "exact", head: true } as const;
  const [users, clips, posts, comments] = await Promise.all([
    count(admin.from("profiles").select("id", head).neq("deletion_status", "deleted")),
    count(admin.from("clips").select("id", head).eq("kind", "video").eq("status", "published")),
    count(admin.from("clips").select("id", head).eq("kind", "photo").eq("status", "published")),
    count(admin.from("comments").select("id", head).is("deleted_at", null)),
  ]);
  return { configured: true, users, clips, posts, comments };
});
