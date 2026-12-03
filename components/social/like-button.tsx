"use client";

import { Heart } from "lucide-react";
import { useId, useState } from "react";
import { useToast } from "@/components/ui/toast";
import { likeLabel } from "@/lib/a11y-labels";
import { apiErrorMessage } from "@/lib/api-client";
import { beginLike, endLike, isLikeInFlight, publishClipState, useClipLike } from "@/lib/clip-state";
import { cn } from "@/lib/utils";
import { formatCount } from "@/lib/video";

export function LikeButton({
  clipId,
  liked,
  count,
  className,
}: {
  clipId: string;
  liked: boolean;
  count: number;
  className?: string;
}) {
  const toast = useToast();
  // The like state lives in one place per tab (lib/clip-state.ts), so the card in the feed and the viewer open over it
  // always show the same heart and count; `liked` and `count` are what the server said when this page loaded.
  const state = useClipLike(clipId, liked, count);
  const [pop, setPop] = useState(false);
  const countId = useId();

  async function toggle() {
    // One request at a time per clip, even when the feed card and the viewer are both on the page.
    if (isLikeInFlight(clipId)) return;
    const next = !state.liked;
    const previous = { liked: state.liked, likesCount: state.count };
    publishClipState(clipId, { liked: next, likesCount: Math.max(0, state.count + (next ? 1 : -1)) });
    setPop(next);
    beginLike(clipId);
    try {
      const response = await fetch(`/api/clips/${clipId}/like`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ desired: next }),
      });
      if (!response.ok) {
        publishClipState(clipId, previous);
        toast(await apiErrorMessage(response, "Could not update the like."), "error");
        return;
      }
      const body = (await response.json()) as { liked: boolean; likesCount: number };
      publishClipState(clipId, { liked: body.liked, likesCount: body.likesCount });
    } catch {
      publishClipState(clipId, previous);
      toast("Could not update the like. Check your connection.", "error");
    } finally {
      endLike(clipId);
    }
  }

  return (
    <button
      type="button"
      aria-label={likeLabel(state.liked)}
      aria-describedby={countId}
      title={likeLabel(state.liked)}
      onClick={() => void toggle()}
      className={cn("action-btn", state.liked && "text-like hover:text-like", className)}
    >
      <Heart
        aria-hidden="true"
        className={cn("h-[18px] w-[18px]", pop && state.liked && "heart-pop")}
        fill={state.liked ? "currentColor" : "none"}
      />
      <span id={countId}>{formatCount(state.count)}</span>
    </button>
  );
}
