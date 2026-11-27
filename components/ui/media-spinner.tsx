import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/** A round spinner badge centred over a picture or video while it is still downloading. Never takes clicks. */
export function MediaSpinner({ label = "Loading", className }: { label?: string; className?: string }) {
  return (
    <span className={cn("pointer-events-none absolute inset-0 z-[1] flex items-center justify-center", className)}>
      <span role="status" className="flex h-12 w-12 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm">
        <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin" />
        <span className="sr-only">{label}</span>
      </span>
    </span>
  );
}
