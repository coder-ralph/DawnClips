import "server-only";
import * as webpush from "web-push";
import { siteConfig } from "@/config/site";
import { logDbError } from "@/lib/db-log";
import { pushPayload, type PushNotice, type PushPayload } from "@/lib/push-message";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

/**
 * Browser notifications (Web Push). Notifications are created inside the database (notify_user), which already applies
 * blocks, mutes, restrictions and the person's notification switches. This module only delivers the ones that exist:
 *
 *   claim_push_notifications() hands each new notification out exactly once (it stamps push_claimed_at under a row lock),
 *   so overlapping requests, retries and several open tabs can never send the same notification twice.
 *
 * It needs three environment variables (see README): NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and optionally
 * VAPID_SUBJECT. Without them nothing is claimed or sent, and the settings screen says the feature is not configured.
 */

type Subscription = { id: string; endpoint: string; p256dh: string; auth: string };
type ClaimedNotice = PushNotice & { recipient_id: string; subscriptions: Subscription[] };

export function vapidPublicKey() {
  return process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null;
}

export function pushConfigured() {
  return Boolean(vapidPublicKey() && process.env.VAPID_PRIVATE_KEY?.trim());
}

function vapidSubject() {
  const subject = process.env.VAPID_SUBJECT?.trim();
  if (subject && /^(mailto:|https:\/\/)/.test(subject)) return subject;
  return siteConfig.url.startsWith("https://") ? siteConfig.url : "mailto:push@dawnclips.invalid";
}

let configured = false;
function configure() {
  if (!pushConfigured()) return false;
  if (!configured) {
    webpush.setVapidDetails(vapidSubject(), vapidPublicKey()!, process.env.VAPID_PRIVATE_KEY!.trim());
    configured = true;
  }
  return true;
}

/** Sends every notification that is waiting. Never throws: a failed push must not fail the action that caused it. */
export async function deliverPendingPush() {
  try {
    if (!configure()) return;
    const admin = createAdminSupabaseClient();
    if (!admin) return;
    const { data, error } = await admin.rpc("claim_push_notifications", { max_rows: 20 });
    if (error) {
      logDbError("Push claim failed", error);
      return;
    }
    const notices = Array.isArray(data) ? (data as ClaimedNotice[]) : [];
    const gone: string[] = [];
    await Promise.all(
      notices.flatMap((notice) => {
        const payload = pushPayload(notice);
        if (!payload) return [];
        const body = JSON.stringify(payload);
        return (notice.subscriptions ?? []).map(async (subscription) => {
          try {
            await webpush.sendNotification(
              { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
              body,
              // A second copy of the same notification replaces the first at the push service (Topic), and a message
              // nobody collected within an hour is dropped (TTL) instead of arriving long after it mattered.
              { TTL: 3600, urgency: "normal", topic: notice.id.replace(/-/g, "") },
            );
          } catch (caught) {
            const status = (caught as { statusCode?: number }).statusCode;
            // 404/410: the browser or the person removed this subscription. Forget it.
            if (status === 404 || status === 410) gone.push(subscription.id);
            else console.error("Push send failed", { status: status ?? null });
          }
        });
      }),
    );
    if (gone.length > 0) await forgetSubscriptions(gone);
  } catch (caught) {
    console.error("Push delivery failed", { name: caught instanceof Error ? caught.name : "unknown" });
  }
}

/**
 * Sends one message straight to every browser a person has subscribed, outside the notifications table (used for the
 * owner's storage alerts, which are not social notifications). Resolves to how many browsers accepted it; never throws.
 */
export async function sendPushToProfile(profileId: string, payload: PushPayload): Promise<number> {
  try {
    if (!configure()) return 0;
    const admin = createAdminSupabaseClient();
    if (!admin) return 0;
    const found = await admin.from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("profile_id", profileId);
    if (found.error) {
      logDbError("Push lookup failed", found.error);
      return 0;
    }
    const body = JSON.stringify(payload);
    const gone: string[] = [];
    let delivered = 0;
    await Promise.all(
      ((found.data ?? []) as Subscription[]).map(async (subscription) => {
        try {
          await webpush.sendNotification(
            { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
            body,
            { TTL: 3600, urgency: "normal", topic: payload.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || undefined },
          );
          delivered += 1;
        } catch (caught) {
          const status = (caught as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) gone.push(subscription.id);
          else console.error("Push send failed", { status: status ?? null });
        }
      }),
    );
    if (gone.length > 0) await forgetSubscriptions(gone);
    return delivered;
  } catch (caught) {
    console.error("Push delivery failed", { name: caught instanceof Error ? caught.name : "unknown" });
    return 0;
  }
}

/** Removes subscriptions the push service rejected, and turns the setting off for anyone left with none. */
export async function forgetSubscriptions(ids: string[]) {
  const admin = createAdminSupabaseClient();
  if (!admin || ids.length === 0) return;
  const removed = await admin.from("push_subscriptions").delete().in("id", ids).select("profile_id");
  if (removed.error) {
    logDbError("Push cleanup failed", removed.error);
    return;
  }
  for (const profileId of new Set((removed.data ?? []).map((row) => row.profile_id as string))) {
    await syncPushSetting(profileId);
  }
}

/** web_push_enabled is true exactly while the person has at least one subscribed browser. */
export async function syncPushSetting(profileId: string) {
  const admin = createAdminSupabaseClient();
  if (!admin) return;
  const left = await admin.from("push_subscriptions").select("id", { count: "exact", head: true }).eq("profile_id", profileId);
  if (left.error) return;
  await admin.from("profile_settings").update({ web_push_enabled: (left.count ?? 0) > 0 }).eq("profile_id", profileId);
}
