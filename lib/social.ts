import "server-only";
import { after } from "next/server";
import { logDbError } from "@/lib/db-log";
import { mentionDeniedMessage, parseDeniedMentions } from "@/lib/mention-policy";
import { deliverPendingPush } from "@/lib/push";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/** A failed action as the API answers it. `code` and `handles` are set when the text names someone who does not allow @mentions. */
export type SocialFailure = { status: number; error: string; code?: "mention_not_allowed"; handles?: string[] };

export function socialError(error: { message?: string } | null): SocialFailure {
  const message = error?.message ?? "";
  // Phase 29: a database limit (SQLSTATE PT429, message "rate limited") answers 429 like the routes' own limits.
  if (message.includes("rate limited")) return { status: 429, error: "Too many actions. Wait a moment and try again." };
  const denied = parseDeniedMentions(message);
  if (denied) return { status: 422, error: mentionDeniedMessage(denied), code: "mention_not_allowed", handles: denied };
  if (message.includes("self follow")) return { status: 409, error: "You cannot follow yourself." };
  if (message.includes("self report")) return { status: 409, error: "You cannot report your own post, comment or profile." };
  if (message.includes("report target")) return { status: 404, error: "That is no longer available to report." };
  if (message.includes("invalid report")) return { status: 400, error: "Check the report details and try again." };
  if (message.includes("self action")) return { status: 409, error: "You cannot do that to yourself." };
  if (message.includes("invalid control") || message.includes("invalid kind")) return { status: 400, error: "Invalid request." };
  if (message.includes("invalid media")) return { status: 400, error: "That image could not be attached. Add it again." };
  if (message.includes("invalid comment")) return { status: 400, error: "Comment must be 1–500 characters." };
  if (message.includes("edit window")) return { status: 403, error: "The 15-minute edit window has closed." };
  if (message.includes("invalid clip")) return { status: 400, error: "Check the clip details and try again." };
  if (message.includes("unauthorized")) return { status: 401, error: "Unauthorized" };
  if (message.includes("not allowed")) return { status: 403, error: "You cannot do that." };
  return { status: 500, error: "Could not update that." };
}

/** The actions that can create a notification. After one succeeds, anything waiting is delivered as a browser notification. */
const notifyingActions = new Set(["set_like", "set_follow", "add_comment", "add_comment_at", "add_comment_with_media", "add_comment_with_media_at", "set_comment_like", "edit_comment", "edit_clip"]);

export async function callSocial<T>(name: string, args: Record<string, unknown>) {
  const supabase = createServerSupabaseClient();
  if (!supabase) return { ok: false as const, status: 503, error: "Supabase is not configured." } as { ok: false } & SocialFailure;
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    // Name, code and message only (no arguments), so a failing RPC can be diagnosed from the server log.
    logDbError(`Social action failed: ${name}`, error);
    const mapped = socialError(error);
    return { ok: false as const, ...mapped } as { ok: false } & SocialFailure;
  }
  if (notifyingActions.has(name)) after(deliverPendingPush);
  return { ok: true as const, data: data as T };
}

export async function unreadCount() {
  const supabase = createServerSupabaseClient();
  if (!supabase) return 0;
  const { data, error } = await supabase.rpc("unread_notification_count");
  if (error || typeof data !== "number") return 0;
  return data;
}

/** The JSON body for a failed action: the message, plus which @mentions were refused so the page can say so. */
export function failureBody(failure: SocialFailure) {
  return failure.code ? { error: failure.error, code: failure.code, handles: failure.handles } : { error: failure.error };
}
