"use client";

import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { getCachedPlayback } from "@/lib/playback-cache";
import { getViewerSeed, viewerIdFromPath, type ViewerSeed } from "@/lib/viewer-seed";

const roundButton =
  "flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition duration-150 hover:bg-neutral-700/85 motion-safe:active:scale-95 focus-visible:outline-white";

type Known = { seed: ViewerSeed | null; poster: string | null };

/**
 * Shown while the clip or photo post renders on the server. When the visitor came from a card, what that card was
 * showing is already in memory (the picture, the author, the caption), so the viewer opens on it at once. There is no
 * spinner at any point: the picture is there from the first frame and the parts still on their way are quiet placeholder
 * blocks, which is how Threads and Facebook open a post. Because a slow connection can make the wait long, the frame can
 * be closed (button or Escape) like the finished viewer.
 */
export function ClipViewerSkeleton() {
  const router = useRouter();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [known, setKnown] = useState<Known>({ seed: null, poster: null });

  useEffect(() => {
    const id = viewerIdFromPath(window.location.pathname);
    const seed = getViewerSeed(id);
    const poster = seed?.imageUrl ?? (id ? getCachedPlayback(id)?.poster ?? null : null);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads browser-only state after hydration
    if (seed || poster) setKnown({ seed, poster });
  }, []);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) router.back();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [router]);

  const { seed, poster } = known;
  const name = seed?.displayName;
  const photo = seed?.kind === "photo";
  return (
    <div role="dialog" aria-modal="true" aria-busy="true" aria-label={photo ? "Photo post" : "Clip"} className="fixed inset-0 z-50 flex flex-col bg-black landscape-short:flex-row lg:flex-row">
      <div className={cn("relative shrink-0 bg-black landscape-short:aspect-auto landscape-short:h-auto landscape-short:max-h-none landscape-short:flex-1 lg:aspect-auto lg:h-auto lg:max-h-none lg:flex-1", photo ? "h-[40dvh]" : "aspect-video max-h-[45dvh]")}>
        {poster ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={poster} alt="" className="h-full w-full object-contain" />
        ) : null}
        <button
          ref={closeRef}
          type="button"
          onClick={() => router.back()}
          aria-label={photo ? "Close post" : "Close video"}
          title={photo ? "Close post" : "Close video"}
          className={cn(roundButton, "absolute left-3 top-3 z-10")}
        >
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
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
