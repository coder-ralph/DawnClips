"use client";

import { useSyncExternalStore } from "react";

const MUTED_KEY = "dawnclips:muted";
const MUTED_EVENT = "dawnclips:muted-change";

// Fallback for browsers where localStorage throws (private mode, blocked site data).
let memoryMuted: boolean | null = null;

function readMuted() {
  if (memoryMuted !== null) return memoryMuted;
  try {
    return window.localStorage.getItem(MUTED_KEY) !== "0";
  } catch {
    return true;
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(MUTED_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(MUTED_EVENT, onChange);
  };
}

/** Whether new playback should start muted. Always `true` on the server so hydration matches. */
export function useMutedPreference() {
  const muted = useSyncExternalStore(subscribe, readMuted, () => true);
  const setMuted = (next: boolean) => {
    memoryMuted = next;
    try {
      window.localStorage.setItem(MUTED_KEY, next ? "1" : "0");
    } catch {
      // Storage can be unavailable (private mode); the in-memory event still updates open players.
    }
    window.dispatchEvent(new Event(MUTED_EVENT));
  };
  return [muted, setMuted] as const;
}

const AUTOPLAY_KEY = "dawnclips:autoplay-next";
const AUTOPLAY_EVENT = "dawnclips:autoplay-next-change";

let memoryAutoplay: boolean | null = null;

function readAutoplayNext() {
  if (memoryAutoplay !== null) return memoryAutoplay;
  try {
    // Off unless the person turned it on: a clip that ends stays put, as it always has.
    return window.localStorage.getItem(AUTOPLAY_KEY) === "1";
  } catch {
    return false;
  }
}

function subscribeAutoplayNext(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(AUTOPLAY_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(AUTOPLAY_EVENT, onChange);
  };
}

/** The viewer's auto-play toggle: when a video ends, the next one in the viewer starts. Always `false` on the server so hydration matches. */
export function useAutoplayNext() {
  const on = useSyncExternalStore(subscribeAutoplayNext, readAutoplayNext, () => false);
  const setOn = (next: boolean) => {
    memoryAutoplay = next;
    try {
      window.localStorage.setItem(AUTOPLAY_KEY, next ? "1" : "0");
    } catch {
      // Storage can be unavailable (private mode); the event still updates every open player.
    }
    window.dispatchEvent(new Event(AUTOPLAY_EVENT));
  };
  return [on, setOn] as const;
}

/**
 * Sound for this visit, shared by every player on the page.
 * `on: null` means the visitor has not touched the speaker yet: feed clips start muted, and the viewer
 * (opened with a click) starts with sound. Once the speaker is used, `on` is true or false and every
 * clip that plays afterwards follows it, including the same clip when it is scrolled back into view.
 * It lives in memory only, so a reload starts muted again.
 */
export type SessionSound = { on: boolean | null; volume: number };

const serverSound: SessionSound = { on: null, volume: 1 };
let sessionSound: SessionSound = serverSound;
const soundListeners = new Set<() => void>();

export const getSessionSound = () => sessionSound;

export function setSessionSound(patch: Partial<SessionSound>) {
  sessionSound = { ...sessionSound, ...patch };
  for (const listener of soundListeners) listener();
}

function subscribeSound(listener: () => void) {
  soundListeners.add(listener);
  return () => {
    soundListeners.delete(listener);
  };
}

export function useSessionSound() {
  return useSyncExternalStore(subscribeSound, getSessionSound, () => serverSound);
}

/**
 * Next and Previous replace the player element, and a browser leaves full screen when the element it is showing goes
 * away. The button press that caused it is still "recent" for a few seconds, which is what the browser needs to allow
 * full screen again, so the new player asks for it as it appears. If the page is slow and the window has passed, the
 * browser simply refuses and the viewer stays windowed.
 */
export const FULLSCREEN_RESUME_MS = 6000;
let fullscreenResumeAt = 0;
let fullscreenResumeLandscape = false;
let orientationHeldUntil = 0;

/**
 * `landscape`: the phone was turned sideways in full screen, so the next player turns it sideways again at once. For the
 * same window the old player's exit does not give the orientation back (see orientationHeld).
 */
export function requestFullscreenResume(now = Date.now(), landscape = false) {
  fullscreenResumeAt = now;
  fullscreenResumeLandscape = landscape;
  orientationHeldUntil = landscape ? now + FULLSCREEN_RESUME_MS : 0;
}

/** True once if full screen was left because a Next/Previous press replaced the player a moment ago. */
export function takeFullscreenResume(now = Date.now()) {
  const wanted = fullscreenResumeAt > 0 && now - fullscreenResumeAt <= FULLSCREEN_RESUME_MS;
  fullscreenResumeAt = 0;
  return wanted;
}

/** Whether the pending resume was from a sideways phone. Read it before takeFullscreenResume() consumes the request. */
export function fullscreenResumeWasLandscape() {
  return fullscreenResumeLandscape;
}

/**
 * True while a sideways phone is changing clips in full screen: the old player leaving full screen must not unlock the
 * orientation, or the phone would flip back to portrait before the next clip is in full screen again.
 */
export function orientationHeld(now = Date.now()) {
  return orientationHeldUntil > 0 && now <= orientationHeldUntil;
}

/** The next player is in full screen (or was refused it): the old player's hold on the orientation ends. */
export function releaseOrientationHold() {
  orientationHeldUntil = 0;
  fullscreenResumeLandscape = false;
}
