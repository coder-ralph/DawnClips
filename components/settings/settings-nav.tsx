"use client";

import { Ban, Bell, Lock, Play, Shield, Sun, Trash2, User, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { cn } from "@/lib/utils";

export const settingsSections: Array<{ id: string; label: string; icon: LucideIcon; danger?: boolean }> = [
  { id: "profile", label: "Public profile", icon: User },
  { id: "security", label: "Sign-in & security", icon: Shield },
  { id: "people", label: "Blocked & muted", icon: Ban },
  { id: "appearance", label: "Appearance", icon: Sun },
  { id: "privacy", label: "Privacy", icon: Lock },
  { id: "playback", label: "Playback", icon: Play },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "delete", label: "Delete account", icon: Trash2, danger: true },
];

/** After a click on a section link, the page scrolls there; until it arrives the scroll must not pick another section. */
let chosenUntil = 0;

/** Which section is under the top of the page, kept up to date while scrolling. */
function useActiveSection() {
  const [active, setActive] = useState(settingsSections[0].id);

  useEffect(() => {
    const nodes = settingsSections.map((section) => document.getElementById(section.id)).filter((node): node is HTMLElement => Boolean(node));
    if (nodes.length === 0) return;
    const atEnd = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target.id);
          else visible.delete(entry.target.id);
        }
        // The topmost section that is in the reading band wins, except at the very end of the page (see below).
        const first = nodes.find((node) => visible.has(node.id));
        if (Date.now() < chosenUntil) return;
        if (atEnd()) setActive(nodes[nodes.length - 1].id);
        else if (first) setActive(first.id);
      },
      { rootMargin: "-18% 0px -68% 0px" },
    );
    for (const node of nodes) observer.observe(node);
    // At the very end of the page the last short section can never reach the band, so it is chosen by position.
    const onScroll = () => {
      if (Date.now() < chosenUntil) return;
      if (atEnd()) setActive(nodes[nodes.length - 1].id);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  return [active, setActive] as const;
}

function useGoToSection(setActive: (id: string) => void) {
  return useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>, id: string) => {
      const node = document.getElementById(id);
      if (!node) return;
      event.preventDefault();
      setActive(id);
      chosenUntil = Date.now() + 900;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      node.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
      window.history.replaceState(null, "", `#${id}`);
    },
    [setActive],
  );
}

/** Section list beside the content on wide screens. */
export function SettingsSideNav({ labels }: { labels?: Partial<Record<string, string>> }) {
  const [active, setActive] = useActiveSection();
  const go = useGoToSection(setActive);
  return (
    <nav aria-label="Settings sections" className="space-y-0.5">
      {settingsSections.map(({ id, label, icon: Icon, danger }, index) => (
        <div key={id}>
          {danger ? <div className="my-2 border-t" /> : null}
          <a
            href={`#${id}`}
            onClick={(event) => go(event, id)}
            aria-current={active === id ? "location" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-text",
              active === id ? "bg-hover font-semibold text-foreground" : "font-medium text-muted hover:text-foreground",
              danger && "text-danger hover:bg-danger-soft hover:text-danger",
              index === 0 && "mt-0",
            )}
          >
            <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span className="truncate">{labels?.[id] ?? label}</span>
          </a>
        </div>
      ))}
    </nav>
  );
}

/** The same list as a row of pills under the header on narrow screens. */
export function SettingsPills({ labels }: { labels?: Partial<Record<string, string>> }) {
  const [active, setActive] = useActiveSection();
  const go = useGoToSection(setActive);
  useEffect(() => {
    // Keep the active pill in view as the page scrolls.
    document.querySelector<HTMLElement>('[data-settings-pill][aria-current="location"]')?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [active]);
  return (
    <nav aria-label="Settings sections" className="sticky top-[6.5rem] z-10 border-b bg-background/95 backdrop-blur md:top-14 lg:hidden">
      <ul className="no-scrollbar flex gap-1.5 overflow-x-auto px-3 py-2">
        {settingsSections.map(({ id, label, danger }) => (
          <li key={id} className="shrink-0">
            <a
              href={`#${id}`}
              data-settings-pill
              onClick={(event) => go(event, id)}
              aria-current={active === id ? "location" : undefined}
              className={cn(
                "block rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent-text",
                active === id ? "bg-foreground text-background" : danger ? "text-danger hover:bg-danger-soft" : "text-muted hover:bg-hover hover:text-foreground",
              )}
            >
              {labels?.[id] ?? label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
