"use client";

import { Pause, Play, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { MediaSpinner } from "@/components/ui/media-spinner";
import { claimMediaSession, pauseAllPlayers } from "@/components/video/video-player";
import { playLabel } from "@/lib/a11y-labels";
import { closeMini, registerMiniHandle, setMiniResume, useMini, type MiniSession } from "@/lib/mini-player";
import { fetchPlayback, forgetPlayback } from "@/lib/playback-cache";
import { clipPath } from "@/lib/routes";
import { useDelayedFlag } from "@/lib/use-delayed";

/** The same translucent round buttons the viewer uses over a picture. */
const roundButton =
  "pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition duration-150 hover:bg-neutral-700/85 motion-safe:active:scale-95 focus-visible:outline-white";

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
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const stalled = useDelayedFlag(waiting);
  const [progress, setProgress] = useState(mini.at);
  const [duration, setDuration] = useState(0);

  /** Sends how long this card played, so creators' watch time still counts after the viewer was minimized. */
  function flushWatch() {
    if (playStamp.current !== null) {
      watchedMs.current += performance.now() - playStamp.current;
      playStamp.current = null;
    }
    const seconds = Math.round(watchedMs.current / 1000);
    watchedMs.current = 0;
    if (seconds < 2 || typeof navigator.sendBeacon !== "function") return;
    navigator.sendBeacon(`/api/clips/${mini.id}/watch`, new Blob([JSON.stringify({ seconds })], { type: "application/json" }));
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
    return claimMediaSession(video, mini.title, mini.poster);
  }, [playing, mini.title, mini.poster]);

  useEffect(() => {
    window.addEventListener("pagehide", flushWatch);
    return () => window.removeEventListener("pagehide", flushWatch);
    // flushWatch only touches refs and the stable clip id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggle() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void startPlaying(video);
    else video.pause();
  }

  /** Opens the clip again where it is now, playing or paused as it is now (the viewer reads this, see lib/mini-player.ts). */
  function expand() {
    const video = videoRef.current;
    const at = video?.currentTime ?? mini.at;
    const wasPlaying = Boolean(video && !video.paused && !video.ended);
    video?.pause();
    setMiniResume({ id: mini.id, at, playing: wasPlaying, muted: video?.muted ?? mini.muted, volume: video?.volume ?? mini.volume, rate: video?.playbackRate ?? mini.rate });
    router.push(clipPath({ id: mini.id, kind: "video" }));
  }

  /** A signed address that stopped working: ask once for a fresh one and carry on from the same second. */
  async function recover() {
    const video = videoRef.current;
    if (!video || retried.current) return;
    retried.current = true;
    const resumeAt = video.currentTime || mini.at;
    const wasPlaying = !video.paused;
    forgetPlayback(mini.id);
    const result = await fetchPlayback(mini.id, true);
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
      className="fixed bottom-[calc(3.5rem+env(safe-area-inset-bottom)+0.75rem)] right-3 z-30 w-[min(56vw,17rem)] overflow-hidden rounded-xl bg-black text-white shadow-xl ring-1 ring-white/10 md:bottom-4 md:right-4 md:w-80"
    >
      <div className="relative aspect-video">
        <video
          ref={videoRef}
          src={mini.url}
          poster={mini.poster ?? undefined}
          preload="auto"
          playsInline
          muted={mini.muted}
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
            flushWatch();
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
          onTimeUpdate={(event) => setProgress(event.currentTarget.currentTime)}
          onDurationChange={(event) => setDuration(event.currentTarget.duration || 0)}
          onError={() => {
            setWaiting(false);
            void recover();
          }}
        />

        {/* Tapping the picture opens the clip again. The two buttons sit on top of it. */}
        <button type="button" onClick={expand} aria-label={`Open ${mini.title || "video"}`} title="Open video" className="absolute inset-0 cursor-pointer focus-visible:outline-white" />

        {stalled && playing ? <MediaSpinner label="Loading video" /> : null}

        <div className="pointer-events-none absolute inset-0 flex items-center justify-between px-2">
          <button type="button" onClick={toggle} aria-label={playLabel(playing)} title={playLabel(playing)} className={roundButton}>
            {playing ? <Pause aria-hidden="true" className="h-5 w-5" fill="currentColor" /> : <Play aria-hidden="true" className="ml-0.5 h-5 w-5" fill="currentColor" />}
          </button>
          <button type="button" onClick={closeMini} aria-label="Close mini player" title="Close" className={roundButton}>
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
