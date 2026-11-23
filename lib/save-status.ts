"use client";

import { useSyncExternalStore } from "react";

/**
 * Whether the preferences on the Settings page are saved. The page header shows it ("All changes saved") while the
 * form further down is the one that knows, so both read this tiny store.
 */
export type SaveStatus = "saved" | "saving" | "error";

let status: SaveStatus = "saved";
const listeners = new Set<() => void>();

export function setSaveStatus(next: SaveStatus) {
  if (status === next) return;
  status = next;
  for (const listener of listeners) listener();
}

export function getSaveStatus() {
  return status;
}

export function useSaveStatus() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => status,
    () => "saved" as SaveStatus,
  );
}
