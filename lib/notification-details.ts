import "server-only";
import { logDbError } from "@/lib/db-log";
import { type CommentRow, type Notice, snippetForNotice } from "@/lib/notification-details-core";
import { signPostCover } from "@/lib/post-media";
import { ensureCurrentProfile } from "@/lib/profile";
import { r2Configured } from "@/lib/r2";
import { callSocial } from "@/lib/social";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/** What `list_notifications` returns: the Notice without the extras this file adds. */
type RawNotice = Omit<Notice, "thumbnail_url" | "snippet" | "following">;

type ClipRow = { id: string; kind: string | null; thumbnail_url: string | null; user_id: string };
type CoverRow = { id: string; post_id: string; position: number; mime_type: string; width: number; height: number };

const unique = (values: Array<string | null | undefined>) => [...new Set(values.filter((value): value is string => Boolean(value)))];

/**
 * Adds a thumbnail, a comment snippet and the follow state to the rows of `list_notifications`.
 *
 * Nothing here widens what the viewer can see. Posts, comments and follows are read with the viewer's own token, so row
 * level security applies: a private post, a hidden comment or a blocked person simply has no thumbnail or snippet. The
 * one privileged read is a photo post's cover (the table is closed to signed-in users), and it is made only for posts
 * the viewer's own query just returned. Every step is best effort: when one fails the rows come back without that
 * extra and the page still works.
 */
export async function withNotificationDetails(rows: RawNotice[]): Promise<Notice[]> {
  if (rows.length === 0) return [];
  const supabase = createServerSupabaseClient();
  if (!supabase) return rows;

  const clipIds = unique(rows.filter((row) => row.type !== "follow").map((row) => row.reference_id));
  const commentIds = unique(rows.filter((row) => row.type === "comment_like" || row.type === "mention_comment").map((row) => row.comment_id));
  const threadRows = rows.filter((row) => (row.type === "comment" || row.type === "reply") && row.reference_id && row.actor_id);
  const followerIds = unique(rows.filter((row) => row.type === "follow").map((row) => row.actor_id));

  const [clips, byId, threads, following] = await Promise.all([
    clipIds.length
      ? supabase.from("clips").select("id, kind, thumbnail_url, user_id").in("id", clipIds).eq("status", "published")
      : null,
    commentIds.length
      ? supabase.from("comments").select("id, clip_id, user_id, parent_id, content, created_at").in("id", commentIds).is("deleted_at", null)
      : null,
    threadRows.length
      ? supabase
          .from("comments")
          .select("id, clip_id, user_id, parent_id, content, created_at")
          .in("clip_id", unique(threadRows.map((row) => row.reference_id)))
          .in("user_id", unique(threadRows.map((row) => row.actor_id)))
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(200)
      : null,
    followerIds.length ? followsOf(followerIds) : null,
  ]);

  for (const [label, result] of [["Notification clips", clips], ["Notification comments", byId], ["Notification threads", threads]] as const) {
    if (result?.error) logDbError(`${label} lookup failed`, result.error);
  }

  const clipRows = (clips?.data ?? []) as ClipRow[];
  const comments = [...((byId?.data ?? []) as CommentRow[]), ...((threads?.data ?? []) as CommentRow[])];
  const covers = await photoCovers(clipRows.filter((clip) => clip.kind === "photo"));
  const clipById = new Map(clipRows.map((clip) => [clip.id, clip]));

  return rows.map((row) => {
    const clip = row.type !== "follow" && row.reference_id ? clipById.get(row.reference_id) : undefined;
    const thumbnail = clip ? (clip.kind === "photo" ? (covers.get(clip.id) ?? null) : clip.thumbnail_url) : null;
    return {
      ...row,
      thumbnail_url: thumbnail,
      snippet: snippetForNotice(row, comments),
      following: row.type === "follow" ? (following ? following.has(row.actor_id ?? "") : null) : null,
    };
  });
}

/** The people, among `ids`, that the viewer follows. Null when it could not be read (the button then shows the plain state). */
async function followsOf(ids: string[]): Promise<Set<string> | null> {
  const supabase = createServerSupabaseClient();
  if (!supabase) return null;
  const me = await ensureCurrentProfile();
  if (me.status !== "ready") return null;
  const { data, error } = await supabase.from("follows").select("following_id").eq("follower_id", me.profile.id).in("following_id", ids);
  if (error) {
    logDbError("Notification follow state lookup failed", error);
    return null;
  }
  return new Set((data ?? []).map((row: { following_id: string }) => row.following_id));
}

/** Signed cover addresses for the photo posts the viewer can see, by post id. Empty when photo storage is not set up. */
async function photoCovers(posts: ClipRow[]): Promise<Map<string, string>> {
  const covers = new Map<string, string>();
  if (posts.length === 0 || !r2Configured()) return covers;
  const admin = createAdminSupabaseClient();
  if (!admin) return covers;
  const { data, error } = await admin
    .from("post_media")
    .select("id, post_id, position, mime_type, width, height")
    .in("post_id", posts.map((post) => post.id))
    .order("position", { ascending: true });
  if (error) {
    logDbError("Notification cover lookup failed", error);
    return covers;
  }
  const owners = new Map(posts.map((post) => [post.id, post.user_id]));
  const first = new Map<string, CoverRow>();
  for (const row of (data ?? []) as CoverRow[]) if (!first.has(row.post_id)) first.set(row.post_id, row);
  await Promise.all(
    [...first.values()].map(async (cover) => {
      const owner = owners.get(cover.post_id);
      const signed = owner ? await signPostCover(owner, cover.post_id, cover) : null;
      if (signed) covers.set(cover.post_id, signed.url);
    }),
  );
  return covers;
}

/** The viewer's notifications with their extras. The page and the refresh route both read through this, so a reload keeps the pictures. */
export async function listNotificationsWithDetails() {
  const result = await callSocial<RawNotice[]>("list_notifications", { page_limit: 30 });
  if (!result.ok) return result;
  try {
    return { ok: true as const, data: await withNotificationDetails(Array.isArray(result.data) ? result.data : []) };
  } catch (error) {
    // The extras are decoration: if reading them throws, the plain list is still the right answer.
    console.error(`Notification details failed: ${error instanceof Error ? error.message : "unknown error"}`);
    return { ok: true as const, data: (Array.isArray(result.data) ? result.data : []) as Notice[] };
  }
}
