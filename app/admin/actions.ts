"use server";

import { revalidatePath, updateTag } from "next/cache";
import { R2_REFRESH_COOLDOWN_SECONDS, R2_USAGE_TAG } from "@/config/admin";
import { assertOwner } from "@/lib/admin/auth";
import { getR2Usage } from "@/lib/admin/r2-usage";
import { getStorageConfig } from "@/lib/admin/storage-config";
import { storageMonitor } from "@/lib/admin/storage-monitor";
import { r2Configured } from "@/lib/r2";

export type RefreshResult = { ok: boolean; message?: string };

/**
 * Asks for the storage figures to be listed again. A Server Action is a public endpoint to anyone who can learn its
 * id, so it checks the owner on its own and answers everyone else with the same neutral message. At most one new
 * listing per cooldown, so pressing the button repeatedly cannot run up bucket operations.
 */
export async function refreshStorageUsage(): Promise<RefreshResult> {
  try {
    await assertOwner();
  } catch {
    return { ok: false, message: "Not allowed." };
  }
  const current = await getR2Usage();
  if (current.state === "ok" && Date.now() - Date.parse(current.usage.computedAt) < R2_REFRESH_COOLDOWN_SECONDS * 1000) {
    return { ok: true, message: "Already up to date." };
  }
  // With the settings table in place the new measurement is taken here (which also sends any alert that is now due);
  // without it the cached listing is expired instead, and the next render lists the bucket again.
  const config = await getStorageConfig();
  if (config.available && r2Configured()) {
    try {
      await storageMonitor.measure();
    } catch {
      return { ok: false, message: "R2 could not be listed." };
    }
  }
  updateTag(R2_USAGE_TAG);
  revalidatePath("/admin", "layout");
  return { ok: true };
}
