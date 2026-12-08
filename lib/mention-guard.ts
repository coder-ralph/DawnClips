import "server-only";
import { logDbError } from "@/lib/db-log";
import { mentionDeniedMessage } from "@/lib/mention-policy";
import type { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * For a post's description, which is saved when the upload starts (before the post is published): answers 422 when the
 * text names someone who does not allow @mentions from this person, and null when it can go ahead. The rule itself is
 * in the database (public.denied_mentions, signed-in only); if that cannot be asked (the phase 27 SQL has not been run
 * yet) the upload goes ahead, and the publish step still never notifies or records a person who does not allow it.
 */
export async function refusedMentions(supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>, text: string): Promise<Response | null> {
  if (!text.includes("@")) return null;
  const { data, error } = await supabase.rpc("denied_mentions", { body: text });
  if (error) {
    logDbError("Mention check failed: denied_mentions", error);
    return null;
  }
  const handles = Array.isArray(data) ? (data as string[]) : [];
  if (handles.length === 0) return null;
  return Response.json({ error: mentionDeniedMessage(handles), code: "mention_not_allowed", handles }, { status: 422 });
}
