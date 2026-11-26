"use server";

import { revalidatePath } from "next/cache";
import { assertOwner } from "@/lib/admin/auth";
import { defaultLimitBytes, notifyOwner, ownerSubscriptionCount, storageMonitor } from "@/lib/admin/storage-monitor";
import { parseStorageSettings } from "@/lib/admin/storage-settings";
import { pushConfigured } from "@/lib/push";

export type SaveResult =
  | { ok: true; message: string }
  | { ok: false; message: string; field?: "limit" | "action" | "warning" | "alert" };

const NOT_ALLOWED = "Not allowed.";

/**
 * Saves the storage settings. Like every admin action it is a public endpoint to anyone who learns its id, so it checks
 * the owner itself and answers everyone else with one neutral message. The values are checked here again: the form's own
 * checks are only for convenience.
 */
export async function saveStorageSettings(input: unknown): Promise<SaveResult> {
  try {
    await assertOwner();
  } catch {
    return { ok: false, message: NOT_ALLOWED };
  }
  const parsed = parseStorageSettings(input, defaultLimitBytes());
  if (!parsed.ok) return { ok: false, message: parsed.error, field: parsed.field };
  try {
    const { sent } = await storageMonitor.saveSettings(parsed.settings);
    revalidatePath("/admin", "layout");
    return { ok: true, message: sent.length > 0 ? "Saved. Your storage is already at that level, so an alert was sent." : "Settings saved." };
  } catch {
    return { ok: false, message: "Settings could not be saved. Run supabase/schema-phase20.sql in Supabase first, then try again." };
  }
}

let lastTest = 0;

/** Sends a test alert to the owner's subscribed browsers, so the alert can be seen before it is needed. */
export async function sendTestStorageAlert(): Promise<{ ok: boolean; message: string }> {
  try {
    await assertOwner();
  } catch {
    return { ok: false, message: NOT_ALLOWED };
  }
  if (!pushConfigured()) return { ok: false, message: "Browser notifications are not set up on this server (VAPID keys)." };
  if (Date.now() - lastTest < 10_000) return { ok: false, message: "Wait a few seconds before sending another test." };
  lastTest = Date.now();
  const delivered = await notifyOwner({
    title: "DawnClips storage",
    body: "This is a test. Storage alerts will look like this.",
    url: "/admin/settings",
    tag: "admin-storage-test",
  });
  if (delivered > 0) return { ok: true, message: `Test alert sent to ${delivered} ${delivered === 1 ? "browser" : "browsers"}.` };
  return {
    ok: false,
    message: (await ownerSubscriptionCount()) === 0 ? "No browser is subscribed yet. Turn on Web browser notification first." : "The alert could not be delivered. Try turning notifications off and on again in this browser.",
  };
}
