"use client";

import { useEffect } from "react";
import { addLoadingSignal } from "@/lib/route-progress";

/**
 * What the lighter pages (Notifications, Saved, Profile, Settings, Discover players, ...) show under their header while
 * their data loads: nothing you can see. While it is on screen it tells the top progress bar that the page is still
 * loading, and the bar finishes when the real content replaces it. Home and Explore keep their shimmer skeletons.
 */
export function RouteLoading({ label = "Loading" }: { label?: string }) {
  useEffect(() => addLoadingSignal(), []);
  return <div role="status" aria-label={label} className="min-h-[40dvh]" />;
}
