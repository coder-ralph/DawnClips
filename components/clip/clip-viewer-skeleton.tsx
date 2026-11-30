"use client";

import { Bookmark, ChevronDown, Heart, MessageCircle, Share, Tags, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { HeroChips } from "@/components/feed/clip-card";
import { Avatar } from "@/components/ui/avatar";
import { LinkedText } from "@/components/ui/linked-text";
import { RelativeTime } from "@/components/ui/relative-time";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { getCachedPlayback } from "@/lib/playback-cache";
import { formatCount, formatDuration } from "@/lib/video";
import { getViewerSeed, viewerIdFromPath, type ViewerSeed } from "@/lib/viewer-seed";

const roundButton =
  "flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition duration-150 hover:bg-neutral-700/85 motion-safe:active:scale-95 focus-visible:outline-white";

/** Same bare corner arrow as the finished viewer's minimize button, so nothing changes shape when the clip arrives. */
const minimizeButton =
  "flex h-11 w-11 items-center justify-center rounded-full text-white transition duration-150 hover:bg-white/15 motion-safe:active:scale-95 focus-visible:outline-white";

function Count({ value }: { value: number | undefined }) {
  return value === undefined ? <Skeleton className="h-4 w-4" /> : <span>{formatCount(value)}</span>;
}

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
  // A list that carried no moments (and no caption) leaves them unknown; a complete seed without moments has none.
  const moments = seed?.moments ?? (seed?.complete ? [] : undefined);
  return (
    <div role="dialog" aria-modal="true" aria-busy="true" aria-label={photo ? "Photo post" : "Clip"} className="fixed inset-0 z-50 flex flex-col bg-black landscape-short:flex-row lg:flex-row">
      <div className={cn("relative shrink-0 bg-black landscape-short:aspect-auto landscape-short:h-auto landscape-short:max-h-none landscape-short:flex-1 lg:aspect-auto lg:h-auto lg:max-h-none lg:flex-1", photo ? "h-[40dvh]" : "aspect-video max-h-[45dvh]")}>
        {poster ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={poster} alt="" className="h-full w-full object-contain" />
        ) : null}
        {/* Same two buttons as the finished viewer: a video on a phone shows the minimize arrow, everything else the X. Nothing is
            playing yet, so the arrow just leaves. */}
        <button
          ref={closeRef}
          type="button"
          onClick={() => router.back()}
          aria-label={photo ? "Close post" : "Close video"}
          title={photo ? "Close post" : "Close video"}
          className={cn(roundButton, "absolute left-3 top-3 z-10", !photo && "max-md:hidden")}
        >
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
        {photo ? null : (
          <button type="button" onClick={() => router.back()} aria-label="Close video" title="Close video" className={cn(minimizeButton, "absolute left-1 top-1 z-10 md:hidden")}>
            <ChevronDown aria-hidden="true" strokeWidth={2.4} className="h-7 w-7 drop-shadow-[0_1px_2px_rgb(0_0_0/0.7)]" />
          </button>
        )}
      </div>
      <aside
        aria-label="Details and comments"
        className="min-h-0 flex-1 overflow-y-auto bg-background text-foreground landscape-short:w-[min(380px,42vw)] landscape-short:flex-none landscape-short:border-l lg:w-[420px] lg:flex-none lg:border-l"
      >
        <div className="px-4 pt-4">
          <header className="flex items-center gap-3">
            {name ? (
              <>
                <Avatar src={seed?.avatarUrl} name={name} size={40} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{name}</p>
                  <p className="truncate text-sm text-muted">
                    {seed?.username ? `@${seed.username}` : null}
                    {seed?.createdAt ? <>{seed?.username ? " · " : null}<RelativeTime value={seed.createdAt} /></> : null}
                  </p>
                </div>
              </>
            ) : (
              <>
                <Skeleton className="h-10 w-10 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-3.5 w-28" />
                </div>
              </>
            )}
          </header>
          {seed?.title ? (
            <h1 className="mt-3 break-words text-[17px] font-bold leading-6"><LinkedText text={seed.title} /></h1>
          ) : seed?.complete ? null : (
            <Skeleton className="mt-3 h-6 w-2/3" />
          )}
          {seed?.complete ? (
            seed.description ? <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-6"><LinkedText text={seed.description} mentions /></p> : null
          ) : (
            <Skeleton className="mt-2 h-16 w-full" />
          )}
          {seed?.complete ? <HeroChips tags={seed.heroTags ?? []} /> : null}

          {seed && !photo ? (
            <section aria-label="Moments" className="mt-3">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                <Tags aria-hidden="true" className="h-4 w-4 text-muted" /> Moments
              </h2>
              {moments === undefined ? (
                <div className="mt-2 flex gap-2" aria-hidden="true">
                  <Skeleton className="h-8 w-24 rounded-full" />
                  <Skeleton className="h-8 w-32 rounded-full" />
                </div>
              ) : moments.length === 0 ? (
                <p className="mt-1 text-sm text-muted">Tag the best plays so viewers can jump straight to them.</p>
              ) : (
                <ul className="mt-2 flex flex-wrap gap-2">
                  {moments.map((moment) => (
                    <li key={moment.id} className="inline-flex h-8 items-center gap-2 rounded-full bg-card px-3 text-sm font-medium">
                      <span className="tabular-nums text-accent-text">{formatDuration(moment.at)}</span>
                      {moment.label}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}

          <div className="mt-3 flex items-center border-b pb-2" aria-hidden="true">
            <div className="-ml-2.5 flex items-center">
              <span className="action-btn pointer-events-none">
                <Heart className="h-[18px] w-[18px]" fill={seed?.liked ? "currentColor" : "none"} />
                <Count value={seed?.likesCount} />
              </span>
              <span className="action-btn pointer-events-none">
                <MessageCircle className="h-[18px] w-[18px]" />
                <Count value={seed?.commentsCount} />
              </span>
              <span className="action-btn pointer-events-none"><Share className="h-[18px] w-[18px]" /></span>
            </div>
            {photo || seed?.viewsCount === undefined ? <span className="ml-auto" /> : <span className="ml-auto text-xs tabular-nums text-muted">{formatCount(seed.viewsCount)} views</span>}
            <span className="action-btn pointer-events-none -mr-2.5 ml-1"><Bookmark className="h-[18px] w-[18px]" fill={seed?.bookmarked ? "currentColor" : "none"} /></span>
          </div>
        </div>

        {/* Comments are the only part that shimmers: they come from their own request once the viewer is open. */}
        <section aria-label="Comments" className="border-t">
          <h2 className="px-4 pt-4 text-base font-bold md:px-5">
            Comments {seed?.commentsCount !== undefined ? <span className="font-normal text-muted">{seed.commentsCount}</span> : null}
          </h2>
          <div className="space-y-4 px-4 py-4 md:px-5" role="status" aria-label="Loading comments">
            {[0, 1, 2].map((key) => (
              <div key={key} className="flex gap-3">
                <Skeleton className="h-9 w-9 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-4 w-3/4" />
                </div>
              </div>
            ))}
          </div>
        </section>
      </aside>
    </div>
  );
}
