"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * Which written "@names" are real accounts. Every mention on the page asks here; the questions made in the same moment
 * go out as one request, and the answers are kept for a few minutes, so a feed of posts that name the same people asks
 * once. Until the answer arrives (or when it cannot be fetched) the "@name" stays plain text.
 */
export type ResolvedMention = { status: "found"; username: string; displayName: string } | { status: "missing" };

const KEEP_MS = 5 * 60_000;
const BATCH = 20;
const cache = new Map<string, { value: ResolvedMention; at: number }>();
const queued = new Set<string>();
const inFlight = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

function emit() {
  for (const listener of listeners) listener();
}

async function flush() {
  timer = null;
  const handles = [...queued].filter((handle) => !inFlight.has(handle));
  queued.clear();
  for (let index = 0; index < handles.length; index += BATCH) {
    const group = handles.slice(index, index + BATCH);
    group.forEach((handle) => inFlight.add(handle));
    try {
      const response = await fetch(`/api/mentions/resolve?${group.map((handle) => `u=${encodeURIComponent(handle)}`).join("&")}`);
      if (!response.ok) continue;
      const body = (await response.json()) as { people?: Array<{ username: string; displayName: string }> };
      const found = new Map((body.people ?? []).map((person) => [person.username.toLowerCase(), person]));
      const now = Date.now();
      for (const handle of group) {
        const person = found.get(handle);
        cache.set(handle, { value: person ? { status: "found", username: person.username, displayName: person.displayName } : { status: "missing" }, at: now });
      }
      emit();
    } catch {
      // Offline or the server is busy: the name stays plain text and is asked about again the next time it appears.
    } finally {
      group.forEach((handle) => inFlight.delete(handle));
    }
  }
}

function request(handle: string) {
  const known = cache.get(handle);
  if (known && Date.now() - known.at < KEEP_MS) return;
  if (inFlight.has(handle)) return;
  queued.add(handle);
  timer ??= setTimeout(flush, 30);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The answer for one lowercase username: null while it is not known yet. */
export function useResolvedMention(handle: string): ResolvedMention | null {
  const value = useSyncExternalStore(
    subscribe,
    () => cache.get(handle)?.value ?? null,
    () => null,
  );
  useEffect(() => {
    request(handle);
  }, [handle]);
  return value;
}
