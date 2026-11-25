"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef } from "react";
import { type LiveReason } from "@/lib/live-sync";
import { refreshIsStale } from "@/lib/notification-sync";
import { NOTIFICATIONS_CHANGED_EVENT } from "@/lib/ui-events";
import { getUnread, setUnread } from "@/lib/unread-store";
import { useLiveSync } from "@/lib/use-live-sync";

const CHANGES = (profileId: string) =>
  (["INSERT", "UPDATE"] as const).map((event) => ({ table: "notifications" as const, event, filter: `recipient_id=eq.${profileId}` }));

/**
 * Keeps the unread badge (and an open notification list) in step with the account on other devices. It renders nothing.
 * When something changes it reads the badge number from the server and, if the list is open, tells it to load again.
 */
export function NotificationSync({ profileId }: { profileId: string }) {
  const { isSignedIn, userId } = useAuth();
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(retry.current), []);

  async function refresh(reason: LiveReason) {
    const startedAt = Date.now();
    const response = await fetch("/api/notifications/unread", { cache: "no-store" }).catch(() => null);
    if (!response?.ok) return;
    const body = (await response.json().catch(() => null)) as { count?: number } | null;
    if (typeof body?.count !== "number") return;
    // Something was read on this device while the answer was on its way: it is older than what is on screen. Ask again soon.
    if (refreshIsStale(startedAt)) {
      clearTimeout(retry.current);
      retry.current = setTimeout(() => void refresh(reason), 1500);
      return;
    }
    const changed = getUnread() !== body.count;
    setUnread(body.count);
    // A change reported by the database always reloads an open list; a timer only does when the number moved.
    if (changed || reason !== "poll") window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
  }

  useLiveSync({
    enabled: Boolean(isSignedIn && userId),
    name: `notifications:${profileId}`,
    changes: CHANGES(profileId),
    onSync: (reason) => void refresh(reason),
  });
  return null;
}
