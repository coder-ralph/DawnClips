import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { cache } from "react";
import { R2_USAGE_TAG } from "@/config/admin";
import { assertOwner } from "@/lib/admin/auth";
import { summarizeListing, type BucketUsage } from "@/lib/admin/usage";
import { listObjectsPage, r2Configured } from "@/lib/r2";

export type R2Usage = BucketUsage & {
  /** When the bucket was listed (ISO). The figures are this old, they are not live. */
  computedAt: string;
};

export type R2UsageResult =
  | { state: "ok"; usage: R2Usage }
  | { state: "unconfigured" }
  | { state: "error"; message: string };

/**
 * Lists the whole bucket once and keeps the totals for an hour (or until the owner presses Refresh). Listing is a
 * Class A operation and takes one call per 1000 objects, so it must not run on every page view.
 *
 * Takes no arguments and reads no request data, so the one entry is shared; the owner check happens in the (uncached)
 * caller below. A failure throws, and a thrown error is not cached, so the next view tries again.
 */
async function listBucketUsage(): Promise<R2Usage> {
  "use cache";
  cacheLife({ stale: 60, revalidate: 3600, expire: 86400 });
  cacheTag(R2_USAGE_TAG);
  const usage = await summarizeListing(listObjectsPage);
  return { ...usage, computedAt: new Date().toISOString() };
}

export const getR2Usage = cache(async (): Promise<R2UsageResult> => {
  await assertOwner();
  if (!r2Configured()) return { state: "unconfigured" };
  try {
    return { state: "ok", usage: await listBucketUsage() };
  } catch (error) {
    // Only the kind of failure is shown, never credentials or the raw response.
    const name = error && typeof error === "object" && "name" in error ? String(error.name) : "Error";
    console.error("[admin] R2 listing failed:", name);
    return { state: "error", message: name === "AccessDenied" ? "The R2 token is not allowed to list objects." : "R2 could not be listed." };
  }
});
