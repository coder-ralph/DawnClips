"use client";

import { Pause, Play, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { MediaSpinner } from "@/components/ui/media-spinner";
import { claimMediaSession, pauseAllPlayers } from "@/components/video/video-player";
import { playLabel } from "@/lib/a11y-labels";
import { closeMini, registerMiniHandle, setMiniResume, useMini, type MiniSession } from "@/lib/mini-player";
import { fetchPlayback, forgetPlayback } from "@/lib/playback-cache";
import { useAutoplayNext } from "@/lib/player-prefs";
import { isRepeatTap } from "@/lib/player-touch";
import { clipPath } from "@/lib/routes";
import { useDelayedFlag } from "@/lib/use-delayed";
import { advanceTo, type PlaylistEntry } from "@/lib/viewer-playlist";
import { claimView, sendView } from "@/lib/view-session";

/** The same translucent round buttons the viewer uses over a picture. */
const roundButton =
  "pointer-events-auto flex h-11 w-11 touch-manipulation items-center justify-center rounded-full bg-black/45 text-white transition duration-150 hover:bg-black/65 motion-safe:active:scale-95 focus-visible:outline-white";

/**
 * The card appears under the finger that just pressed Minimize, and the browser can still deliver that touch's click to
 * whatever is there. A press this soon after the card appeared is that echo, not a choice, and is ignored.
 */
const SETTLE_MS = 450;
/** A press held longer than this, or dragged further than this many pixels, is not a tap on the picture. */
const HOLD_MS = 650;
const SLOP_PX = 10;

const heldTooLong = (since: number) => performance.now() - since > HOLD_MS;

/** Starts playback. A browser that refuses sound gets the same video muted instead of nothing. */
async function startPlaying(video: HTMLVideoElement) {
  try {
    await video.play();
  } catch {
    if (video.muted) return;
    video.muted = true;
    try {
      await video.play();
    } catch {
      // Blocked: the card shows Play and the person can press it.
    }
  }
}

/**
 * The card the clip viewer turns into when it is minimized (the down arrow, or the phone's back button): the video
 * keeps going, or stays paused, in the corner over the page behind. Tap the picture to open the clip again, ✕ to end it.
 * It sits above the bottom bar on a phone and in the bottom corner on a wide screen.
 *
 * It follows the viewer's Auto-play setting: off, the video loops; on, a video that ends moves on to the next clip (the
 * list the viewer had, see `queue`) in this same card, and stops at the end of that list.
 */
export function MiniPlayer() {
  const mini = useMini();
  // Leaving the app shell (sign-in, a hard page change) must not leave a stale card behind for the next visit.
  useEffect(() => closeMini, []);
  return mini ? <MiniCard key={mini.session} mini={mini} /> : null;
}

function MiniCard({ mini }: { mini: MiniSession }) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement>(null);
  const retried = useRef(false);
  const playStamp = useRef<number | null>(null);
  const watchedMs = useRef(0);
  // The viewer this card carries on from already reported (or deliberately skipped) the view, so the card starts covered.
  // A clip it moves on to by itself starts a new session (see advance).
  const viewCounted = useRef(true);
  const shownAt = useRef(0);
  const lastTap = useRef(0);
  const press = useRef<{ x: number; y: number; at: number; moved: boolean } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const stalled = useDelayedFlag(waiting);
  const [progress, setProgress] = useState(mini.at);
  const [duration, setDuration] = useState(0);
  // The clip the card is on: the one that was minimized, then each one Auto-play moves on to.
  const [clip, setClip] = useState({ id: mini.id, title: mini.title, url: mini.url, poster: mini.poster });
  const clipRef = useRef(clip);
  const queueRef = useRef<PlaylistEntry[] | null>(mini.queue);
  // Set while the card moves on to the next clip: whether to start it, and the speed to keep (a new source resets it).
  const moving = useRef<{ play: boolean; rate: number } | null>(null);
  const [autoplayNext] = useAutoplayNext();
  // Auto-play off (or a clip with no list, like a private one): loop. On: end, and move on if there is a next clip.
  const loop = !(autoplayNext && mini.queue !== null);

  /** Reports a view once a clip this card moved on to has really played for a few seconds (lib/view-session.ts). */
  function maybeCountView() {
    if (viewCounted.current) return;
    const stamp = playStamp.current;
    const played = watchedMs.current + (stamp === null ? 0 : performance.now() - stamp);
    const decision = claimView(clipRef.current.id, played, videoRef.current?.duration);
    if (decision === "wait") return;
    viewCounted.current = true;
    if (decision === "send") sendView(clipRef.current.id);
  }

  /** Sends how long this card played, so creators' watch time still counts after the viewer was minimized. */
  function flushWatch() {
    viewCounted.current = false;
    if (playStamp.current !== null) {
      watchedMs.current += performance.now() - playStamp.current;
      playStamp.current = null;
    }
    const seconds = Math.round(watchedMs.current / 1000);
    watchedMs.current = 0;
    if (seconds < 2 || typeof navigator.sendBeacon !== "function") return;
    navigator.sendBeacon(`/api/clips/${clipRef.current.id}/watch`, new Blob([JSON.stringify({ seconds })], { type: "application/json" }));
  }

  // Carry on from the second the viewer was at: playing stays playing, paused stays paused.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    // The cleanup below clears the src; React's development double-run of effects must find it again.
    if (!video.getAttribute("src")) video.setAttribute("src", mini.url);
    video.muted = mini.muted;
    video.volume = mini.volume;
    video.playbackRate = mini.rate;
    const begin = () => {
      if (mini.at > 0) video.currentTime = Math.min(mini.at, Number.isFinite(video.duration) ? video.duration : mini.at);
      if (mini.playing) void startPlaying(video);
    };
    if (video.readyState >= 1) begin();
    else video.addEventListener("loadedmetadata", begin, { once: true });
    return () => {
      video.removeEventListener("loadedmetadata", begin);
      video.pause();
      video.removeAttribute("src");
      video.load();
      flushWatch();
    };
    // The card is keyed by its session: these values never change while it is mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () =>
      registerMiniHandle({
        pause: () => videoRef.current?.pause(),
      }),
    [],
  );

  // Lock-screen and notification controls follow the card while it plays.
  useEffect(() => {
    const video = videoRef.current;
    if (!playing || !video) return;
    return claimMediaSession(video, clip.title, clip.poster);
  }, [playing, clip.title, clip.poster]);

  useEffect(() => {
    window.addEventListener("pagehide", flushWatch);
    return () => window.removeEventListener("pagehide", flushWatch);
  }, []);

  useEffect(() => {
    shownAt.current = performance.now();
  }, []);

  /** One real press at a time: not the echo of the press that opened the card, and not the same press twice. */
  function accepted() {
    const now = performance.now();
    if (shownAt.current > 0 && now - shownAt.current < SETTLE_MS) return false;
    if (isRepeatTap(lastTap.current, now)) return false;
    lastTap.current = now;
    return true;
  }

  function toggle() {
    if (!accepted()) return;
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) void startPlaying(video);
    else video.pause();
  }

  function close() {
    if (!accepted()) return;
    closeMini();
  }

  /** The picture opens the clip on a clean tap only: not a drag that started on it, and not a long press. */
  function onPictureClick() {
    const down = press.current;
    press.current = null;
    if (down && (down.moved || heldTooLong(down.at))) return;
    if (!accepted()) return;
    expand();
  }

  /** Auto-play: the clip ended, so the card carries on with the next one in the list, keeping sound and speed. */
  async function advance() {
    const next = queueRef.current?.[0];
    const video = videoRef.current;
    if (!next || !video) return;
    setWaiting(true);
    const result = await fetchPlayback(next.id);
    const still = videoRef.current;
    if (!still) return;
    if ("error" in result) {
      setWaiting(false);
      return;
    }
    queueRef.current = (queueRef.current ?? []).slice(1);
    advanceTo(next);
    retried.current = false;
    // The same rules as any clip opened one after another in the viewer: the "Auto-play" setting and reduced motion apply.
    let allowed = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    try {
      if (window.localStorage.getItem("dawnclips:autoplay") === "0") allowed = false;
    } catch {
      // Storage can be unavailable; the default (play) stands.
    }
    moving.current = { play: allowed, rate: still.playbackRate };
    // The clip that was playing ends its session here (its watch time is sent for it, and the next clip starts a new session that
    // is reported as a view once it has really played, not when it is queued).
    flushWatch();
    const nextClip = { id: next.id, title: next.title, url: result.playback.url, poster: result.playback.poster ?? next.thumbnailUrl ?? null };
    clipRef.current = nextClip;
    setClip(nextClip);
    setProgress(0);
    setDuration(0);
  }

  // A new source went in (see advance): start it once it can, at the speed it had.
  useEffect(() => {
    const video = videoRef.current;
    const carry = moving.current;
    if (!video || !carry) return;
    moving.current = null;
    const begin = () => {
      video.playbackRate = carry.rate;
      if (carry.play) void startPlaying(video);
      else setWaiting(false);
    };
    if (video.readyState >= 1) begin();
    else video.addEventListener("loadedmetadata", begin, { once: true });
    return () => video.removeEventListener("loadedmetadata", begin);
  }, [clip.url]);

  /** Opens the clip again where it is now, playing or paused as it is now (the viewer reads this, see lib/mini-player.ts). */
  function expand() {
    const video = videoRef.current;
    const at = video?.currentTime ?? mini.at;
    const wasPlaying = Boolean(video && !video.paused && !video.ended);
    video?.pause();
    setMiniResume({ id: clipRef.current.id, at, playing: wasPlaying, muted: video?.muted ?? mini.muted, volume: video?.volume ?? mini.volume, rate: video?.playbackRate ?? mini.rate });
    router.push(clipPath({ id: clipRef.current.id, kind: "video" }));
  }

  /** A signed address that stopped working: ask once for a fresh one and carry on from the same second. */
  async function recover() {
    const video = videoRef.current;
    if (!video || retried.current) return;
    retried.current = true;
    const resumeAt = video.currentTime || mini.at;
    const wasPlaying = !video.paused;
    const id = clipRef.current.id;
    forgetPlayback(id);
    const result = await fetchPlayback(id, true);
    if (!videoRef.current || "error" in result) return;
    video.addEventListener(
      "loadedmetadata",
      () => {
        video.currentTime = resumeAt;
        if (wasPlaying) void startPlaying(video);
      },
      { once: true },
    );
    video.src = result.playback.url;
  }

  const percent = duration ? Math.min(100, (progress / duration) * 100) : 0;

  return (
    <section
      aria-label="Mini player"
      className="fixed bottom-[calc(3.5rem+env(safe-area-inset-bottom)+0.75rem)] right-3 z-30 touch-manipulation select-none [-webkit-touch-callout:none] w-[min(56vw,17rem)] overflow-hidden rounded-xl bg-black text-white shadow-xl ring-1 ring-white/10 md:bottom-4 md:right-4 md:w-80"
    >
      <div className="relative aspect-video">
        <video
          ref={videoRef}
          src={clip.url}
          poster={clip.poster ?? undefined}
          preload="auto"
          playsInline
          muted={mini.muted}
          loop={loop}
          className="h-full w-full object-contain"
          onPlay={() => {
            // One clip at a time: anything else that is playing makes way, as in the viewer.
            pauseAllPlayers();
            setPlaying(true);
            playStamp.current = performance.now();
          }}
          onPause={() => {
            setWaiting(false);
            setPlaying(false);
            if (playStamp.current !== null) {
              watchedMs.current += performance.now() - playStamp.current;
              playStamp.current = null;
            }
          }}
          onEnded={() => {
            setPlaying(false);
            maybeCountView();
            flushWatch();
            if (autoplayNext && queueRef.current?.length) void advance();
          }}
          onWaiting={(event) => {
            if (!event.currentTarget.paused) setWaiting(true);
          }}
          onStalled={(event) => {
            if (!event.currentTarget.paused) setWaiting(true);
          }}
          onPlaying={() => setWaiting(false)}
          onCanPlay={() => setWaiting(false)}
          onSeeked={() => setWaiting(false)}
          onTimeUpdate={(event) => {
            setProgress(event.currentTarget.currentTime);
            maybeCountView();
          }}
          onDurationChange={(event) => setDuration(event.currentTarget.duration || 0)}
          onError={() => {
            setWaiting(false);
            void recover();
          }}
        />

        {/* Tapping the picture opens the clip again. The two buttons sit on top of it. */}
        <button
          type="button"
          onPointerDown={(event) => {
            press.current = { x: event.clientX, y: event.clientY, at: performance.now(), moved: false };
          }}
          onPointerMove={(event) => {
            const down = press.current;
            if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > SLOP_PX) down.moved = true;
          }}
          onClick={onPictureClick}
          aria-label={`Open ${clip.title || "video"}`}
          title="Open video"
          className="absolute inset-0 cursor-pointer touch-manipulation focus-visible:outline-white"
        />

        {stalled && playing ? <MediaSpinner label="Loading video" /> : null}

        <div className="pointer-events-none absolute inset-0 flex items-center justify-between px-2">
          <button type="button" onClick={toggle} aria-label={playLabel(playing)} title={playLabel(playing)} className={roundButton}>
            {playing ? <Pause aria-hidden="true" className="h-5 w-5" fill="currentColor" /> : <Play aria-hidden="true" className="ml-0.5 h-5 w-5" fill="currentColor" />}
          </button>
          <button type="button" onClick={close} aria-label="Close mini player" title="Close" className={roundButton}>
            <X aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>

        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-white/25">
          <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
        </div>
      </div>
    </section>
  );
}
