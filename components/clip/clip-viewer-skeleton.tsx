"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { getCachedPlayback } from "@/lib/playback-cache";
import { getViewerSeed, viewerIdFromPath, type ViewerSeed } from "@/lib/viewer-seed";

/** A load that finishes inside this time never shows a spinner; only a genuinely slow one does. */
const spinnerDelayMs = 600;

type Known = { seed: ViewerSeed | null; poster: string | null };

/**
 * Shown while the clip or photo post renders on the server. When the visitor came from a card, what that card was
 * showing is already in memory (the picture, the author, the caption), so the viewer opens on it at once instead of an
 * empty frame, and the spinner only appears if the page is genuinely slow to arrive.
 */
export function ClipViewerSkeleton() {
  const [known, setKnown] = useState<Known>({ seed: null, poster: null });
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const id = viewerIdFromPath(window.location.pathname);
    const seed = getViewerSeed(id);
    const poster = seed?.imageUrl ?? (id ? getCachedPlayback(id)?.poster ?? null : null);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads browser-only state after hydration
    if (seed || poster) setKnown({ seed, poster });
    const timer = window.setTimeout(() => setSlow(true), spinnerDelayMs);
    return () => window.clearTimeout(timer);
  }, []);

  const { seed, poster } = known;
  const name = seed?.displayName;
  const photo = seed?.kind === "photo";
  return (
    <div role="status" aria-label={photo ? "Loading photo post" : "Loading clip"} className="fixed inset-0 z-50 flex flex-col bg-black landscape-short:flex-row lg:flex-row">
      <div className="relative h-[40dvh] shrink-0 bg-black landscape-short:h-auto landscape-short:flex-1 lg:h-auto lg:flex-1">
        {poster ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={poster} alt="" className="h-full w-full object-contain" />
        ) : null}
        {slow ? (
          <div className="absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white">
            <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin" />
          </div>
        ) : null}
      </div>
      <div className="flex-1 space-y-4 bg-background p-4 landscape-short:w-[min(380px,42vw)] landscape-short:flex-none lg:w-[420px] lg:flex-none">
        <div className="flex items-center gap-3">
          {name ? (
            <>
              <Avatar src={seed?.avatarUrl} name={name} size={40} />
              <span className="min-w-0 truncate text-sm font-semibold">{name}</span>
            </>
          ) : (
            <>
              <Skeleton className="h-10 w-10 rounded-full" />
              <Skeleton className="h-4 w-40" />
            </>
          )}
        </div>
        {seed?.title ? <p className="text-lg font-semibold leading-7">{seed.title}</p> : <Skeleton className="h-6 w-2/3" />}
        {seed?.description ? <p className="line-clamp-3 whitespace-pre-line text-sm leading-6 text-muted">{seed.description}</p> : <Skeleton className="h-16 w-full" />}
      </div>
    </div>
  );
}
