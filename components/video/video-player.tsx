"use client";

import { ChevronLeft, ChevronRight, Loader2, Maximize, Minimize, Pause, Play, Volume1, Volume2, VolumeX } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore } from "react";
import { MediaSpinner } from "@/components/ui/media-spinner";
import { audioLabel, playLabel } from "@/lib/a11y-labels";
import { forgetPlayback, fetchPlayback, getCachedPlayback, rememberPlayback, type Playback } from "@/lib/playback-cache";
import { isEditableTarget, playerShortcut } from "@/lib/player-keys";
import { getSessionSound, requestFullscreenResume, setSessionSound, takeFullscreenResume, useMutedPreference } from "@/lib/player-prefs";
import { useDelayedFlag } from "@/lib/use-delayed";
import { formatDuration } from "@/lib/video";
import { cn } from "@/lib/utils";

/** Imperative handle for pages that jump to moments in the clip. */
export type PlayerController = { seek: (seconds: number) => void; currentTime: () => number; stop: () => void };

export const playbackRates = [1, 1.25, 1.5, 1.75, 2] as const;

/**
 * Every mounted player registers here. When one starts playing, all the others are paused,
 * so only one clip is ever playing at a time (scroll, click or keyboard).
 */
const players = new Set<HTMLVideoElement>();

/** Pauses every mounted player (opening the viewer, following a link inside it). Sound settings are left alone. */
export function pauseAllPlayers() {
  for (const video of players) video.pause();
}

/** The element that currently owns the lock-screen / notification media controls. */
let mediaOwner: HTMLVideoElement | null = null;

/** The first frame is painted by loading the file at 0.001s, so a card never shows a black box. */
const previewSource = (url: string) => `${url}#t=0.001`;

/** Listening for sound is only allowed without a gesture once the visitor has interacted with the page. */
function mayPlayWithSound() {
  const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
  return Boolean(activation?.hasBeenActive);
}

const rateLabel = (rate: number) => `${rate}x`;

type FullscreenVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

const subscribeNothing = () => () => undefined;
/** Full screen is offered where the browser has it: the Fullscreen API, or the native player on an iPhone. */
const fullscreenSupported = () =>
  typeof document !== "undefined" && (Boolean(document.fullscreenEnabled) || "webkitEnterFullscreen" in HTMLVideoElement.prototype);

/** White text with a soft shadow, so the time and speed stay readable over a bright picture. */
const controlText = "font-sans text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.65)]";

/** Previous / next arrows on the left and right edge of the picture. */
const arrowButton =
  "absolute top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition-opacity hover:bg-black/75 focus-visible:outline-white disabled:cursor-default disabled:hover:bg-black/55";

/** Where the arrows lead. A missing handler shows that arrow dimmed and disabled (nothing before / after this clip). */
export type PlayerNavigation = { onPrevious?: () => void; onNext?: () => void };

/** Vertical volume track (Threads style). Drag, click or use the arrow keys. */
function VerticalVolume({ value, onChange }: { value: number; onChange: (next: number) => void }) {
  const track = useRef<HTMLDivElement>(null);

  function fromPointer(event: React.PointerEvent<HTMLDivElement>) {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || rect.height === 0) return;
    onChange(Math.min(1, Math.max(0, 1 - (event.clientY - rect.top) / rect.height)));
  }

  return (
    <div
      ref={track}
      role="slider"
      tabIndex={0}
      aria-label="Adjust volume"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={`${Math.round(value * 100)}%`}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        fromPointer(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) fromPointer(event);
      }}
      onKeyDown={(event) => {
        const step = event.key === "ArrowUp" || event.key === "ArrowRight" ? 0.05 : event.key === "ArrowDown" || event.key === "ArrowLeft" ? -0.05 : 0;
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        onChange(Math.min(1, Math.max(0, value + step)));
      }}
      className="relative mx-auto h-24 w-6 cursor-pointer touch-none"
    >
      <div className="absolute inset-y-1 left-1/2 w-[3px] -translate-x-1/2 rounded-full bg-white/30" />
      <div className="absolute bottom-1 left-1/2 w-[3px] -translate-x-1/2 rounded-full bg-accent" style={{ height: `calc((100% - 8px) * ${value})` }} />
      <div
        className="absolute left-1/2 h-3 w-3 -translate-x-1/2 translate-y-1/2 rounded-full bg-white shadow"
        style={{ bottom: `calc(4px + (100% - 8px) * ${value})` }}
      />
    </div>
  );
}

