"use client";

import { ChevronDown, ChevronLeft, ChevronRight, Lock, MessageCircle, Pin, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ClipPatch } from "@/components/clip/edit-clip-dialog";
import { MomentsPanel } from "@/components/clip/moments-panel";
import { HeroChips } from "@/components/feed/clip-card";
import { PostMedia } from "@/components/post/post-media";
import { ClipMenu } from "@/components/feed/clip-menu";
import { BookmarkButton } from "@/components/social/bookmark-button";
import { FollowButton } from "@/components/social/follow-button";
import { ProfileHoverLink } from "@/components/social/profile-hover-card";
import { LikeButton } from "@/components/social/like-button";
import { Avatar } from "@/components/ui/avatar";
import { RelativeTime } from "@/components/ui/relative-time";
import { ShareButton } from "@/components/ui/share-button";
import { VideoPlayer, pauseAllPlayers, type PlayerController } from "@/components/video/video-player";
import { imageFromParam } from "@/lib/carousel";
import { publishServerClipState, useClipComments } from "@/lib/clip-state";
import { clearMiniResume, closeMini, isMobileViewport, peekMiniResume, showMini } from "@/lib/mini-player";
import type { Playback } from "@/lib/playback-cache";
import { cn } from "@/lib/utils";
import { formatCount } from "@/lib/video";
import type { ClipDetail, ClipMoment } from "@/types/clips";
import { clipPath } from "@/lib/routes";
import { PlayerControllerContext } from "@/components/video/player-context";
import { LinkedText } from "@/components/ui/linked-text";
import { enterViewer, expectViewer, step, upcoming, usePlaylist } from "@/lib/viewer-playlist";
import { getViewerSeed, seedViewer, viewerIdFromPath } from "@/lib/viewer-seed";

const roundButton =
  "flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white transition duration-150 hover:bg-black/65 motion-safe:active:scale-95 focus-visible:outline-white";

/** YouTube's minimize arrow: a bare chevron in the corner of the picture (no disc), with a soft shadow so it reads over a bright frame. */
const minimizeButton =
  "flex h-11 w-11 items-center justify-center rounded-full text-white transition duration-150 hover:bg-white/15 motion-safe:active:scale-95 focus-visible:outline-white";

/**
 * Media viewer. Left: the video with a close button (on a phone, a video has YouTube's minimize arrow as well) and an arrow
 * that hides the side panel. Right: creator, text, moments, actions and comments. Below `lg` the panel sits under the video.
 * On a phone, minimizing (the arrow, or the back button) turns the video into the mini player (components/video/mini-player.tsx);
 * wider windows behave exactly as before: close stops the video, and the back button just goes back.
 * `mode="modal"` is the intercepted route over the previous page; `mode="page"` is a direct visit.
 */
