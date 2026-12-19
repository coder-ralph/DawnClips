"use client";

import { ChevronDown, ChevronUp, Loader2, Maximize, Minimize, Pause, Play, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore } from "react";
import { ControlTooltip } from "@/components/ui/control-tooltip";
import { MediaSpinner } from "@/components/ui/media-spinner";
import { audioLabel, playLabel } from "@/lib/a11y-labels";
import { forgetPlayback, fetchPlayback, getCachedPlayback, rememberPlayback, type Playback } from "@/lib/playback-cache";
import { closeMini, pauseMini } from "@/lib/mini-player";
import { isEditableTarget, playerShortcut } from "@/lib/player-keys";
import {
  fullscreenResumeWasLandscape,
  getSessionSound,
  orientationHeld,
  releaseOrientationHold,
  requestFullscreenResume,
  setSessionSound,
  takeFullscreenResume,
  useAutoplayNext,
  useMutedPreference,
} from "@/lib/player-prefs";
import { isRepeatTap, surfaceTap, wantsLandscape } from "@/lib/player-touch";
import { useDelayedFlag } from "@/lib/use-delayed";
import { formatDuration } from "@/lib/video";
import { cn } from "@/lib/utils";
import { claimView, sendView } from "@/lib/view-session";

/** Everything the mini player needs to carry on exactly where the viewer's video was. */
export type PlayerHandOff = {
  url: string;
  expiresAt: string | null;
  poster: string | null;
  at: number;
  playing: boolean;
  muted: boolean;
  volume: number;
  rate: number;
};

/** Imperative handle for pages that jump to moments in the clip. */
export type PlayerController = {
  seek: (seconds: number) => void;
  currentTime: () => number;
  stop: () => void;
  /** Opened again from the mini player: carries on from this second, playing or (for a video that was paused) staying paused. */
  resumeAt: (seconds: number, playing: boolean, sound?: { muted: boolean; volume: number; rate: number }) => void;
  /** Minimize: reads where the video is and whether it plays, then pauses this copy (the mini player carries on). Null until a video address is known. */
  handOff: () => PlayerHandOff | null;
};

export const playbackRates = [0.75, 1, 1.25, 1.5, 2] as const;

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

/**
 * Lets the OS and the browser treat this element as media: lock-screen and notification controls, and a tab that is not
 * throttled like an idle page when it plays with sound. Returns the function that gives the controls back; it does
 * nothing if another element has taken them over in the meantime (the viewer's video and the mini player hand over).
 */
export function claimMediaSession(video: HTMLVideoElement, title: string, art?: string | null) {
  if (!("mediaSession" in navigator)) return () => undefined;
  const session = navigator.mediaSession;
  mediaOwner = video;
  try {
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
}

/** The first frame is painted by loading the file at 0.001s, so a card never shows a black box. */
const previewSource = (url: string) => `${url}#t=0.001`;

/** Listening for sound is only allowed without a gesture once the visitor has interacted with the page. */
function mayPlayWithSound() {
  const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
  return Boolean(activation?.hasBeenActive);
}

const rateLabel = (rate: number) => `${rate}x`;

/** The most one watch report may carry; the endpoint refuses more (a looping video can run for hours before it is paused). */
const MAX_WATCH_SECONDS = 21_600;

/**
 * A phone: a window below Tailwind's `md`, or a short landscape window on a touch screen (a phone turned sideways, which is
 * wider than `md`). Phones have their own volume buttons, so the control bar has no speaker there (it comes back while the
 * sound is off, since the volume buttons cannot unmute a muted video), and the speed control is only shown in full screen.
 * Cards in the feed and on profiles get a small speaker in the corner instead (see `phoneSpeaker`). Wider windows keep every
 * control as it was.
 */
const phoneOnly = "max-md:hidden [@media(orientation:landscape)_and_(max-height:500px)_and_(pointer:coarse)]:hidden";

/** The opposite: shown on a phone only (a window below `md`, or a phone turned sideways), hidden on anything wider. */
const phoneSpeaker = "flex md:hidden [@media(orientation:landscape)_and_(max-height:500px)_and_(pointer:coarse)]:flex";

/** The same phone test for the viewer's centre cluster (Previous, Play / Pause, Next): phones only, like the speaker. */
const phoneControls = "flex md:hidden [@media(orientation:landscape)_and_(max-height:500px)_and_(pointer:coarse)]:flex";

/** The round buttons over the picture: a light veil (black at 40 to 45%), no blur, so the picture shows through like YouTube's. */
const veilButton = "rounded-full bg-black/40 text-white transition-colors hover:bg-black/60 active:bg-black/60 focus-visible:outline-white";

type FullscreenVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };
type VideoWithFrames = HTMLVideoElement & { requestVideoFrameCallback?: (callback: () => void) => number };

