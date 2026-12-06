import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The loading state for the lighter pages (Notifications, Saved, Profile, Settings, Discover players, ...): a small
 * spinner under a page header that is already on screen. It fades in only after a short wait (see .quiet-loader), so a
 * page that answers quickly shows nothing at all and never flashes. Full shimmering skeletons stay on Home and Explore,
 * where video and photo cards take a moment and the shape of what is coming is worth showing.
 */
export function QuietLoader({ label = "Loading", className }: { label?: string; className?: string }) {
  return (
    <div role="status" aria-label={label} className={cn("quiet-loader flex justify-center py-16 text-muted", className)}>
      <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin" />
    </div>
  );
}