export function ClipViewer({
  clip,
  liked,
  likedKnown = true,
  saved: initialSaved,
  following,
  muted,
  restricted,
  blocked,
  moments,
  mode,
  playback,
  comments,
  related,
}: {
  clip: ClipDetail;
  liked: boolean;
  /** False when the server could not say whether the viewer likes this clip, so `liked` must not be taken as an answer. */
  likedKnown?: boolean;
  saved: boolean;
  following: boolean;
  muted: boolean;
  restricted: boolean;
  blocked: boolean;
  moments: ClipMoment[];
  mode: "modal" | "page";
  /** Video URLs resolved on the server while the page rendered, so the video starts loading with the page. */
  playback?: Playback | null;
  comments: React.ReactNode;
  related?: React.ReactNode;
}) {
  const router = useRouter();
  const photo = clip.kind === "photo";
  const searchParams = useSearchParams();
  const requestedStartAt = Number(searchParams.get("t"));
  const startAt =
    Number.isFinite(requestedStartAt) && requestedStartAt > 0
      ? requestedStartAt
      : 0;

  // A photo post opened from a feed card that was showing its third photo opens on that photo ("?i=2").
  const startImage = clip.media ? imageFromParam(searchParams.get("i"), clip.media.length) : 0;

  const controller = useRef<PlayerController>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const minimizeRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Set once this viewer is on its way out (closed or minimized), so the back navigation it causes is not handled a second time.
  const leaving = useRef(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [text, setText] = useState({ title: clip.title, description: clip.description, heroTags: clip.heroTags, editedAt: clip.editedAt ?? null });
  const [saved, setSaved] = useState(initialSaved);
  const [pinned, setPinned] = useState(Boolean(clip.pinnedAt));
  const applyEdit = (patch: ClipPatch) => setText(patch);
  const commentsCount = useClipComments(clip.id, clip.commentsCount);

  // This page was just loaded from the server, so its like and count are the freshest this tab has. Share them with the
  // card in the feed behind it, which may have been loaded long before (it is kept mounted while this viewer is open).
  // Once per distinct answer: a viewer the router hides and shows again must not republish what it knew earlier.
  const sharedState = useRef("");
  useEffect(() => {
    const signature = `${clip.id}:${likedKnown ? liked : "?"}:${clip.likesCount}`;
    if (sharedState.current === signature) return;
    sharedState.current = signature;
    publishServerClipState(clip.id, { liked: likedKnown ? liked : undefined, likesCount: clip.likesCount }, getViewerSeed(clip.id));
  }, [clip.id, liked, likedKnown, clip.likesCount]);

  const leave = useCallback(() => {
    if (mode === "modal") router.back();
    else router.push("/");
  }, [mode, router]);

  const close = useCallback(() => {
    leaving.current = true;
    // Stop the video right away: the route change can take a moment, and the player is only
    // unmounted once it completes.
    controller.current?.stop();
    leave();
  }, [leave]);

  /**
   * The down arrow and the phone's back button: the video carries on in the mini player over the page behind, exactly where
   * it was and playing or paused as it was. `navigate` is false when the browser is already going back (the back button).
   * Phones only: on a wider window the back button leaves the video as it always did, and Close stops it.
   * Before the video address is known there is nothing to carry on, so it simply closes.
   */
  const hasNavigation = !photo && clip.visibility === "public";
  const minimize = useCallback(
    (navigate: boolean) => {
      if (leaving.current || !isMobileViewport()) return;
      const handOff = photo ? null : controller.current?.handOff();
      if (handOff) {
        leaving.current = true;
        // The list of what comes next goes with it: the viewer's own list is gone once it closes, and Auto-play needs it.
        showMini({ id: clip.id, title: text.title || clip.title || "Video", ...handOff, queue: hasNavigation ? upcoming(clip.id) : null });
        if (navigate) leave();
      } else if (navigate) {
        close();
      }
    },
    [photo, hasNavigation, clip.id, clip.title, text.title, leave, close],
  );

  // The phone's back button (or the browser's) while a video is open: minimize instead of just stopping it. The video has to be
  // read before the router restores the page behind, and a listener added by an effect can miss that moment: in Chromium the
  // router's own work on a history change gets the viewer unmounted before such a popstate listener runs (probed with a real
  // Back). The Navigation API's `navigate` event comes first, with the viewer still on screen, so it is the main hook; popstate
  // (capture phase, same checks) covers browsers without it. Whichever comes first wins: minimize() ignores the second.
  // A viewer the router keeps mounted but hidden (a clip closed earlier) never reacts, and neither does a change of the address
  // that stays on this clip.
  useEffect(() => {
    if (photo) return;
    const leaveToward = (pathname: string) => {
      if (viewerIdFromPath(pathname) === clip.id) return;
      if (!rootRef.current || rootRef.current.getClientRects().length === 0) return;
      minimize(false);
    };
    const onPopState = () => leaveToward(window.location.pathname);
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    const onNavigate = (event: Event) => {
      const { navigationType, destination } = event as Event & { navigationType?: string; destination?: { url?: string } };
      if (navigationType !== "traverse" || !destination?.url) return;
      try {
        leaveToward(new URL(destination.url, window.location.href).pathname);
      } catch {
        // An address that cannot be read is left to popstate.
      }
    };
    navigation?.addEventListener("navigate", onNavigate);
    window.addEventListener("popstate", onPopState, true);
    return () => {
      navigation?.removeEventListener("navigate", onNavigate);
      window.removeEventListener("popstate", onPopState, true);
    };
  }, [photo, clip.id, minimize]);

  // Runs each time the viewer appears, including when the router brings back a viewer it kept mounted but hidden (state set up at
  // the first mount is stale then, which is why this is an effect and not initial state). Anything still playing on the page
  // behind (a feed card) is paused, the mini player gives way, and a clip opened from the mini player carries on from the
  // second it was at, playing or paused as it was.
  useEffect(() => {
    leaving.current = false;
    pauseAllPlayers();
    closeMini();
    const resume = peekMiniResume(clip.id);
    if (resume) controller.current?.resumeAt(resume.at, resume.playing, { muted: resume.muted, volume: resume.volume, rate: resume.rate });
    clearMiniResume();
  }, [clip.id]);

  // Previous / Next video (public videos, the ones that have a "More clips" list). See lib/viewer-playlist.ts.
  const { hasPrevious, hasNext } = usePlaylist(clip.id);
  useEffect(() => {
    if (!hasNavigation) return;
    enterViewer({ id: clip.id, title: clip.title, thumbnailUrl: clip.thumbnailUrl, username: clip.username, displayName: clip.displayName, avatarUrl: clip.avatarUrl, createdAt: clip.createdAt, viewsCount: clip.viewsCount });
  }, [hasNavigation, clip.id, clip.title, clip.thumbnailUrl, clip.username, clip.displayName, clip.avatarUrl, clip.createdAt, clip.viewsCount]);

  /** Opens the previous or next video in place of this one (the same replace the "More clips" rows use, so Close still returns to the page behind). */
  const goTo = useCallback(
    (direction: "previous" | "next") => {
      const target = step(direction, clip.id);
      if (!target) return;
      controller.current?.stop();
      seedViewer({ ...target, kind: "video" });
      router.replace(clipPath({ id: target.id, kind: "video" }));
    },
    [clip.id, router],
  );
  const navigation = hasNavigation
    ? { onPrevious: hasPrevious ? () => goTo("previous") : undefined, onNext: hasNext ? () => goTo("next") : undefined }
    : null;

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // The arrow a phone shows, or the close button everywhere else (the other one is not displayed, and cannot take focus).
    (isMobileViewport() && minimizeRef.current ? minimizeRef : closeRef).current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Let an open menu or dialog handle Escape first.
      if (document.querySelector('[role="menu"], dialog[open]')) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [close]);

  useEffect(() => {
    if (window.location.hash === "#comments") {
      const timer = window.setTimeout(() => document.getElementById("comments")?.scrollIntoView(), 50);
      return () => window.clearTimeout(timer);
    }
  }, []);

  return (
    <div ref={rootRef} role="dialog" aria-modal="true" data-media-viewer aria-label={`${text.title || (photo ? "Photo post" : "Clip")} by ${clip.displayName}`} className="fixed inset-0 z-50 flex flex-col bg-black landscape-short:flex-row lg:flex-row">
      {/* On a phone the video is pinned at the top at 16:9, edge to edge, and the details and comments scroll under it (like YouTube);
          a photo post keeps the taller frame, because portrait photos need the height. Wider screens put the details beside it. */}
      <div
        className={cn(
          "relative min-h-0 shrink-0 bg-black landscape-short:aspect-auto landscape-short:h-auto landscape-short:max-h-none landscape-short:min-w-0 landscape-short:flex-1 lg:aspect-auto lg:h-auto lg:max-h-none lg:flex-1",
          photo ? "h-[40dvh]" : "aspect-video max-h-[45dvh]",
        )}
      >
        {/* A video on a phone shows the minimize arrow instead of the X (`max-md:hidden`); every other case keeps the X. */}
        <button ref={closeRef} type="button" onClick={close} aria-label={photo ? "Close post" : "Close video"} title={photo ? "Close post" : "Close video"} className={cn(roundButton, "absolute left-3 top-3 z-10", !photo && "max-md:hidden")}>
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
        {photo ? null : (
          <button ref={minimizeRef} type="button" onClick={() => minimize(true)} aria-label="Minimize video" title="Minimize" className={cn(minimizeButton, "absolute left-1 top-1 z-10 md:hidden")}>
            <ChevronDown aria-hidden="true" strokeWidth={2.4} className="h-7 w-7 drop-shadow-[0_1px_2px_rgb(0_0_0/0.7)]" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setPanelOpen((open) => !open)}
          aria-label={panelOpen ? "Hide details and comments" : "Show details and comments"}
          aria-expanded={panelOpen}
          className={cn(roundButton, "absolute right-3 top-3 z-10 hidden landscape-short:flex lg:flex")}
        >
          {panelOpen ? <ChevronRight aria-hidden="true" className="h-5 w-5" /> : <ChevronLeft aria-hidden="true" className="h-5 w-5" />}
        </button>
        {photo ? (
          <PostMedia postId={clip.id} initial={clip.media ?? []} title={text.title} startIndex={startImage} />
        ) : (
          <VideoPlayer
            clipId={clip.id}
            title={text.title}
            active
            autoplay={clip.visibility === "public" || clip.isOwn}
            poster={clip.thumbnailUrl}
            source={playback}
            controllerRef={controller}
            variant="viewer"
            // Playing again clears the "on its way out" mark, in case the router reuses this viewer for the same clip.
            onPlay={() => {
              leaving.current = false;
            }}
            startAt={startAt}
            navigation={navigation}
          />
        )}
      </div>

      <aside
        // Following any link in the panel (More clips, a profile) stops the video immediately, before the next page arrives.
        onClickCapture={(event) => {
          if (!(event.target instanceof Element)) return;
          const link = event.target.closest("a[href]");
          const href = link?.getAttribute("href") ?? "";
          if (link && href && !href.startsWith("#") && link.getAttribute("target") !== "_blank") {
            controller.current?.stop();
            // A "More clips" row replaces this clip: keep the Previous / Next session going.
            const opened = viewerIdFromPath(href);
            if (opened) expectViewer(opened);
          }
        }}
        aria-label="Details and comments"
        className={cn(
          "min-h-0 flex-1 overflow-y-auto bg-background text-foreground landscape-short:w-[min(380px,42vw)] landscape-short:flex-none landscape-short:border-l lg:w-[420px] lg:flex-none lg:border-l",
          !panelOpen && "landscape-short:hidden lg:hidden",
        )}
      >
        <div className="px-4 pt-4">
          <header className="flex items-center gap-3">
            <ProfileHoverLink username={clip.username} href={`/profile/${clip.username}`} aria-label={`${clip.displayName}'s profile`} className="rounded-full">
              <Avatar src={clip.avatarUrl} name={clip.displayName} size={40} />
            </ProfileHoverLink>
            <div className="min-w-0 flex-1">
              <ProfileHoverLink username={clip.username} href={`/profile/${clip.username}`} className="block truncate font-semibold hover:underline">{clip.displayName}</ProfileHoverLink>
              <p className="truncate text-sm text-muted">
                @{clip.username} · <RelativeTime value={clip.createdAt} />
                {text.editedAt ? " · Edited" : ""}
              </p>
            </div>
            {clip.isOwn ? null : <FollowButton profileId={clip.userId} following={following} size="sm" />}
            <ClipMenu
              clip={{
                id: clip.id,
                userId: clip.userId,
                username: clip.username,
                title: text.title,
                description: text.description,
                heroTags: text.heroTags,
                visibility: clip.visibility,
                editableUntil: clip.editableUntil,
                kind: clip.kind,
              }}
              isOwn={clip.isOwn}
              commentsMode={clip.commentsMode}
              blocked={blocked}
              following={following}
              muted={muted}
              restricted={restricted}
              saved={saved}
              pinned={pinned}
              onSavedChange={setSaved}
              onPinnedChange={setPinned}
              onEdited={applyEdit}
              onDeleted={close}
            />
          </header>

          {pinned ? (
            <p className="mt-3 flex items-center gap-1.5 text-xs font-medium text-muted">
              <Pin aria-hidden="true" className="h-3 w-3" /> Pinned to the profile
            </p>
          ) : null}
          <h1 className={text.title ? "mt-3 break-words text-[17px] font-bold leading-6" : "sr-only"}>{text.title ? <LinkedText text={text.title} /> : "Photo post"}</h1>
          {clip.visibility !== "public" ? (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-card px-2.5 py-1 text-xs font-medium capitalize text-muted">
              <Lock aria-hidden="true" className="h-3 w-3" />
              {clip.visibility === "unlisted" ? "Unlisted · only people with the link" : "Private · only you"}
            </p>
          ) : null}
          {text.description ? <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-6"><LinkedText text={text.description} mentions /></p> : null}
          <HeroChips tags={text.heroTags} />

          {photo ? null : <MomentsPanel clipId={clip.id} initial={moments} isOwn={clip.isOwn} controller={controller} />}

          <div className="mt-3 flex items-center border-b pb-2">
            <div className="-ml-2.5 flex items-center">
              <LikeButton
                clipId={clip.id}
                liked={liked}
                count={clip.likesCount}
              />
              <button type="button" onClick={() => document.getElementById("comments")?.scrollIntoView({ behavior: "smooth" })} className="action-btn">
                <MessageCircle aria-hidden="true" className="h-[18px] w-[18px]" />
                <span className="sr-only">Comments</span>
                <span>{formatCount(commentsCount)}</span>
              </button>
              <ShareButton path={clipPath(clip)} compact />
            </div>
            {photo ? <span className="ml-auto" /> : <span className="ml-auto text-xs tabular-nums text-muted">{formatCount(clip.viewsCount)} views</span>}
            <BookmarkButton clipId={clip.id} saved={saved} onSavedChange={setSaved} className="-mr-2.5 ml-1" />
          </div>
        </div>

        {/* Comments under a video read the player's time and jump it; a photo post has no player, so its comments are never timed. */}
        <PlayerControllerContext.Provider value={photo ? null : controller}>{comments}</PlayerControllerContext.Provider>
        {related}
      </aside>
    </div>
  );
}
