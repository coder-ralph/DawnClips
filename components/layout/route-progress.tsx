"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { beginNavigation, endNavigation, isRouteLoading, startsNavigation, subscribeRouteLoading } from "@/lib/route-progress";

/** Quick answers never show the bar; it only appears when loading takes longer than this. */
const SHOW_AFTER_MS = 120;
/** A page that swaps one loading state for the next must not make the bar finish and start again. */
const FINISH_GRACE_MS = 60;

type Phase = "idle" | "start" | "running" | "done";

const barStyle: Record<Phase, React.CSSProperties> = {
  idle: { width: "0%", opacity: 0, transition: "none" },
  start: { width: "0%", opacity: 1, transition: "none" },
  // Races ahead, then slows down and never quite arrives: it only completes when the page is really there.
  running: { width: "85%", opacity: 1, transition: "width 8s cubic-bezier(0.1, 0.8, 0.2, 1)" },
  done: { width: "100%", opacity: 0, transition: "width 150ms ease-out, opacity 250ms ease 150ms" },
};

/**
 * A thin gold bar at the very top of the window (desktop only) while a page is loading: from the click on a link until
 * the new page has its data. Instant pages never show it (see SHOW_AFTER_MS). It listens for link clicks and for pages
 * that are waiting (lib/route-progress.ts), so no page has to know about it. Reduced motion: the global rule makes
 * every transition instant, so the bar just appears and disappears.
 */
export function RouteProgress() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const active = useSyncExternalStore(subscribeRouteLoading, isRouteLoading, () => false);
  const [phase, setPhase] = useState<Phase>("idle");
  const phaseRef = useRef<Phase>("idle");
  const timers = useRef<{ show?: number; finish?: number; reset?: number; frame?: number }>({});

  function go(next: Phase) {
    phaseRef.current = next;
    setPhase(next);
  }

  // The new address has arrived.
  const location = `${pathname}?${search}`;
  const lastLocation = useRef(location);
  useEffect(() => {
    if (lastLocation.current === location) return;
    lastLocation.current = location;
    endNavigation();
  }, [location]);

  // Start the bar when a link to another page is clicked.
  useEffect(() => {
    function onClick(event: MouseEvent) {
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link) return;
      if (
        startsNavigation(
          { href: link.href, target: link.target, download: link.hasAttribute("download"), attributeHref: link.getAttribute("href") },
          event,
          { href: window.location.href },
        )
      ) {
        beginNavigation();
      }
    }
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  useEffect(() => {
    const t = timers.current;
    if (active) {
      window.clearTimeout(t.finish);
      window.clearTimeout(t.reset);
      if (phaseRef.current === "idle" || phaseRef.current === "done") {
        window.clearTimeout(t.show);
        t.show = window.setTimeout(() => {
          go("start");
          // Two frames: the bar has to be painted at 0% before it can grow.
          t.frame = window.requestAnimationFrame(() => {
            t.frame = window.requestAnimationFrame(() => go("running"));
          });
        }, SHOW_AFTER_MS);
      }
      return;
    }
    window.clearTimeout(t.show);
    if (phaseRef.current === "start" || phaseRef.current === "running") {
      t.finish = window.setTimeout(() => {
        window.cancelAnimationFrame(t.frame ?? 0);
        go("done");
        t.reset = window.setTimeout(() => go("idle"), 450);
      }, FINISH_GRACE_MS);
    }
  }, [active]);

  useEffect(() => {
    const t = timers.current;
    return () => {
      window.clearTimeout(t.show);
      window.clearTimeout(t.finish);
      window.clearTimeout(t.reset);
      window.cancelAnimationFrame(t.frame ?? 0);
    };
  }, []);

  return (
    <div aria-hidden="true" data-phase={phase} className="pointer-events-none fixed inset-x-0 top-0 z-[60] hidden h-[1.5px] md:block">
      <div className="h-full bg-accent shadow-[0_0_8px_var(--accent)]" style={barStyle[phase]} />
    </div>
  );
}
