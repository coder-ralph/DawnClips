"use client";

import { createContext, useContext } from "react";
import type { PlayerController } from "@/components/video/video-player";

/**
 * Gives the comments under a video access to that video's player: to read the second it is at when a comment is timed,
 * and to jump to a second when a comment's time badge is pressed. Null outside the viewer, and for a photo post (which
 * has no player), where comments are never timed.
 */
export const PlayerControllerContext = createContext<React.RefObject<PlayerController | null> | null>(null);

export function usePlayerController() {
  return useContext(PlayerControllerContext);
}
