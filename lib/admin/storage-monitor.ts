import "server-only";
import { allowanceBytes } from "@/lib/admin/format";
import { parseOwnerId } from "@/lib/admin/owner";
import { createStorageMonitor } from "@/lib/admin/storage-monitor-core";
import { supabaseStorageStore } from "@/lib/admin/storage-store";
import type { AlertMessage } from "@/lib/admin/storage-settings";
import { sendPushToProfile } from "@/lib/push";
import { listObjectsPage } from "@/lib/r2";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

/** The default limit: the free allowance from R2_FREE_ALLOWANCE_GB (10 GB when it is not set). */
export const defaultLimitBytes = () => allowanceBytes(process.env.R2_FREE_ALLOWANCE_GB);

/** The owner's DawnClips profile, found from the Clerk user ID in ADMIN_USER_ID. Null when it is not set up or has no profile yet. */
async function ownerProfileId(): Promise<string | null> {
  const owner = parseOwnerId(process.env.ADMIN_USER_ID);
  const admin = createAdminSupabaseClient();
  if (!owner || !admin) return null;
  const found = await admin.from("profiles").select("id").eq("clerk_user_id", owner).maybeSingle();
  return found.data?.id ? String(found.data.id) : null;
}

/** Sends a storage alert to every browser the owner has turned notifications on in. */
export async function notifyOwner(message: AlertMessage): Promise<number> {
  const profileId = await ownerProfileId();
  if (!profileId) return 0;
  return sendPushToProfile(profileId, { ...message, icon: "/logo-mark.png", badge: "/push-badge.png" });
}

/** How many of the owner's browsers can receive an alert right now. */
export async function ownerSubscriptionCount(): Promise<number> {
  const profileId = await ownerProfileId();
  const admin = createAdminSupabaseClient();
  if (!profileId || !admin) return 0;
  const counted = await admin.from("push_subscriptions").select("id", { count: "exact", head: true }).eq("profile_id", profileId);
  return counted.count ?? 0;
}

export const storageMonitor = createStorageMonitor({
  store: supabaseStorageStore,
  list: listObjectsPage,
  notify: notifyOwner,
  defaultLimitBytes,
  now: Date.now,
  log: (message, detail) => console.error(`[storage] ${message}`, detail instanceof Error ? detail.name : ""),
});
