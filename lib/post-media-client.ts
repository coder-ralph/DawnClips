import { signedUrlUsable } from "@/lib/viewer-seed";
import type { PostImage } from "@/types/clips";

/**
 * All the images of a photo post, for a feed card that lets people flip through them without opening the post. A list
 * only carries the cover (signing every image of every post would make each page of the feed heavier for something most
 * people never open), so the rest are fetched when the card is about to scroll into view. The request goes through the
 * same authorisation as the post page (`/api/clips/[id]/media`), and the answers are kept for this tab.
 */
const maxEntries = 80;
const store = new Map<string, PostImage[]>();
const inflight = new Map<string, Promise<PostImage[] | null>>();

/** The images this tab already holds for a post, unless one of their signed URLs is about to expire. */
export function cachedPostMedia(postId: string) {
  const hit = store.get(postId);
  return hit && hit.every((image) => signedUrlUsable(image.url)) ? hit : null;
}

/** One shared request per post: the images, or null when they could not be fetched (the card keeps showing the cover). */
export function loadPostMedia(postId: string, fresh = false): Promise<PostImage[] | null> {
  if (!fresh) {
    const hit = cachedPostMedia(postId);
    if (hit) return Promise.resolve(hit);
  }
  const running = inflight.get(postId);
  if (running) return running;
  const request = (async () => {
    try {
      const response = await fetch(`/api/clips/${postId}/media`, fresh ? { cache: "no-store" } : undefined);
      if (!response.ok) return null;
      const body = (await response.json()) as { media?: PostImage[] };
      if (!Array.isArray(body.media) || body.media.length === 0) return null;
      store.delete(postId);
      store.set(postId, body.media);
      if (store.size > maxEntries) {
        const oldest = store.keys().next().value;
        if (oldest) store.delete(oldest);
      }
      return body.media;
    } catch {
      return null;
    } finally {
      inflight.delete(postId);
    }
  })();
  inflight.set(postId, request);
  return request;
}
