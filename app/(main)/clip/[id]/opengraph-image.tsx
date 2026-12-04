import { loadClip, loadClipPlayback } from "@/lib/clips";
import { clipCardSize, renderClipCard } from "@/lib/og/clip-card";
import { createPlaybackUrl, r2Configured } from "@/lib/r2";
import { clipStorageKeys } from "@/lib/video";

export const alt = "A DawnClips gameplay highlight";
export const size = clipCardSize;
export const contentType = "image/png";

export default async function ClipOpenGraphImage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const clip = await loadClip(id);
  // Only public clips get a card with their title and picture; anything else is the plain DawnClips image.
  if (!clip || clip.visibility !== "public") return renderClipCard(null);

  const isPost = clip.kind === "photo";
  // A post shows its cover (the first photo, already signed). A clip shows its poster: the playback poster first, then
  // the stored thumbnail_url, then a signed URL for the clip's own poster key, because the bucket is private and the
  // stored public URL may not be readable.
  const pictures = isPost
    ? [clip.cover?.url, clip.thumbnailUrl]
    : [
        async () => (await loadClipPlayback(id))?.poster ?? null,
        clip.thumbnailUrl,
        async () => {
          const poster = clipStorageKeys(clip.userId, clip.id)?.poster;
          return poster && r2Configured() ? (await createPlaybackUrl(poster)).url : null;
        },
      ];

  return renderClipCard({
    kind: isPost ? "post" : "clip",
    title: clip.title || (isPost ? "Photo post" : clip.title),
    displayName: clip.displayName,
    username: clip.username,
    avatarUrl: clip.avatarUrl,
    pictures,
    heroTags: clip.heroTags,
    duration: isPost ? null : clip.duration,
    imageCount: isPost ? Math.max(clip.mediaCount, clip.media?.length ?? 0) : 0,
    viewsCount: clip.viewsCount,
  });
}
