import { getClipState } from "@/lib/clip-state";
import type { ClipMoment, PostImage } from "@/types/clips";

/**
 * What the post viewer can show before the server has answered: the clip the person just clicked on is already on their
 * screen (its picture, author and caption), so the viewer opens on those instead of an empty frame and a spinner. The
 * entries live in this tab's memory only; nothing is stored or sent anywhere.
 */
export type ViewerSeed = {
  id: string;
  kind: "video" | "photo";
  title: string;
  description?: string;
  displayName?: string;
  username?: string;
  avatarUrl?: string | null;
  /** The poster of a video, or the first image of a photo post. */
  imageUrl: string | null;
  /** The first image of a photo post, with its id and size, so the viewer can keep using the exact URL already loaded. */
  cover?: PostImage | null;
  mediaCount?: number;
  createdAt?: string;
  heroTags?: string[];
  /** Timestamp tags of a video, when the list that was clicked had them. */
  moments?: ClipMoment[];
  likesCount?: number;
  commentsCount?: number;
  viewsCount?: number;
  liked?: boolean;
  bookmarked?: boolean;
  /**
   * The seed holds the whole caption (description, tags and counts), as a feed card does. A seed made from a "More clips"
   * row only knows the title, author and views: the viewer then keeps quiet placeholders for the rest.
   */
  complete: boolean;
};

type SeedInput = {
  id: string;
  kind?: string | null;
  title?: string;
  description?: string;
  displayName?: string;
  username?: string;
  avatarUrl?: string | null;
  thumbnailUrl?: string | null;
  cover?: PostImage | null;
  mediaCount?: number;
  createdAt?: string;
  heroTags?: string[];
  moments?: ClipMoment[];
  likesCount?: number;
  commentsCount?: number;
  viewsCount?: number;
  liked?: boolean;
  bookmarked?: boolean;
};

const maxEntries = 60;
const store = new Map<string, ViewerSeed>();

export function seedViewer(input: SeedInput) {
  const photo = input.kind === "photo";
  // The numbers this tab knows are newer than the props a card was built from (a like or comment made in the viewer).
  const known = getClipState(input.id);
  const seed: ViewerSeed = {
    id: input.id,
    kind: photo ? "photo" : "video",
    title: input.title ?? "",
    description: input.description,
    displayName: input.displayName,
    username: input.username,
    avatarUrl: input.avatarUrl,
    imageUrl: (photo ? input.cover?.url : null) ?? input.thumbnailUrl ?? null,
    cover: photo ? input.cover ?? null : null,
    mediaCount: input.mediaCount,
    createdAt: input.createdAt,
    heroTags: input.heroTags,
    moments: input.moments,
    likesCount: known?.likesCount ?? input.likesCount,
    commentsCount: known?.commentsCount ?? input.commentsCount,
    viewsCount: input.viewsCount,
    liked: known?.liked ?? input.liked,
    bookmarked: input.bookmarked,
    complete: typeof input.description === "string" && Array.isArray(input.heroTags) && typeof input.likesCount === "number" && typeof input.commentsCount === "number",
  };
  store.delete(input.id);
  store.set(input.id, seed);
  if (store.size > maxEntries) {
    const oldest = store.keys().next().value;
    if (oldest) store.delete(oldest);
  }
}

export function getViewerSeed(id: string | null | undefined) {
  return id ? store.get(id) ?? null : null;
}

/** The clip id in /clip/<id> or /post/<id>, or null for any other address. */
export function viewerIdFromPath(pathname: string | null | undefined) {
  return pathname?.match(/^\/(?:clip|post)\/([0-9a-f-]{36})(?:[/?#]|$)/i)?.[1] ?? null;
}

/**
 * Whether a signed (R2) image URL still has time left, read from the URL itself (X-Amz-Date + X-Amz-Expires). A URL
 * without those parameters does not expire. A URL that is about to stop working is not reused for a viewer that may
 * stay open.
 */
export function signedUrlUsable(url: string, marginMs = 5 * 60_000) {
  try {
    const params = new URL(url, "https://placeholder.invalid").searchParams;
    const date = params.get("X-Amz-Date");
    const seconds = Number(params.get("X-Amz-Expires"));
    if (!date) return true;
    const match = date.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    if (!match || !Number.isFinite(seconds)) return false;
    const signedAt = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
    return signedAt + seconds * 1000 - Date.now() > marginMs;
  } catch {
    return false;
  }
}

/** The viewer's own images, but with the first one keeping the URL the feed already loaded (it is in the browser cache). */
export function withLoadedCover(images: PostImage[], seed: Pick<ViewerSeed, "cover"> | null) {
  const cover = seed?.cover;
  if (!cover || images[0]?.id !== cover.id || !signedUrlUsable(cover.url)) return images;
  return [{ ...images[0], url: cover.url }, ...images.slice(1)];
}
