import { cn } from "@/lib/utils";

/**
 * "120/500" under a text box. It is always shown, turns to a warning near the limit, and says how many characters are
 * over once it has been passed. The text box itself is not cut off, so pasted text is never silently trimmed.
 */
export function CharCounter({ length, max, className }: { length: number; max: number; className?: string }) {
  const over = length > max;
  return (
    <p
      aria-live="polite"
      className={cn("text-xs tabular-nums", over ? "font-semibold text-danger" : length > max - 50 ? "text-foreground" : "text-muted", className)}
    >
      <span className="sr-only">{over ? `${length - max} characters over the limit of ${max}. ` : "Characters used: "}</span>
      {length}/{max}
      {over ? <span aria-hidden="true"> · {length - max} over</span> : null}
    </p>
  );
}