const subscribeNothing = () => () => undefined;
/** Full screen is offered where the browser has it: the Fullscreen API, or the native player on an iPhone. */
const fullscreenSupported = () =>
  typeof document !== "undefined" && (Boolean(document.fullscreenEnabled) || "webkitEnterFullscreen" in HTMLVideoElement.prototype);

/** White text with a soft shadow, so the time and speed stay readable over a bright picture. */
const controlText = "font-sans text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.65)]";

/** The up / down arrows (TikTok style): a stacked pair at the right edge of the picture. */
const arrowButton =
  "flex h-9 w-9 items-center justify-center sm:h-11 sm:w-11 rounded-full bg-black/40 text-white transition-opacity hover:bg-black/60 focus-visible:outline-white disabled:cursor-default disabled:hover:bg-black/40";

/**
 * Where the arrows lead: up is the previous video, down is the next one. A missing handler shows that arrow dimmed and
 * disabled (nothing before / after this clip). With auto-play on, a video that ends opens the next one by itself.
 */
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
  // True once this play session has been reported as a view (or covered by a recent report); see lib/view-session.ts.
  // A session ends when the video ends, leaves the active spot or the page is hidden (flushWatch), so a replay counts again.
  const viewCounted = useRef(false);
  const pendingSeek = useRef<number | null>(startAt > 0 ? startAt : null);
  // Set when the viewer opens a video that was paused in the mini player: the next automatic start is skipped once.
  const skipAutoplay = useRef(false);
  const volumeHover = useRef(false);
  const volumeRef = useRef<HTMLDivElement>(null);
  const playStamp = useRef<number | null>(null);
  const watchedMs = useRef(0);
  const activeRef = useRef(active);
  const aliveRef = useRef(true);
  const pausedWhileHidden = useRef(false);
  // The visitor wants this video playing. The browser pausing it while full screen opens or closes does not change that.
  const intentPlaying = useRef(false);
  const pauseSnapshot = useRef({ at: 0, intent: false });
  const transitionUntil = useRef(0);
  const fullscreenOn = useRef(false);
  const landscapeCarry = useRef(false);
  // True while this player has the phone locked sideways (the orientation type itself changes a moment later).
  const landscapeLocked = useRef(false);
  // What the last press was (touch or mouse) and whether the controls were showing when it started.
  const tapInfo = useRef<{ type: string; visible: boolean } | null>(null);
  const controlsVisibleRef = useRef(false);
  const lastButtonTap = useRef(0);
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
  // Auto-play (the viewer's toggle): when a video ends, the next one opens by itself.
  const [autoplayNext, setAutoplayNext] = useAutoplayNext();
  const viewer = variant === "viewer";
  const fullscreenAllowed = allowFullscreen ?? viewer;
  const canFullscreen = useSyncExternalStore(subscribeNothing, fullscreenSupported, () => false) && fullscreenAllowed;

  /** Sends how long this play session lasted so creators can see watch time in Insights. */
  function flushWatch() {
    viewCounted.current = false;
    if (playStamp.current !== null) {
      watchedMs.current += performance.now() - playStamp.current;
      playStamp.current = null;
    }
    const seconds = Math.min(Math.round(watchedMs.current / 1000), MAX_WATCH_SECONDS);
    watchedMs.current = 0;
    if (seconds < 2 || typeof navigator.sendBeacon !== "function") return;
    navigator.sendBeacon(`/api/clips/${clipId}/watch`, new Blob([JSON.stringify({ seconds })], { type: "application/json" }));
  }

  /** Reports a view once this session has really played for a few seconds (not at the first frame, not once per loop). */
  function maybeCountView() {
    if (viewCounted.current) return;
    const stamp = playStamp.current;
    const played = watchedMs.current + (stamp === null ? 0 : performance.now() - stamp);
    const decision = claimView(clipId, played, videoRef.current?.duration);
    if (decision === "wait") return;
    viewCounted.current = true;
    if (decision === "send") sendView(clipId);
  }

  /** Pauses this player (scrolled away). Sound is a session setting, so nothing is muted here. */
  function pauseNow() {
    intentPlaying.current = false;
    videoRef.current?.pause();
    setMenu(null);
    flushWatch();
  }

  // Losing the active spot pauses this player. The element's own events update the UI state.
  useEffect(() => {
    activeRef.current = active;
    if (!active) {
      intentPlaying.current = false;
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

  // Lock-screen and notification controls while this player plays (see claimMediaSession).
  useEffect(() => {
    const video = videoRef.current;
    if (!playing || !video) return;
    return claimMediaSession(video, title, playback?.poster ?? poster);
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

  /** Hides the controls at once (a touch on the picture while they are showing). */
  function hideControls() {
    window.clearTimeout(hideTimer.current);
    setRecent(false);
    setMenu(null);
  }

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
    // The viewer is opened with a tap and starts with sound before the speaker was ever used. That counts as the visitor's
    // choice for the visit, so the feed and profile cards they go back to play with sound too (and the speaker they see there
    // says so), instead of muting again until they open a clip. A browser that refused sound leaves it as it was.
    if (viewer && !video.muted && getSessionSound().on === null) setSessionSound({ on: true });
    onPlay?.();
  }

  /** Play or pause by what the element is doing, not by React's copy of it (which can lag behind a full screen change). */
  function toggle() {
    const video = videoRef.current;
    if (video && !video.paused && !video.ended) {
      intentPlaying.current = false;
      video.pause();
    } else {
      void play(true);
    }
  }

  /** The centre Play / Pause button of the phone cluster: one press, one change, even if the touch arrives twice. */
  function buttonToggle() {
    const now = performance.now();
    if (isRepeatTap(lastButtonTap.current, now)) return;
    lastButtonTap.current = now;
    poke();
    toggle();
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
    transitionUntil.current = performance.now() + 1200;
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
    if (document.fullscreenElement === containerRef.current) {
      // Sideways stays sideways: the next player turns the phone again as it enters full screen.
      const type = typeof screen === "undefined" ? "" : (screen.orientation?.type ?? "");
      requestFullscreenResume(Date.now(), landscapeLocked.current || type.startsWith("landscape"));
    }
    go();
  }

  /** Clicking the picture opens the viewer at this timestamp, or toggles playback. */
  function onSurfaceClick() {
    if (onOpen) {
      onOpen(videoRef.current?.currentTime ?? 0);
      return;
    }
    const tap = tapInfo.current;
    tapInfo.current = null;
    const video = videoRef.current;
    const action = surfaceTap({ pointerType: tap?.type, controlsVisible: tap?.visible ?? true, playing: Boolean(video && !video.paused && !video.ended) });
    if (action === "toggle") toggle();
    else if (action === "reveal") poke();
    else if (action === "hide") hideControls();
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
    resumeAt(seconds, shouldPlay, sound) {
      const video = videoRef.current;
      if (!shouldPlay) skipAutoplay.current = true;
      // Mute, volume and speed come back as they were in the mini player (a paused video never starts, so nothing else sets them).
      if (video && sound) {
        video.muted = sound.muted;
        video.volume = sound.volume;
        video.playbackRate = sound.rate;
        setMutedState(sound.muted);
        setVolume(sound.volume);
        setRate(sound.rate);
      }
      if (video && video.readyState >= 1) video.currentTime = Math.min(seconds, video.duration || seconds);
      else pendingSeek.current = seconds;
    },
    handOff() {
      const video = videoRef.current;
      const source = playbackRef.current;
      if (!video || !source) return null;
      const state: PlayerHandOff = {
        url: source.url,
        expiresAt: source.expiresAt,
        poster: source.poster ?? poster ?? null,
        at: video.currentTime,
        playing: !video.paused && !video.ended,
        muted: video.muted,
        volume: video.volume,
        rate: video.playbackRate,
      };
      // The mini player carries on from this second: two copies must never play at once. Nothing is rewound.
      intentPlaying.current = false;
      video.pause();
      setMenu(null);
      flushWatch();
      return state;
    },
    /** Pause and rewind (used when the viewer is closed). */
    stop() {
      const video = videoRef.current;
      intentPlaying.current = false;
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
      if (skipAutoplay.current) {
        skipAutoplay.current = false;
        return;
      }
      void play(false);
    }, 0);
    return () => window.clearTimeout(timer);
    // Playback starts after the effect so state updates are not synchronous.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, autoplay, clipId]);

  // Full screen follows the browser: Esc and the system back gesture leave it too. A landscape clip turns a phone sideways while
  // it is full screen, where the browser allows that (Android Chrome); other browsers ignore the request.
  //
  // Each player only reacts to its own change (several viewers can be mounted, the ones behind hidden), so a hidden player
  // leaving full screen can not unlock the orientation of the one that just entered it.
  //
  // Entering or leaving full screen moves the element in the page, and some phones (Chrome on Android, the native player on
  // an iPhone) pause the video or stop painting its frames while the audio carries on. So after a change this player settles:
  // the screen shows what the element is really doing, a video the browser paused (and the visitor did not) plays again, and a
  // picture that does not move gets a nudge.
  useEffect(() => {
    const node = containerRef.current;
    const video = videoRef.current as VideoWithFrames | null;
    if (!node || !video) return;
    const orientation = typeof screen === "undefined" ? undefined : (screen.orientation as (ScreenOrientation & { lock?: (type: string) => Promise<void> }) | undefined);
    const timers = new Set<number>();
    const later = (fn: () => void, ms: number) => {
      const id = window.setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
    };

    const applyOrientation = (on: boolean) => {
      try {
        if (!on) {
          // Next / Previous leaves full screen for a moment and the next player enters it again: keep the phone sideways.
          if (!orientationHeld()) {
            landscapeLocked.current = false;
            orientation?.unlock?.();
          }
          return;
        }
        if (wantsLandscape({ videoWidth: video.videoWidth, videoHeight: video.videoHeight, carryOn: landscapeCarry.current })) {
          landscapeLocked.current = true;
          void orientation?.lock?.("landscape").catch(() => undefined);
        } else {
          landscapeLocked.current = false;
          orientation?.unlock?.();
        }
      } catch {
        // Orientation lock is optional.
      }
    };

    const repaint = () => {
      video.style.transform = "translateZ(0)";
      requestAnimationFrame(() => requestAnimationFrame(() => video.style.removeProperty("transform")));
    };

    const settle = () => {
      if (!aliveRef.current || node.getClientRects().length === 0) return;
      const running = !video.paused && !video.ended;
      setPlaying(running);
      if (!running) {
        if (intentPlaying.current && !video.ended && document.visibilityState === "visible") {
          // The browser paused it on the way through full screen and nobody asked for that: carry on.
          void video.play().catch(() => undefined);
        }
        return;
      }
      repaint();
      if (typeof video.requestVideoFrameCallback !== "function") return;
      let painted = false;
      video.requestVideoFrameCallback(() => {
        painted = true;
      });
      later(() => {
        if (painted || video.paused || video.ended || !aliveRef.current) return;
        // The sound plays but no frame came: seeking to where it is asks the decoder for the picture again.
        try {
          video.currentTime = video.currentTime;
        } catch {
          // A video that cannot seek just stays as it is.
        }
      }, 900);
    };

    const begin = () => {
      const now = performance.now();
      transitionUntil.current = now + 1200;
      // A pause that arrived just before the change was the browser's (the visitor's own Pause clears the wish first).
      if (now - pauseSnapshot.current.at < 400 && pauseSnapshot.current.intent) intentPlaying.current = true;
      later(settle, 120);
      later(settle, 600);
      later(settle, 1500);
    };

    const onChange = () => {
      const on = document.fullscreenElement === node;
      if (on === fullscreenOn.current) return;
      fullscreenOn.current = on;
      setFullscreen(on);
      begin();
      applyOrientation(on);
      if (on) releaseOrientationHold();
    };
    // An iPhone plays full screen in its own player: the same settling when it opens and closes.
    const onNativeChange = () => begin();
    // The clip's real size arrives after it opened: a portrait clip in a sideways phone turns it back, a wide one turns it.
    const onMetadata = () => {
      if (fullscreenOn.current) applyOrientation(true);
    };

    document.addEventListener("fullscreenchange", onChange);
    video.addEventListener("webkitbeginfullscreen", onNativeChange);
    video.addEventListener("webkitendfullscreen", onNativeChange);
    video.addEventListener("loadedmetadata", onMetadata);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      video.removeEventListener("webkitbeginfullscreen", onNativeChange);
      video.removeEventListener("webkitendfullscreen", onNativeChange);
      video.removeEventListener("loadedmetadata", onMetadata);
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
    };
  }, []);

  // Coming from Next / Previous while full screen: carry on in full screen.
  useEffect(() => {
    const node = containerRef.current;
    const landscape = fullscreenResumeWasLandscape();
    if (!viewer || !node || !takeFullscreenResume()) return;
    landscapeCarry.current = landscape;
    void (async () => {
      try {
        // The previous clip's player stays mounted but hidden and would stay on the full screen stack, so one press of
        // "exit" would only reveal it. Leave full screen first, then enter again with this player.
        if (document.fullscreenElement && document.fullscreenElement !== node) await document.exitFullscreen();
        await node.requestFullscreen?.({ navigationUI: "hide" });
      } catch {
        // The browser said no (the activation window ran out): stay in the viewer, and give the phone its orientation back.
        releaseOrientationHold();
        try {
          screen.orientation?.unlock?.();
        } catch {
          // Orientation lock is optional.
        }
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

  // In the viewer, with Auto-play off (or no Auto-play switch to turn on, as for a clip with no Previous / Next), a video that
  // reaches the end starts again by itself, like TikTok's. With Auto-play on it ends and the next video opens instead. Cards in a
  // list play once. The browser's own loop is seamless and keeps the video "playing", so the end handler below never runs.
  const loopVideo = viewer && !(autoplayNext && navigation);
  const percent = duration ? Math.min(100, (progress / duration) * 100) : 0;
  // A popup that was open when its speaker went away (a phone tap on the speaker opens the slider, then unmutes and hides it)
  // must not stay open: it would keep the controls on screen for good.
  useEffect(() => {
    if (menu === "volume" && volumeRef.current && volumeRef.current.getClientRects().length === 0) setMenu(null);
  }, [menu, muted]);
  const showControls = !playing || recent || menu !== null;
  useEffect(() => {
    controlsVisibleRef.current = showControls;
  });
  const iconButton =
    "flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white hover:bg-white/15 focus-visible:outline-white";
  const soundOff = muted || volume === 0;
  const VolumeIcon = soundOff ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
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
      // A finger does not wake the controls on its way down or while it moves: the controls come back when the touch ends as a tap
      // (see onSurfaceClick). Otherwise the buttons would appear under the finger just in time to receive that same touch.
      onPointerMove={(event) => {
        if (event.pointerType !== "touch") poke();
      }}
      onPointerDown={(event) => {
        tapInfo.current = { type: event.pointerType, visible: controlsVisibleRef.current };
        if (event.pointerType !== "touch" || controlsVisibleRef.current) poke();
      }}
      className={cn(
        // `isolate`: everything inside (the corner speaker, the controls) is stacked within the player only. Without it the
        // speaker's z-10 competed with the page's sticky headers (also z-10, earlier in the page) and painted over them while
        // its video scrolled up underneath.
        "group relative isolate overflow-hidden bg-black font-sans text-white outline-offset-2",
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
          loop={loopVideo}
          preload={playback ? (viewer || active ? "auto" : near ? "metadata" : "none") : "none"}
          onClick={onSurfaceClick}
          onPlay={(event) => {
            for (const other of players) {
              if (other !== event.currentTarget && !other.paused) other.pause();
            }
            // Opening a clip replaces the mini player; a card in a list only quiets it when it plays with sound
            // (a muted autoplay preview in the feed leaves the mini player alone).
            if (viewer) closeMini();
            else if (!event.currentTarget.muted) pauseMini();
            intentPlaying.current = true;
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
          onSeeked={() => {
            setWaiting(false);
          }}
          onPause={() => {
            // While full screen opens or closes a pause can be the browser's own: remember what was wanted (see the effect above).
            pauseSnapshot.current = { at: performance.now(), intent: intentPlaying.current };
            if (performance.now() >= transitionUntil.current) intentPlaying.current = false;
            setWaiting(false);
            setPlaying(false);
            if (playStamp.current !== null) {
              watchedMs.current += performance.now() - playStamp.current;
              playStamp.current = null;
            }
          }}
          onEnded={() => {
            intentPlaying.current = false;
            setPlaying(false);
            maybeCountView();
            flushWatch();
            // Auto-play is on and there is a next video: open it, like the Down arrow (and from full screen, stay in full
            // screen). Nothing happens from a viewer that is not on screen. The next video starts under the same rules as any
            // other opened clip (the "Auto-play" setting and reduced motion still apply).
            const node = containerRef.current;
            if (autoplayNext && navigation?.onNext && node && node.getClientRects().length > 0) navigate(navigation.onNext);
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
            maybeCountView();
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
            className={cn(
              "absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center transition-transform hover:scale-105",
              veilButton,
              "bg-black/45",
              // The viewer's phone cluster (below) has its own Play button in the middle.
              viewer && phoneOnly,
            )}
          >
            {stalled ? <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin" /> : <Play aria-hidden="true" className="ml-0.5 h-6 w-6" fill="currentColor" />}
          </button>
        ) : null}

        {stalled && playing && !error ? <MediaSpinner label="Loading video" className={viewer && showControls ? phoneOnly : undefined} /> : null}

        {/* The viewer on a phone (YouTube's way): Previous, Play / Pause and Next in the middle of the picture, shown with the rest
            of the controls. While they are hidden a touch passes through to the picture, which only brings them back, so a casual
            touch never pauses the video or skips a clip. */}
        {viewer && !error ? (
          <div
            className={cn(
              "pointer-events-none absolute inset-0 z-[5] items-center justify-center gap-8 transition-opacity [@media(orientation:landscape)_and_(max-height:500px)_and_(pointer:coarse)]:gap-14",
              phoneControls,
              showControls ? "opacity-100" : "opacity-0",
            )}
          >
            {navigation ? (
              <button
                type="button"
                aria-label="Previous video"
                title="Previous video"
                disabled={!navigation.onPrevious}
                tabIndex={showControls ? 0 : -1}
                onClick={() => {
                  poke();
                  navigate(navigation.onPrevious);
                }}
                className={cn(veilButton, "h-11 w-11 touch-manipulation items-center justify-center", "flex", showControls ? "pointer-events-auto" : "pointer-events-none", navigation.onPrevious ? "" : "opacity-40")}
              >
                <SkipBack aria-hidden="true" className="h-5 w-5" fill="currentColor" />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={stalled && !playing ? "Loading video" : playLabel(playing)}
              tabIndex={showControls ? 0 : -1}
              onClick={buttonToggle}
              className={cn(veilButton, "bg-black/45", "flex h-16 w-16 touch-manipulation items-center justify-center", showControls ? "pointer-events-auto" : "pointer-events-none")}
            >
              {stalled ? (
                <Loader2 aria-hidden="true" className="h-7 w-7 animate-spin" />
              ) : playing ? (
                <Pause aria-hidden="true" className="h-7 w-7" fill="currentColor" />
              ) : (
                <Play aria-hidden="true" className="ml-0.5 h-7 w-7" fill="currentColor" />
              )}
            </button>
            {navigation ? (
              <button
                type="button"
                aria-label="Next video"
                title="Next video"
                disabled={!navigation.onNext}
                tabIndex={showControls ? 0 : -1}
                onClick={() => {
                  poke();
                  navigate(navigation.onNext);
                }}
                className={cn(veilButton, "h-11 w-11 touch-manipulation items-center justify-center", "flex", showControls ? "pointer-events-auto" : "pointer-events-none", navigation.onNext ? "" : "opacity-40")}
              >
                <SkipForward aria-hidden="true" className="h-5 w-5" fill="currentColor" />
              </button>
            ) : null}
          </div>
        ) : null}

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

        {/* The up / down arrows: Up plays the previous video, Down plays the next one. Hidden (and not clickable) with the rest of
            the controls, so a tap on the picture never lands on one by accident. */}
        {navigation ? (
          <div className={cn("pointer-events-none absolute right-4 top-1/2 z-10 flex -translate-y-1/2 flex-col gap-2 sm:right-3 sm:gap-3", phoneOnly)}>
            {([
              { key: "previous", label: "Previous video", go: navigation.onPrevious, Icon: ChevronUp },
              { key: "next", label: "Next video", go: navigation.onNext, Icon: ChevronDown },
            ] as const).map(({ key, label, go, Icon }) => (
              <button
                key={key}
                type="button"
                aria-label={label}
                title={label}
                disabled={!go}
                onClick={() => navigate(go)}
                className={cn(
                  arrowButton,
                  // Dimmed when there is nothing in that direction; fully hidden together with the other controls.
                  showControls
                    ? go ? "pointer-events-auto opacity-100" : "pointer-events-auto opacity-40"
                    : go
                      ? "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[:focus-visible]:pointer-events-auto group-has-[:focus-visible]:opacity-100"
                      : "pointer-events-none opacity-0 group-hover:opacity-40 group-has-[:focus-visible]:opacity-40",
                )}
              >
                <Icon aria-hidden="true" className="h-5 w-5 sm:h-6 sm:w-6" strokeWidth={2.4} />
              </button>
            ))}
          </div>
        ) : null}

        {/* Auto-play (YouTube's toggle): on, a video that ends opens the next one; off, it loops. Top right, clear of the
            viewer's hide-details button on wide screens. Off until the person turns it on. */}
        {navigation ? (
          <div
            className={cn(
              "absolute right-3 top-2.5 z-10 transition-opacity sm:top-3 landscape-short:right-16 lg:right-16",
              showControls
                ? "opacity-100"
                : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-has-[:focus-visible]:pointer-events-auto group-has-[:focus-visible]:opacity-100",
            )}
          >
            <span className="group/tip relative flex">
              <button
                type="button"
                role="switch"
                aria-checked={autoplayNext}
                aria-label="Auto-play next video"
                onClick={() => setAutoplayNext(!autoplayNext)}
                className="flex h-8 items-center rounded-full bg-black/40 px-2 transition-colors hover:bg-black/60 focus-visible:outline-white sm:h-10 sm:px-2.5"
              >
                <span className={cn("relative h-4 w-7 rounded-full transition-colors sm:h-5 sm:w-9", autoplayNext ? "bg-white" : "bg-white/35")}>
                  <span
                    className={cn(
                      "absolute left-0 top-0 flex h-4 w-4 items-center justify-center rounded-full text-white transition-transform sm:h-5 sm:w-5",
                      autoplayNext ? "translate-x-3 bg-neutral-900 sm:translate-x-4" : "translate-x-0 bg-neutral-700",
                    )}
                  >
                    {autoplayNext ? <Play aria-hidden="true" className="h-2 w-2 sm:h-2.5 sm:w-2.5" fill="currentColor" /> : <Pause aria-hidden="true" className="h-2 w-2 sm:h-2.5 sm:w-2.5" fill="currentColor" />}
                  </span>
                </span>
              </button>
              <ControlTooltip label={autoplayNext ? "Auto-play is on" : "Auto-play is off"} side="bottom" align="end" />
            </span>
          </div>
        ) : null}

        {/* A phone has no speaker in the control bar, and the controls of a card in the feed or on a profile are hidden while it
            plays (a tap opens the clip). So a small speaker sits in the corner, always: one tap for sound on or off, for every
            card and the viewer after it, like Instagram's. It is the same speaker as the bar's: the same mute, the same session. */}
        {!viewer && onOpen ? (
          <button
            type="button"
            aria-label={soundLabel}
            aria-keyshortcuts="M"
            onClick={toggleMute}
            className={cn(
              "absolute right-2 top-2 z-10 h-8 w-8 items-center justify-center rounded-full bg-black/40 text-white transition-colors hover:bg-black/60 focus-visible:outline-white",
              phoneSpeaker,
            )}
          >
            <VolumeIcon aria-hidden="true" className="h-4 w-4" />
          </button>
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
            "group-has-[:focus-visible]:opacity-100 group-hover:opacity-100",
            // Hidden means untouchable too (except for a mouse over the player or a keyboard user): a casual touch near the
            // bottom edge must not land on a Play or Volume button nobody can see.
            showControls ? "opacity-100" : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-has-[:focus-visible]:pointer-events-auto",
          )}
        >
          {/* On a phone the viewer's Play / Pause is the one in the middle of the picture. */}
          <span className={cn("group/tip relative flex", viewer && phoneOnly)}>
            <button type="button" aria-label={playLabel(playing)} aria-keyshortcuts="K" onClick={toggle} className={iconButton}>
              {playing ? <Pause aria-hidden="true" className="h-5 w-5" fill="currentColor" /> : <Play aria-hidden="true" className="h-5 w-5" fill="currentColor" />}
            </button>
            <ControlTooltip label={playing ? "Pause" : "Play"} keys="K" align="start" />
          </span>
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

          {/* Volume: hover over the speaker to reveal the slider; tapping the speaker also opens it. Not on a phone (its own volume
              buttons), except in the viewer while its sound is off: the volume buttons cannot unmute it. */}
          <div
            ref={volumeRef}
            data-popover
            className={cn("relative", !(viewer && soundOff && playing) && phoneOnly)}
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
            <span className="group/tip relative flex">
              <button type="button" aria-label={soundLabel} aria-keyshortcuts="M" onClick={toggleMute} className={iconButton}>
                <VolumeIcon aria-hidden="true" className="h-5 w-5" />
              </button>
              {/* The volume slider opens above the speaker on hover; the label goes above that. */}
              <ControlTooltip label={muted || volume === 0 ? "Unmute" : "Mute"} keys="M" raised={menu === "volume"} />
            </span>
          </div>

          {/* Playback speed, 0.75x to 2x. On a phone only in full screen. */}
          <div data-popover className={cn("relative", !fullscreen && phoneOnly)}>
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
            <span className="group/tip relative flex">
              <button
                type="button"
                aria-label={`Playback speed ${rateLabel(rate)}`}
                aria-haspopup="true"
                aria-expanded={menu === "speed"}
                onClick={() => setMenu((current) => (current === "speed" ? null : "speed"))}
                className={cn(controlText, "flex h-10 min-w-10 shrink-0 items-center justify-center rounded-full px-2 text-[13px] font-semibold tabular-nums hover:bg-white/15 focus-visible:outline-white")}
              >
                {rateLabel(rate)}
              </button>
              {/* The list of speeds opens over the button, so the label only shows while it is closed. */}
              {menu === "speed" ? null : <ControlTooltip label={`Playback speed ${rateLabel(rate)}`} />}
            </span>
          </div>

          {/* Full screen (F). Only where the browser has it. */}
          {canFullscreen ? (
            <span className="group/tip relative flex">
              <button
                type="button"
                aria-label={fullscreen ? "Exit full screen" : "Full screen"}
                aria-keyshortcuts="F"
                onClick={() => void toggleFullscreen()}
                className={iconButton}
              >
                {fullscreen ? <Minimize aria-hidden="true" className="h-5 w-5" /> : <Maximize aria-hidden="true" className="h-5 w-5" />}
              </button>
              <ControlTooltip label={fullscreen ? "Exit full screen" : "Full screen"} keys="F" align="end" />
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
