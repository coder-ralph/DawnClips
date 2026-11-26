/**
 * Adding up what is in the storage bucket, from the pages of a listing. Pure: the caller supplies the function that
 * fetches one page, so pagination, the safety limits and the totals can be tested without a network.
 */
export type ListedObject = { key: string; size: number };
export type ListedPage = { objects: ListedObject[]; next: string | null };

/** The folders the app writes to (see lib/video.ts and lib/media.ts). Anything else is counted as "other". */
export const KNOWN_PREFIXES = ["clips", "posts", "comment-images"] as const;
export type PrefixName = (typeof KNOWN_PREFIXES)[number] | "other";

export type PrefixTotals = { objects: number; bytes: number };
export type BucketUsage = {
  totalBytes: number;
  objectCount: number;
  byPrefix: Record<PrefixName, PrefixTotals>;
  /** False when the listing stopped at a limit: the numbers are then a lower bound, not the total. */
  complete: boolean;
  pages: number;
};

export function prefixOf(key: string): PrefixName {
  const first = key.split("/", 1)[0] ?? "";
  return (KNOWN_PREFIXES as readonly string[]).includes(first) && key.includes("/") ? (first as PrefixName) : "other";
}

export const MAX_LISTING_PAGES = 500;
export const MAX_LISTING_MS = 25_000;

export async function summarizeListing(
  listPage: (token: string | null) => Promise<ListedPage>,
  limits: { maxPages?: number; maxMs?: number; now?: () => number } = {},
): Promise<BucketUsage> {
  const maxPages = limits.maxPages ?? MAX_LISTING_PAGES;
  const maxMs = limits.maxMs ?? MAX_LISTING_MS;
  const now = limits.now ?? Date.now;
  const started = now();
  const byPrefix: Record<PrefixName, PrefixTotals> = {
    clips: { objects: 0, bytes: 0 },
    posts: { objects: 0, bytes: 0 },
    "comment-images": { objects: 0, bytes: 0 },
    other: { objects: 0, bytes: 0 },
  };
  let totalBytes = 0;
  let objectCount = 0;
  let pages = 0;
  let token: string | null = null;
  let complete = false;

  while (pages < maxPages) {
    const page = await listPage(token);
    pages += 1;
    for (const object of page.objects) {
      const size = Number.isFinite(object.size) && object.size > 0 ? object.size : 0;
      const bucket = byPrefix[prefixOf(object.key)];
      bucket.objects += 1;
      bucket.bytes += size;
      objectCount += 1;
      totalBytes += size;
    }
    if (!page.next) {
      complete = true;
      break;
    }
    token = page.next;
    if (now() - started > maxMs) break;
  }
  return { totalBytes, objectCount, byPrefix, complete, pages };
}
