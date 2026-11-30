import "server-only";
import { logDbError } from "@/lib/db-log";
import { deliverPendingPush } from "@/lib/push";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

/**
 * Tells the people named in a post's description, once the post is published. The database reads the saved text itself
 * (never text sent by the browser), skips the author, anyone who cannot open the post, blocked and deleted accounts, and
 * tells each person once however often they are named. Called after the response (the post is already published), so a
 * failure here is logged and never turns a published post into an error.
 */
export async function announcePostMentions(postId: string) {
  const admin = createAdminSupabaseClient();
  if (!admin) return;
  const { error } = await admin.rpc("record_mentions", { kind: "clip", target: postId });
  if (error) {
    logDbError("Mention notifications failed: record_mentions", error);
    return;
  }
  await deliverPendingPush();
}
