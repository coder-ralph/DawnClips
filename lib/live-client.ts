"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";

/**
 * One Supabase client (so one socket) for the whole tab, shared by everything that listens for changes: the
 * notification badge and the comment list of an open clip. It is created when the first listener appears and closed when
 * the last one goes, so a page with nothing to listen to holds no connection.
 *
 * The session token comes from Clerk each time Supabase asks for one (the same token the server uses for row-level
 * security), so the socket only ever sees what that person may read.
 */
type TokenSource = () => Promise<string | null>;

let shared: { client: SupabaseClient; users: number; token: { current: TokenSource } } | null = null;

export function acquireLiveClient(getToken: TokenSource) {
  if (!shared) {
    const token = { current: getToken };
    const client = createBrowserSupabaseClient(() => token.current());
    if (!client) return null;
    shared = { client, users: 0, token };
  }
  shared.token.current = getToken;
  shared.users += 1;
  const held = shared;
  let released = false;
  return {
    client: held.client,
    release() {
      if (released) return;
      released = true;
      held.users -= 1;
      if (held.users <= 0) {
        if (shared === held) shared = null;
        void held.client.removeAllChannels().catch(() => undefined);
        void held.client.realtime.disconnect();
      }
    },
  };
}
