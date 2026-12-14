import "server-only";
import { buildClipPlayback, type AuthorizedClipRow } from "@/lib/clip-playback";
import { canEmbed } from "@/lib/embed-video";
import type { PictureSource } from "@/lib/og/thumbnail";
import { createPlaybackUrl, r2Configured } from "@/lib/r2";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { clipStorageKeys } from "@/lib/video";

export type EmbedSource = {
  /** Where the video file is right now: the public R2 URL, or a freshly signed URL for the private bucket. */
  videoUrl: string;
  /** Poster candidates, best first. */
  pictures: PictureSource[];
};

/**
 * What the Discord video endpoints may serve for a clip. Always asked as a signed-out visitor (never from the
 * caller's session), because these responses are cached by the CDN and by Discord and must not depend on who asks:
 * the owner opening their own private clip gets nothing here either. The rule itself is `canEmbed`.
 */
export async function loadEmbedSource(id: string): Promise<EmbedSource | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id) || !r2Configured()) return null;
  const admin = createAdminSupabaseClient();
  if (!admin) return null;
  const { data, error } = await admin.rpc("authorize_clip_playback", { target: id, clerk_user_id: null });
  if (error || !data || typeof data !== "object") return null;
  const row = data as AuthorizedClipRow & { kind?: string; thumbnail_url?: string | null };
  if (!canEmbed(row)) return null;

  const playback = await buildClipPlayback(row).catch(() => null);
  if (!playback) return null;
  return {
    videoUrl: playback.url,
    pictures: [
      playback.poster,
      row.thumbnail_url,
      async () => {
        const poster = clipStorageKeys(row.user_id, row.id)?.poster;
        return poster ? (await createPlaybackUrl(poster)).url : null;
      },
    ],
  };
}
