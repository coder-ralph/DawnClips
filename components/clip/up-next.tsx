"use client";

import { useEffect } from "react";
import { clearUpNext, registerUpNext, type PlaylistEntry } from "@/lib/viewer-playlist";

/**
 * Tells the viewer which clips "More clips" lists, in order, so the Next arrow in the player leads to the first of them.
 * Renders nothing: the list itself is drawn by the server.
 */
export function UpNext({ clipId, items }: { clipId: string; items: PlaylistEntry[] }) {
  useEffect(() => {
    registerUpNext(clipId, items);
    return () => clearUpNext(clipId);
    // The list is a fresh array on every render of the server component; its ids are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipId, items.map((item) => item.id).join(",")]);
  return null;
}