export function VideoPlayer({
  clipId,
  title,
  active,
  autoplay,
  poster,
  source,
  onPlay,
  onOpen,
  startAt = 0,
  controllerRef,
  variant = "inline",
  bleed = false,
  allowFullscreen,
  navigation,
}: {
  clipId: string;
  title: string;
  active: boolean;
  autoplay: boolean;
  /** Public poster image from the clip row; shown before the playback URL is fetched. */
  poster?: string | null;
  /**
   * Video URL the page already knows (a public clip's stable URL, or one signed while the page rendered).
   * With it the player never waits for the playback API: the video starts loading as soon as the page does.
   */
  source?: Playback | null;
  onPlay?: () => void;
  /** When set, clicking the picture opens the viewer at the current playback position. */
  onOpen?: (currentTime: number) => void;
  /** Playback position to restore when this player is mounted in the viewer. */
  startAt?: number;
  controllerRef?: React.Ref<PlayerController>;
  /** "viewer" fills its parent (media viewer); "inline" is a 16:9 card. */
  variant?: "inline" | "viewer";
  /** Inline only: on a phone the picture runs to both screen edges, without rounded corners (from `sm` up it is a rounded card). */
  bleed?: boolean;
  /** Offers full screen (button and F). The clip viewer does by default; a card in a list does not. */
  allowFullscreen?: boolean;
  /** Viewer only: Previous / Next video arrows at the left and right edge of the picture. */
  navigation?: PlayerNavigation | null;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const counted = useRef(false);
  const pendingSeek = useRef<number | null>(startAt > 0 ? startAt : null);
  const volumeHover = useRef(false);
  const playStamp = useRef<number | null>(null);
  const watchedMs = useRef(0);
  const activeRef = useRef(active);
  const aliveRef = useRef(true);
  const pausedWhileHidden = useRef(false);
  // A URL that failed once is re-requested from the API (signed at the exact current time) before giving up.
  const retried = useRef(false);
  const needFresh = useRef(false);
  const [playback, setPlaybackState] = useState<Playback | null>(() => source ?? getCachedPlayback(clipId));
  // Event handlers and async code read the latest URL here instead of from a stale render.
  const playbackRef = useRef<Playback | null>(playback);
  function setPlayback(next: Playback | null) {
    playbackRef.current = next;
    setPlaybackState(next);
  }
  // The src React renders is fixed at mount (the URL the page already knew, so the browser can start loading with
  // the HTML). Every later change goes through attachSource(): React rewriting the attribute with the same value
  // would restart the load and interrupt a play() that had just started.
  const [initialSrc] = useState(() => (playback ? previewSource(playback.url) : undefined));
  // True once the card is within a screen or so of the viewport: only then does its video start loading metadata.
  const [near, setNear] = useState(false);
  const [playing, setPlaying] = useState(false);
  // Only used when the visitor presses Play: the "start with sound" setting. Toggling the speaker never writes it.
  const [preferMuted] = useMutedPreference();
  // Mirrors the element. Which clips start with sound is decided by the shared session setting (see play()).
  const [muted, setMutedState] = useState(true);
  const [volume, setVolume] = useState(() => getSessionSound().volume);
  const [rate, setRate] = useState<number>(1);
  const [menu, setMenu] = useState<"volume" | "speed" | null>(null);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState("");
  // True while the person is waiting for the video (the playback address, the first bytes, or a stall while playing).
  // The spinner only appears if the wait lasts: nothing flashes on a fast connection.
  const [waiting, setWaiting] = useState(false);
  const stalled = useDelayedFlag(waiting);
  const [recent, setRecent] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const viewer = variant === "viewer";
  const fullscreenAllowed = allowFullscreen ?? viewer;
  const canFullscreen = useSyncExternalStore(subscribeNothing, fullscreenSupported, () => false) && fullscreenAllowed;

  /** Sends how long this play session lasted so creators can see watch time in Insights. */
  function flushWatch() {
    if (playStamp.current !== null) {
      watchedMs.current += performance.now() - playStamp.current;
      playStamp.current = null;
    }
    const seconds = Math.round(watchedMs.current / 1000);
    watchedMs.current = 0;
    if (seconds < 2 || typeof navigator.sendBeacon !== "function") return;
    navigator.sendBeacon(`/api/clips/${clipId}/watch`, new Blob([JSON.stringify({ seconds })], { type: "application/json" }));
  }

  /** Pauses this player (scrolled away). Sound is a session setting, so nothing is muted here. */
  function pauseNow() {
    videoRef.current?.pause();
    setMenu(null);
    flushWatch();
  }

  // Losing the active spot pauses this player. The element's own events update the UI state.
  useEffect(() => {
    activeRef.current = active;
    if (!active) {
      videoRef.current?.pause();
      flushWatch();
    }
    // flushWatch only reads refs and the stable clip id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (!active) setMenu(null);
  }

  // Registers the element. On unmount (closing the viewer, opening another clip, leaving the page) the
  // video is stopped and its file released: a removed <video> element would otherwise keep playing.
  useEffect(() => {
    const video = videoRef.current;
    aliveRef.current = true;
    if (!video) return;
    players.add(video);
    // The cleanup below clears the src React rendered. React's development double-run of effects would then leave
    // a card without its video URL, so put it back when this effect starts again.
    if (playbackRef.current && !video.getAttribute("src")) video.setAttribute("src", previewSource(playbackRef.current.url));
    return () => {
      aliveRef.current = false;
      players.delete(video);
      video.pause();
      video.muted = true;
      video.removeAttribute("src");
      video.load();
    };
  }, []);

  // Leaving the screen pauses the clip, even if the parent never reports it.
  useEffect(() => {
    const node = containerRef.current;
    if (!node || viewer || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.intersectionRatio < 0.2)) {
          const video = videoRef.current;
          if (video && !video.paused) pauseNow();
        }
      },
      { threshold: [0, 0.2] },
    );
    observer.observe(node);
    return () => observer.disconnect();
    // pauseNow only touches refs, setState and the stable clip id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, clipId]);

  // Share what the page already knows with the rest of the tab: the viewer opened from this card reuses it.
  useEffect(() => {
    if (source) rememberPlayback(clipId, source);
  }, [clipId, source]);

  // Cards start loading their video metadata a little before they scroll into view, never all at once on mount.
  useEffect(() => {
    const node = containerRef.current;
    if (!node || near || viewer) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          setNear(true);
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [near, viewer]);

  // No poster image and no URL yet? Fetch the playback URL shortly before the card scrolls into view so the
  // first video frame can act as the preview.
  const needsPreview = !(playback?.poster ?? poster);
  useEffect(() => {
    const node = containerRef.current;
    if (!node || !needsPreview || playback || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void loadSource();
        }
      },
      { rootMargin: "300px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
    // loadSource only reads state that is current when the observer fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsPreview, playback, clipId]);

  // Switching tabs, windows or Chrome profiles: a clip playing with sound keeps playing in the background,
  // like any media tab. A silent clip has nothing to listen to, so it pauses and resumes when the tab returns.
  useEffect(() => {
    const onVisibility = () => {
      const video = videoRef.current;
      if (!video) return;
      if (document.visibilityState === "hidden") {
        if (!video.paused && video.muted) {
          pausedWhileHidden.current = true;
          video.pause();
          flushWatch();
        }
      } else if (pausedWhileHidden.current) {
        pausedWhileHidden.current = false;
        if (activeRef.current && aliveRef.current) void video.play().catch(() => undefined);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flushWatch);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flushWatch);
      window.clearTimeout(hideTimer.current);
      flushWatch();
    };
    // flushWatch only touches refs and the stable clip id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Lets the OS and the browser treat this as media: lock-screen and notification controls, and a
  // tab that is not throttled like an idle page when it plays with sound.
  useEffect(() => {
    const video = videoRef.current;
    if (!playing || !video || !("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    mediaOwner = video;
    try {
      const art = playback?.poster ?? poster;
      session.metadata = new MediaMetadata({
        title,
        artist: "DawnClips",
        artwork: art ? [{ src: art, sizes: "640x360", type: "image/jpeg" }] : [],
      });
      session.playbackState = "playing";
      session.setActionHandler("play", () => void video.play().catch(() => undefined));
      session.setActionHandler("pause", () => video.pause());
    } catch {
      // Media Session is optional; playback works without it.
    }
    return () => {
      if (mediaOwner !== video) return;
      mediaOwner = null;
      try {
        session.playbackState = "paused";
        session.setActionHandler("play", null);
        session.setActionHandler("pause", null);
      } catch {
        // ignore
      }
    };
  }, [playing, title, poster, playback?.poster]);

  // The volume slider opens on hover over the speaker control. On touch devices,
  // tapping the speaker opens it temporarily; hovering keeps it open.
  useEffect(() => {
    if (menu !== "volume") return;
    const timer = window.setTimeout(() => {
      if (!volumeHover.current) setMenu(null);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [menu, volume]);

  // A viewer is mounted separately from the feed card. Preserve the requested
  // timestamp and apply it as soon as metadata is available.
  useEffect(() => {
    if (!Number.isFinite(startAt) || startAt <= 0) return;
    const video = videoRef.current;
    pendingSeek.current = startAt;
    if (video && video.readyState >= 1) {
      video.currentTime = Math.min(startAt, video.duration || startAt);
      pendingSeek.current = null;
    }
  }, [startAt]);

  // Close the speed / volume popover on an outside press or Escape.
  useEffect(() => {
    if (!menu) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      const inside = target instanceof Node && Array.from(containerRef.current?.querySelectorAll("[data-popover]") ?? []).some((node) => node.contains(target));
      if (!inside) setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setMenu(null);
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [menu]);

  function poke() {
    setRecent(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setRecent(false), 2500);
  }

  /** Points the element at a playback URL, once. Nothing happens if it already has it. */
  function attachSource(next: Playback) {
    const video = videoRef.current;
    const wanted = previewSource(next.url);
    if (video && video.getAttribute("src") !== wanted) video.src = wanted;
  }

  async function loadSource(force = false) {
    if (playbackRef.current && !force) return playbackRef.current;
    setError("");
    // One shared request per clip: a card and the viewer opened from it never ask twice.
    const result = await fetchPlayback(clipId, force || needFresh.current);
    needFresh.current = false;
    if ("error" in result) {
      setError(result.error === "network" ? "Could not reach the video. Check your connection." : "This video cannot be played.");
      return null;
    }
    setPlayback(result.playback);
    attachSource(result.playback);
    return result.playback;
  }

  /**
   * Starts playback. Autoplay (no gesture) always starts muted, except in the viewer, which the
   * visitor opened with a click. A manual play (a click or key press) honours the "start with
   * sound" setting. If the browser refuses sound, it retries muted instead of showing an error.
   */
  async function play(fromGesture = false) {
    setWaiting(true);
    try {
      await startPlayback(fromGesture);
    } finally {
      setWaiting(false);
    }
  }

  async function startPlayback(fromGesture: boolean) {
    setError("");
    const source = await loadSource();
    const video = videoRef.current;
    // The player may have been closed while the playback URL was loading.
    if (!source || !video || !aliveRef.current) return;
    // Scrolled away while the playback URL was loading: stay paused.
    if (!fromGesture && !activeRef.current) return;
    // Set the source directly so playback does not wait for another React render.
    attachSource(source);

    // If this viewer was opened from a feed card, wait for metadata and seek
    // before starting playback so it never flashes or plays from the beginning.
    if (pendingSeek.current !== null) {
      if (video.readyState < 1) {
        await new Promise<void>((resolve) => {
          const finish = () => resolve();
          video.addEventListener("loadedmetadata", finish, { once: true });
          video.addEventListener("error", finish, { once: true });
        });
      }
      if (!aliveRef.current) return;
      if (pendingSeek.current !== null && video.readyState >= 1) {
        const target = pendingSeek.current;
        video.currentTime = Math.min(target, video.duration || target);
        pendingSeek.current = null;
      }
    }

    video.playbackRate = rate;
    // Sound follows the speaker the visitor last chose, for every clip and every return to a clip.
    // Before they have chosen: feed autoplay is muted, the viewer (opened with a click) has sound,
    // and a manual play follows the "Start muted" setting.
    const session = getSessionSound();
    const wantsSound = session.on ?? (viewer || (fromGesture && !preferMuted));
    video.volume = session.volume;
    video.muted = !(wantsSound && mayPlayWithSound());
    try {
      await video.play();
    } catch {
      if (!video.muted) {
        video.muted = true;
        try {
          await video.play();
        } catch {
          if (fromGesture) setError("Playback was blocked by the browser. Press play to try again.");
          return;
        }
      } else {
        if (fromGesture) setError("Playback was blocked by the browser. Press play to try again.");
        return;
      }
    }
    if (!aliveRef.current || (!fromGesture && !activeRef.current)) {
      video.pause();
      return;
    }
    setPlaying(true);
    onPlay?.();
    if (!counted.current) {
      counted.current = true;
      void fetch(`/api/clips/${clipId}/view`, { method: "POST" });
    }
  }

  function toggle() {
    if (playing) videoRef.current?.pause();
    else void play(true);
  }

  /** Mutes or unmutes. Only the sound changes: the volume slider is not opened. The choice sticks for the visit. */
  function toggleMute() {
    const video = videoRef.current;
    if (!video) return;
    const next = !video.muted;
    let level = getSessionSound().volume;
    if (!next && (level === 0 || video.volume === 0)) level = 1;
    video.muted = next;
    video.volume = level;
    setVolume(level);
    setMutedState(next);
    setSessionSound({ on: !next, volume: level });
  }

  function changeVolume(next: number) {
    const video = videoRef.current;
    setVolume(next);
    if (video) {
      video.volume = next;
      video.muted = next === 0;
      setMutedState(next === 0);
    }
    setSessionSound({ on: next > 0, volume: next });
  }

  function changeRate(next: number) {
    setRate(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
    setMenu(null);
  }

  /** Full screen for the whole player (picture and controls), or the native player where only that exists (iPhone). */
  async function toggleFullscreen() {
    const node = containerRef.current;
    if (!node) return;
    try {
      if (document.fullscreenElement === node) await document.exitFullscreen();
      else if (document.fullscreenEnabled && node.requestFullscreen) await node.requestFullscreen({ navigationUI: "hide" });
      else (videoRef.current as FullscreenVideo | null)?.webkitEnterFullscreen?.();
    } catch {
      // The browser said no (an embed without the fullscreen permission, or no recent click or key press): stay as is.
    }
  }

  /** Previous / Next. From full screen, the next player is asked to carry on in full screen (see player-prefs). */
  function navigate(go?: () => void) {
    if (!go) return;
    if (document.fullscreenElement === containerRef.current) requestFullscreenResume();
    go();
  }

  /** Clicking the picture opens the viewer at this timestamp, or toggles playback. */
  function onSurfaceClick() {
    if (onOpen) {
      onOpen(videoRef.current?.currentTime ?? 0);
      return;
    }
    toggle();
  }

  useImperativeHandle(controllerRef, () => ({
    seek(seconds: number) {
      const video = videoRef.current;
      if (video && video.readyState >= 1) {
        video.currentTime = seconds;
        if (video.paused) void play(true);
        return;
      }
      pendingSeek.current = seconds;
      void play(true);
    },
    currentTime: () => videoRef.current?.currentTime ?? 0,
    /** Pause and rewind (used when the viewer is closed). */
    stop() {
      const video = videoRef.current;
      if (video) {
        video.pause();
        if (video.readyState >= 1) video.currentTime = 0;
      }
      setProgress(0);
      setMenu(null);
      flushWatch();
    },
  }));

  useEffect(() => {
    if (!active || !autoplay) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (window.localStorage.getItem("dawnclips:autoplay") === "0") return;
    const timer = window.setTimeout(() => {
      void play(false);
    }, 0);
    return () => window.clearTimeout(timer);
    // Playback starts after the effect so state updates are not synchronous.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, autoplay, clipId]);

  // Full screen follows the browser: Esc and the system back gesture leave it too. A landscape clip turns a phone
  // sideways while it is full screen, where the browser allows that (Android Chrome); other browsers ignore the request.
  useEffect(() => {
    const node = containerRef.current;
    const orientation = typeof screen === "undefined" ? undefined : (screen.orientation as (ScreenOrientation & { lock?: (type: string) => Promise<void> }) | undefined);
    const onChange = () => {
      const on = document.fullscreenElement === node;
      setFullscreen(on);
      try {
        if (!on) orientation?.unlock?.();
        else if (videoRef.current && videoRef.current.videoWidth > videoRef.current.videoHeight) void orientation?.lock?.("landscape").catch(() => undefined);
      } catch {
        // Orientation lock is optional.
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Coming from Next / Previous while full screen: carry on in full screen.
  useEffect(() => {
    const node = containerRef.current;
    if (!viewer || !node || !takeFullscreenResume()) return;
    void (async () => {
      try {
        // The previous clip's player stays mounted but hidden and would stay on the full screen stack, so one press of
        // "exit" would only reveal it. Leave full screen first, then enter again with this player.
        if (document.fullscreenElement && document.fullscreenElement !== node) await document.exitFullscreen();
        await node.requestFullscreen?.({ navigationUI: "hide" });
      } catch {
        // The browser said no (the activation window ran out): stay in the viewer.
      }
    })();
  }, [viewer]);

  // K, M and F work from anywhere on the page, not only while the player has focus: in the viewer always, in a list for
  // the clip that is active (the one most in view), and for any player that has focus. Never while typing or with a
  // menu or dialog open (see lib/player-keys.ts). The handlers are read from a ref so they always see the latest state.
  const actions = useRef({ toggle, toggleMute, toggleFullscreen, poke });
  useEffect(() => {
    actions.current = { toggle, toggleMute, toggleFullscreen, poke };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const shortcut = playerShortcut(event);
      if (!shortcut || isEditableTarget(event.target)) return;
      // A card in a list has no full screen: F is left to the browser there.
      if (shortcut === "fullscreen" && !fullscreenAllowed) return;
      if (document.querySelector('[role="menu"], dialog[open]')) return;
      const node = containerRef.current;
      // A viewer that was closed can stay mounted but hidden (the router keeps recent pages): it must not react.
      if (!node || node.getClientRects().length === 0) return;
      const focusedHere = Boolean(document.activeElement && node.contains(document.activeElement));
      // While the viewer is open it owns the keyboard, so the card behind it stays quiet.
      const viewerOpen = Array.from(document.querySelectorAll("[data-media-viewer]")).some((viewerNode) => viewerNode.getClientRects().length > 0);
      const feedOwns = activeRef.current && !viewerOpen;
      if (!(viewer || feedOwns || focusedHere)) return;
      event.preventDefault();
      actions.current.poke();
      if (shortcut === "toggle") actions.current.toggle();
      else if (shortcut === "mute") actions.current.toggleMute();
      else void actions.current.toggleFullscreen();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewer, fullscreenAllowed]);

  function seekBy(seconds: number) {
    const video = videoRef.current;
    if (!video || !duration) return;
    video.currentTime = Math.min(duration, Math.max(0, video.currentTime + seconds));
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    poke();
    switch (event.key) {
      case " ":
        event.preventDefault();
        toggle();
        break;
      case "ArrowUp":
      case "ArrowDown": {
        event.preventDefault();
        const base = muted ? 0 : volume;
        changeVolume(Math.min(1, Math.max(0, Math.round((base + (event.key === "ArrowUp" ? 0.1 : -0.1)) * 100) / 100)));
        setMenu("volume");
        break;
      }
      case "ArrowLeft":
        event.preventDefault();
        seekBy(-5);
        break;
      case "ArrowRight":
        event.preventDefault();
        seekBy(5);
        break;
    }
  }

  const percent = duration ? Math.min(100, (progress / duration) * 100) : 0;
  const showControls = !playing || recent || menu !== null;
  const iconButton =
    "flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white hover:bg-white/15 focus-visible:outline-white";
  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  const soundLabel = audioLabel({ muted, volume, playing });

  return (
    <div
      ref={containerRef}
      role="group"
      aria-label={`Video: ${title}`}
      aria-keyshortcuts={fullscreenAllowed ? "Space K M F ArrowLeft ArrowRight ArrowUp ArrowDown" : "Space K M ArrowLeft ArrowRight ArrowUp ArrowDown"}
      tabIndex={0}
      data-visible={showControls}
      onKeyDown={onKeyDown}
      onPointerMove={poke}
      onPointerDown={poke}
      className={cn(
        "group relative overflow-hidden bg-black font-sans text-white outline-offset-2",
        viewer || fullscreen ? "h-full w-full" : "",
        fullscreen ? "flex items-center rounded-none" : viewer ? "" : bleed ? "rounded-none sm:rounded-xl" : "rounded-xl",
      )}
    >
      <div className={cn("relative w-full", viewer || fullscreen ? "h-full" : "aspect-video")}>
        <video
          ref={videoRef}
          className={cn("h-full w-full object-contain", onOpen && "cursor-pointer")}
          poster={playback?.poster ?? poster ?? undefined}
          src={initialSrc}
          playsInline
          muted
          preload={playback ? (viewer || active ? "auto" : near ? "metadata" : "none") : "none"}
          onClick={onSurfaceClick}
          onPlay={(event) => {
            for (const other of players) {
              if (other !== event.currentTarget && !other.paused) other.pause();
            }
            setPlaying(true);
            playStamp.current = performance.now();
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
          onVolumeChange={() => {
            const video = videoRef.current;
            if (video) setMutedState(video.muted);
          }}
          onLoadedMetadata={() => {
            const video = videoRef.current;
            if (video && pendingSeek.current !== null) {
              video.currentTime = Math.min(pendingSeek.current, video.duration || pendingSeek.current);
              pendingSeek.current = null;
            }
          }}
          onTimeUpdate={() => {
            const video = videoRef.current;
            if (video) setProgress(video.currentTime);
          }}
          onDurationChange={() => setDuration(videoRef.current?.duration || 0)}
          onError={() => {
            setWaiting(false);
            const expired = Boolean(playback?.expiresAt && new Date(playback.expiresAt).getTime() < Date.now());
            if (expired || !retried.current) {
              // An expired URL, or a derived one that did not work: ask the API once for a fresh URL and carry on.
              if (!expired) retried.current = true;
              needFresh.current = true;
              forgetPlayback(clipId);
              playbackRef.current = null;
              if (activeRef.current && autoplay) void play(false);
              else void loadSource();
              return;
            }
            setError("The video failed to load.");
          }}
        />

        {!playing && !error ? (
          <button
            type="button"
            onClick={() => void play(true)}
            aria-label={stalled ? "Loading video" : "Play video"}
            title={stalled ? "Loading video" : "Play video"}
            className="absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition-transform hover:scale-105 focus-visible:outline-white"
          >
            {stalled ? <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin" /> : <Play aria-hidden="true" className="ml-0.5 h-6 w-6" fill="currentColor" />}
          </button>
        ) : null}

        {stalled && playing && !error ? <MediaSpinner label="Loading video" /> : null}

        {error ? (
          <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 px-4 text-center">
            <p className="text-base font-medium leading-6 text-white">{error}</p>
            <button
              type="button"
              onClick={() => void play(true)}
              className="rounded-full border border-white/60 px-4 py-1.5 text-sm font-semibold text-white hover:bg-white/15 focus-visible:outline-white"
            >
              Try again
            </button>
          </div>
        ) : null}

        {/* Previous / next video, at the left and right edge. Hidden (and not clickable) with the rest of the controls, so a tap on the picture never lands on one by accident. */}
        {navigation ? (
          <>
            {([
              { key: "previous", label: "Previous video", go: navigation.onPrevious, side: "left-2 sm:left-3", Icon: ChevronLeft },
              { key: "next", label: "Next video", go: navigation.onNext, side: "right-2 sm:right-3", Icon: ChevronRight },
            ] as const).map(({ key, label, go, side, Icon }) => (
              <button
                key={key}
                type="button"
                aria-label={label}
                title={label}
                disabled={!go}
                onClick={() => navigate(go)}
                className={cn(
                  arrowButton,
                  side,
                  // Dimmed when there is nothing in that direction; fully hidden together with the other controls.
                  showControls
                    ? go ? "opacity-100" : "opacity-40"
                    : go
                      ? "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
                      : "pointer-events-none opacity-0 group-hover:opacity-40 group-focus-within:opacity-40",
                )}
              >
                <Icon aria-hidden="true" className="h-6 w-6" strokeWidth={2.4} />
              </button>
            ))}
          </>
        ) : null}

        {/* Thin progress line that stays visible while the controls are hidden. */}
        {!showControls && duration ? (
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-white/25">
            <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
          </div>
        ) : null}

        <div
          className={cn(
            "absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-2 pb-1.5 pt-8 transition-opacity",
            fullscreen && "pb-[max(0.5rem,env(safe-area-inset-bottom))]",
            "group-focus-within:opacity-100 group-hover:opacity-100",
            showControls ? "opacity-100" : "opacity-0",
          )}
        >
          <button type="button" aria-label={playLabel(playing)} title={playLabel(playing)} onClick={toggle} className={iconButton}>
            {playing ? <Pause aria-hidden="true" className="h-5 w-5" fill="currentColor" /> : <Play aria-hidden="true" className="h-5 w-5" fill="currentColor" />}
          </button>
          <span className={cn(controlText, "w-[5.25rem] shrink-0 text-[13px] font-medium tabular-nums tracking-tight")} aria-hidden="true">
            {formatDuration(progress)} / {formatDuration(duration)}
          </span>
          <input
            aria-label="Playback progress"
            aria-valuetext={`${formatDuration(progress)} of ${formatDuration(duration)}`}
            type="range"
            min={0}
            max={duration || 0}
            step={0.1}
            value={progress}
            disabled={!duration}
            onChange={(event) => {
              const next = Number(event.target.value);
              setProgress(next);
              if (videoRef.current) videoRef.current.currentTime = next;
            }}
            style={{ "--fill": `${percent}%` } as React.CSSProperties}
            className="range min-w-0 flex-1"
          />

          {/* Volume: hover over the speaker to reveal the slider; tapping the speaker also opens it. */}
          <div
            data-popover
            className="relative"
            onMouseEnter={() => {
              volumeHover.current = true;
              setMenu("volume");
            }}
            onMouseLeave={() => {
              volumeHover.current = false;
              setMenu((current) => (current === "volume" ? null : current));
            }}
          >
            {menu === "volume" ? (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 pb-1">
                <div className="rounded-full bg-neutral-900/95 px-1.5 py-3 shadow-lg ring-1 ring-white/15">
                  <VerticalVolume value={muted ? 0 : volume} onChange={changeVolume} />
                </div>
              </div>
            ) : null}
            <button
              type="button"
              aria-label={soundLabel}
              title={soundLabel}
              onClick={toggleMute}
              className={iconButton}
            >
              <VolumeIcon aria-hidden="true" className="h-5 w-5" />
            </button>
          </div>

          {/* Playback speed, 1x to 2x. */}
          <div data-popover className="relative">
            {menu === "speed" ? (
              <div role="radiogroup" aria-label="Playback speed" className="absolute bottom-full right-0 mb-1 w-20 rounded-xl bg-neutral-900/95 p-1 shadow-lg ring-1 ring-white/15">
                {[...playbackRates].reverse().map((option) => (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={option === rate}
                    onClick={() => changeRate(option)}
                    className={cn(
                      "flex h-9 w-full items-center justify-center rounded-lg font-sans text-sm font-medium tabular-nums text-white hover:bg-white/15 focus-visible:outline-white",
                      option === rate && "font-bold text-accent",
                    )}
                  >
                    {rateLabel(option)}
                  </button>
                ))}
              </div>
            ) : null}
            <button
              type="button"
              aria-label={`Playback speed ${rateLabel(rate)}`}
              title={`Playback speed ${rateLabel(rate)}`}
              aria-haspopup="true"
              aria-expanded={menu === "speed"}
              onClick={() => setMenu((current) => (current === "speed" ? null : "speed"))}
              className={cn(controlText, "flex h-10 min-w-10 shrink-0 items-center justify-center rounded-full px-2 text-[13px] font-semibold tabular-nums hover:bg-white/15 focus-visible:outline-white")}
            >
              {rateLabel(rate)}
            </button>
          </div>

          {/* Full screen (F). Only where the browser has it. */}
          {canFullscreen ? (
            <button
              type="button"
              aria-label={fullscreen ? "Exit full screen" : "Full screen"}
              title={fullscreen ? "Exit full screen" : "Full screen"}
              aria-keyshortcuts="F"
              onClick={() => void toggleFullscreen()}
              className={iconButton}
            >
              {fullscreen ? <Minimize aria-hidden="true" className="h-5 w-5" /> : <Maximize aria-hidden="true" className="h-5 w-5" />}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
