"use client";

import { useAuth } from "@clerk/nextjs";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { useEffect, useRef } from "react";
import { acquireLiveClient } from "@/lib/live-client";
import {
  HIDDEN_GRACE_MS,
  SIGNAL_DEBOUNCE_MS,
  TOKEN_REFRESH_MS,
  createCoalescer,
  isConnected,
  pollInterval,
  type LiveChange,
  type LiveReason,
} from "@/lib/live-sync";

/**
 * Calls `onSync` whenever the data behind this page may have changed, so the page can load it again:
 *   "realtime"  the database reported a change to one of the listed tables (rows are filtered server-side, and by
 *               row-level security, so only changes this person may read arrive);
 *   "poll"      a timer: slowly while the socket is connected, quickly while it is not (see `live-sync.ts`);
 *   "resume"    the tab came back to the front, the device came back online, or the socket has just connected.
 * Nothing is called while the tab is hidden, and a tab hidden for a minute closes its socket.
 *
 * The change itself is never used (only the fact that there was one), so what is shown always comes from the same API
 * the page loaded from. If the socket cannot connect (the table is not published yet, the token is refused), the page
 * keeps working from the timer alone.
 */
export function useLiveSync({
  enabled,
  name,
  changes,
  onSync,
}: {
  enabled: boolean;
  /** Unique per listener on the page, e.g. `comments:<clip id>`. */
  name: string;
  changes: LiveChange[];
  onSync: (reason: LiveReason) => void;
}) {
  const { getToken } = useAuth();
  const onSyncRef = useRef(onSync);
  const getTokenRef = useRef(getToken);
  useEffect(() => {
    onSyncRef.current = onSync;
    getTokenRef.current = getToken;
  });
  // The effect restarts only when the listener really changes, not whenever the caller builds the array again.
  const changesKey = JSON.stringify(changes);

  useEffect(() => {
    if (!enabled) return;
    const wanted = JSON.parse(changesKey) as LiveChange[];
    let connected = false;
    let channel: RealtimeChannel | null = null;
    let live: ReturnType<typeof acquireLiveClient> = null;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let tokenTimer: ReturnType<typeof setInterval> | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;

    const signal = (reason: LiveReason) => {
      if (document.hidden) return;
      onSyncRef.current(reason);
    };
    const coalescer = createCoalescer(() => signal("realtime"), SIGNAL_DEBOUNCE_MS);

    const schedulePoll = () => {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(() => {
        signal("poll");
        schedulePoll();
      }, pollInterval(connected));
    };

    const disconnect = () => {
      clearInterval(tokenTimer);
      tokenTimer = undefined;
      connected = false;
      const closing = channel;
      const holder = live;
      channel = null;
      live = null;
      if (closing && holder) void holder.client.removeChannel(closing).catch(() => undefined);
      holder?.release();
    };

    const connect = () => {
      if (channel) return;
      const holder = acquireLiveClient(() => getTokenRef.current());
      if (!holder) return;
      live = holder;
      let next = holder.client.channel(name);
      for (const change of wanted) {
        next = next.on("postgres_changes", { event: change.event, schema: "public", table: change.table, filter: change.filter }, () => coalescer.push());
      }
      channel = next.subscribe((status) => {
        const was = connected;
        connected = isConnected(status);
        if (connected !== was) schedulePoll();
        // Whatever happened between loading the page and the socket opening (or while it was reconnecting) was missed.
        if (connected && !was) signal("resume");
      });
      // The session token lives about a minute. The socket asks for a new one now and then and passes it on to the channel.
      tokenTimer = setInterval(() => {
        void holder.client.realtime.setAuth().catch(() => undefined);
      }, TOKEN_REFRESH_MS);
    };

    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(graceTimer);
        graceTimer = setTimeout(() => {
          disconnect();
          clearTimeout(pollTimer);
        }, HIDDEN_GRACE_MS);
        return;
      }
      clearTimeout(graceTimer);
      connect();
      schedulePoll();
      signal("resume");
    };
    const onOnline = () => signal("resume");

    connect();
    schedulePoll();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      clearTimeout(pollTimer);
      clearTimeout(graceTimer);
      coalescer.cancel();
      disconnect();
    };
  }, [enabled, name, changesKey]);
}
