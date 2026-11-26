import "server-only";
import { cache } from "react";
import { assertOwner } from "@/lib/admin/auth";
import { defaultLimitBytes, ownerSubscriptionCount, storageMonitor } from "@/lib/admin/storage-monitor";
import { defaultStorageSettings, effectiveLimitBytes, type StorageSettings } from "@/lib/admin/storage-settings";
import { pushConfigured } from "@/lib/push";

export type StorageConfig = {
  /** False until supabase/schema-phase20.sql has been run: settings cannot be saved, and the defaults apply. */
  available: boolean;
  settings: StorageSettings;
  defaultLimitBytes: number;
  /** The limit in force: the custom one, or the default. */
  limitBytes: number;
  limitSource: "custom" | "default";
};

/** The owner's storage settings with the default limit worked out. Owner only. */
export const getStorageConfig = cache(async (): Promise<StorageConfig> => {
  await assertOwner();
  const defaultLimit = defaultLimitBytes();
  try {
    const { settings } = await storageMonitor.read();
    return { available: true, settings, defaultLimitBytes: defaultLimit, limitBytes: effectiveLimitBytes(settings, defaultLimit), limitSource: settings.limitBytes === null ? "default" : "custom" };
  } catch {
    return { available: false, settings: defaultStorageSettings, defaultLimitBytes: defaultLimit, limitBytes: defaultLimit, limitSource: "default" };
  }
});

export type AlertChannel = { pushConfigured: boolean; publicKey: string | null; devices: number };

/** What the browser-alert switch needs to know: whether push is set up on the server, and how many of the owner's browsers are subscribed. Owner only. */
export async function getAlertChannel(): Promise<AlertChannel> {
  await assertOwner();
  const configured = pushConfigured();
  return {
    pushConfigured: configured,
    publicKey: configured ? process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null : null,
    devices: configured ? await ownerSubscriptionCount() : 0,
  };
}
