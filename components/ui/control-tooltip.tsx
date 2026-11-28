import { cn } from "@/lib/utils";

/**
 * The label that appears over a player button on hover or keyboard focus, like YouTube's: "Mute" with the key as a small
 * keycap. It sits inside a wrapper that has the `group/tip` class and holds the button, so it follows that button only.
 * It is decoration for sighted mouse and keyboard users: the button keeps its own accessible name and `aria-keyshortcuts`,
 * so the bubble is hidden from screen readers. A touch screen has no hover, so it never shows there.
 */
export function ControlTooltip({
  label,
  keys,
  side = "top",
  align = "center",
  raised = false,
}: {
  label: string;
  /** The keyboard shortcut, shown as a keycap. */
  keys?: string;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  /** Lifts a top label clear of a popup that opens over the same button (the volume slider). */
  raised?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute z-30 flex items-center gap-2 whitespace-nowrap rounded-md bg-neutral-900/95 px-2.5 py-1.5 font-sans text-xs font-medium leading-4 text-white shadow-lg ring-1 ring-white/15 transition-opacity duration-100",
        "opacity-0 group-hover/tip:opacity-100 group-has-[:focus-visible]/tip:opacity-100",
        side === "top" ? (raised ? "bottom-full mb-[8.25rem]" : "bottom-full mb-2") : "top-full mt-2",
        align === "center" ? "left-1/2 -translate-x-1/2" : align === "start" ? "left-0" : "right-0",
      )}
    >
      {label}
      {keys ? <kbd className="rounded bg-white/20 px-1.5 font-sans text-[11px] font-semibold leading-4">{keys}</kbd> : null}
    </span>
  );
}
