"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { adminSections } from "@/config/admin";
import { cn } from "@/lib/utils";

/** Section links. Shown only when there is more than one section, so a lone Overview does not get a menu of its own. */
export function AdminNav() {
  const pathname = usePathname();
  if (adminSections.length < 2) return null;
  return (
    <nav aria-label="Admin sections" className="no-scrollbar -mx-1 mt-3 flex gap-1 overflow-x-auto px-1">
      {adminSections.map((section) => {
        const active = section.href === "/admin" ? pathname === "/admin" : pathname.startsWith(section.href);
        return (
          <Link
            key={section.href}
            href={section.href}
            aria-current={active ? "page" : undefined}
            className={cn("shrink-0 rounded-full px-3 py-1.5 text-sm font-medium transition-colors", active ? "bg-active text-foreground" : "text-muted hover:bg-hover hover:text-foreground")}
          >
            {section.label}
          </Link>
        );
      })}
    </nav>
  );
}
