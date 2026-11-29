"use client";

import { useSyncExternalStore } from "react";
import type { PlaylistEntry } from "@/lib/viewer-playlist";

/**
 * The mini player: what is left of the clip viewer after the down arrow (or the phone's back button) is used. The video
 * carries on in a small card over whatever page is behind, like YouTube's. The viewer hands over where the video was and
 * whether it was playing or paused; the card picks up from there and never changes that state by itself.
 *
 * Everything lives in this tab's memory. Nothing is stored or sent anywhere.
 */
export type MiniClip = {
  id: string;
  title: string;
  /** The video address the viewer was playing (already signed when the clip is private). */
  url: string;
  expiresAt: string | null;
  poster: string | null;
  /** Where the video was, in seconds. */
  at: number;
  /** True when it was playing. A paused video stays paused. */
  playing: boolean;
  muted: boolean;
  volume: number;
  rate: number;
  /**
   * The clips that follow, for Auto-play. `null` when the clip has no Previous / Next (a private clip): it only ever loops.
   * An empty list means there is nothing after it.
   */
  queue: PlaylistEntry[] | null;
};

/** One showing of the card; a new number makes the card start over with the new clip. */
export type MiniSession = MiniClip & { session: number };

/**
 * The mini player is a phone feature. This is Tailwind's `md` breakpoint (the same one that shows the bottom bar and hides
 * the side bar), so "mobile" means the same thing everywhere. Wider windows keep the viewer exactly as it was.
 */
export const MOBILE_VIEWPORT = "(width < 48rem)";

export function isMobileViewport() {
  return typeof window !== "undefined" && window.matchMedia(MOBILE_VIEWPORT).matches;
}

let current: MiniSession | null = null;
let sessions = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const getMini = () => current;

/** Shows the card for this clip, replacing any clip it was showing. */
export function showMini(clip: MiniClip) {
  sessions += 1;
  current = { ...clip, session: sessions };
  emit();
}

/** Closes the card (the card releases the video when it goes away). */
export function closeMini() {
  if (!current) return;
  current = null;
  emit();
}

export function useMini() {
  return useSyncExternalStore(subscribe, getMini, () => null);
}

/** What the card on screen can do for the rest of the app; the card registers it while it is mounted. */
export type MiniHandle = { pause: () => void };

let handle: MiniHandle | null = null;

export function registerMiniHandle(next: MiniHandle) {
  handle = next;
  return () => {
    if (handle === next) handle = null;
  };
}

/** A card in the feed started playing with sound: the mini player stops talking over it. */
export function pauseMini() {
  handle?.pause();
}

/**
 * Where the mini player was when it was opened again, so the viewer carries on from the same second and in the same
 * state (a paused video opens paused). It is only good for a moment: it belongs to the tap that is opening the viewer.
 */
export type MiniResume = { id: string; at: number; playing: boolean; muted: boolean; volume: number; rate: number; stamp: number };

export const RESUME_WINDOW_MS = 15_000;

let resume: MiniResume | null = null;

export function setMiniResume(value: Omit<MiniResume, "stamp">, now = Date.now()) {
  resume = { ...value, stamp: now };
}

/** The pending resume for this clip, if one was set a moment ago. Reading it does not use it up. */
export function peekMiniResume(id: string, now = Date.now()): MiniResume | null {
  if (!resume || resume.id !== id || now - resume.stamp > RESUME_WINDOW_MS) return null;
  return resume;
}

export function clearMiniResume() {
  resume = null;
}
