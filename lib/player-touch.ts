/**
 * What a press on the picture of the player does, so a casual touch never pauses a video by accident (YouTube's rule).
 *
 * - A mouse or pen click keeps the desktop behaviour: play or pause.
 * - A touch while the controls are hidden only brings them back. Nothing pauses.
 * - A touch while the controls are showing hides them again (while playing). While paused they stay: Play is on screen.
 *
 * "Showing" is what it was when the finger went down: the press itself wakes the controls up, so it can not be read at
 * the time of the click.
 */
export type SurfaceTap = "toggle" | "reveal" | "hide" | "none";

export function surfaceTap({ pointerType, controlsVisible, playing }: { pointerType: string | null | undefined; controlsVisible: boolean; playing: boolean }): SurfaceTap {
  if (pointerType !== "touch") return "toggle";
  if (!controlsVisible) return "reveal";
  return playing ? "hide" : "none";
}

/** A second press on the same button this soon after the first is the same tap arriving twice (a ghost click). */
export const TAP_DEBOUNCE_MS = 300;

export function isRepeatTap(last: number, now: number, windowMs = TAP_DEBOUNCE_MS) {
  return last > 0 && now - last >= 0 && now - last < windowMs;
}

/**
 * Whether a phone should be turned sideways for a clip in full screen. A clip whose size is known decides by its shape; a
 * clip whose size is not known yet (it was just opened with Next / Previous) carries on in the orientation the phone was
 * in, so it does not flip back to portrait while the new video is still loading.
 */
export function wantsLandscape({ videoWidth, videoHeight, carryOn }: { videoWidth: number; videoHeight: number; carryOn: boolean }) {
  if (videoWidth > 0 && videoHeight > 0) return videoWidth > videoHeight;
  return carryOn;
}
