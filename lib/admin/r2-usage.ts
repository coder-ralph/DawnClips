import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { cache } from "react";
import { R2_USAGE_CACHE_SECONDS, R2_USAGE_TAG } from "@/config/admin";
import { assertOwner } from "@/lib/admin/auth";
import { storageMonitor } from "@/lib/admin/storage-monitor";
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
 * The fallback listing, used only while the settings table (supabase/schema-phase20.sql) has not been created yet: the
 * dashboard then keeps working the way it did before settings existed. Once the table is there, every figure comes from
 * the one stored measurement (see storage-monitor-core.ts) instead.
 *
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

/**
 * The stored measurement when it is recent enough (an hour, like the old cache), a new one when it is not, and null when
 * the settings table cannot be read so the caller falls back to the cached listing.
 */
async function storedUsage(): Promise<R2Usage | null> {
  let state;
  try {
    state = await storageMonitor.read();
  } catch {
    return null;
  }
  const age = state.snapshot ? Date.now() - Date.parse(state.snapshot.checkedAt) : Infinity;
  const snapshot = state.snapshot && age <= R2_USAGE_CACHE_SECONDS * 1000 ? state.snapshot : await storageMonitor.measure();
  return { ...snapshot.usage, computedAt: snapshot.checkedAt };
}

export const getR2Usage = cache(async (): Promise<R2UsageResult> => {
  await assertOwner();
  if (!r2Configured()) return { state: "unconfigured" };
  try {
    return { state: "ok", usage: (await storedUsage()) ?? (await listBucketUsage()) };
  } catch (error) {
    // Only the kind of failure is shown, never credentials or the raw response.
    const name = error && typeof error === "object" && "name" in error ? String(error.name) : "Error";
    console.error("[admin] R2 listing failed:", name);
    return { state: "error", message: name === "AccessDenied" ? "The R2 token is not allowed to list objects." : "R2 could not be listed." };
  }
});
