"use client";

import { useSaveStatus } from "@/lib/save-status";
import { cn } from "@/lib/utils";

/** The quiet "All changes saved" note in the Settings header. */
export function SaveStatusNote() {
  const status = useSaveStatus();
  const label = status === "saving" ? "Saving…" : status === "error" ? "Not saved" : "All changes saved";
  return (
    <p role="status" aria-live="polite" className="flex items-center gap-1.5 text-xs text-muted">
      <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", status === "saved" ? "bg-success" : status === "saving" ? "bg-accent" : "bg-danger")} />
      <span className="hidden sm:inline">{label}</span>
      <span className="sr-only sm:hidden">{label}</span>
    </p>
  );
}
