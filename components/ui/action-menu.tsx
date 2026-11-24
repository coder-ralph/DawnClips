"use client";

import { Check, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export type MenuItem = {
  label: string;
  icon?: LucideIcon;
  href?: string;
  onSelect?: () => void;
  danger?: boolean;
  /** When set, the item acts as a radio option and shows a check mark if true. */
  checked?: boolean;
  /** Optional trailing text such as a countdown. */
  meta?: string;
  disabled?: boolean;
  /** Draw a divider above this item. */
  separatorBefore?: boolean;
};

/**
 * Small accessible popover menu (WAI-ARIA menu button pattern): arrow keys,
 * Home/End, Escape, outside click, and focus returns to the trigger.
 */
export function ActionMenu({
  label,
  title,
  items,
  children,
  align = "end",
  side = "bottom",
  className,
  buttonClassName,
  floating = false,
}: {
  label: string;
  /** Optional hover tooltip for the button (the label is still what screen readers announce). */
  title?: string;
  items: MenuItem[];
  children: React.ReactNode;
  align?: "start" | "end";
  side?: "top" | "bottom";
  className?: string;
  buttonClassName?: string;
  /**
   * Places the menu relative to the screen instead of the button, so a scrolling or clipping parent (a comment list with
   * its own scrollbar) cannot cut it off or stretch its scroll area. It opens upward near the bottom of the screen and
   * closes when the page or the list scrolls, because it would no longer sit next to its button.
   */
  floating?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [spot, setSpot] = useState<React.CSSProperties | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const first = menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])');
    first?.focus();
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    // A scroll that is still settling from just before the click must not close the menu it opened.
    const openedAt = Date.now();
    const close = () => {
      if (Date.now() - openedAt > 250) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    if (floating) {
      window.addEventListener("scroll", close, { capture: true, passive: true });
      window.addEventListener("resize", close);
    }
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", close, { capture: true });
      window.removeEventListener("resize", close);
    };
  }, [open, floating]);

  function toggle() {
    if (open) return setOpen(false);
    if (floating && buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      // Each row is about 44px tall, plus the menu's padding and the gap under the button.
      const needed = items.length * 44 + 12 + 8;
      const above = rect.bottom + needed > window.innerHeight && rect.top > needed;
      setSpot({
        ...(above ? { bottom: window.innerHeight - rect.top + 8 } : { top: rect.bottom + 8 }),
        ...(align === "end" ? { right: Math.max(8, window.innerWidth - rect.right) } : { left: Math.max(8, rect.left) }),
        maxWidth: "calc(100vw - 16px)",
      });
    }
    setOpen(true);
  }

  function onMenuKeyDown(event: React.KeyboardEvent) {
    const nodes = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])') ?? []);
    const index = nodes.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (event.key === "ArrowDown") next = (index + 1) % nodes.length;
    else if (event.key === "ArrowUp") next = (index - 1 + nodes.length) % nodes.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = nodes.length - 1;
    else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
      return;
    } else if (event.key === "Tab") {
      setOpen(false);
      return;
    } else return;
    event.preventDefault();
    nodes[next]?.focus();
  }

  const itemClass = (danger?: boolean) =>
    cn(
      "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent",
      danger ? "text-danger" : "text-foreground",
    );

  return (
    <div ref={rootRef} className={cn("relative inline-flex", className)}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            toggle();
          }
        }}
        className={buttonClassName}
      >
        {children}
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={id}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          style={floating ? (spot ?? undefined) : undefined}
          className={cn(
            "z-30 min-w-52 rounded-xl border bg-background p-1.5 shadow-[0_8px_30px_rgb(0_0_0/0.3)]",
            floating ? "fixed" : cn("absolute", side === "top" ? "bottom-full mb-2" : "top-full mt-2", align === "end" ? "right-0" : "left-0"),
          )}
        >
          {items.map((item) => {
            const Icon = item.icon;
            const content = (
              <>
                {Icon ? <Icon aria-hidden="true" className="h-[18px] w-[18px] shrink-0" /> : null}
                <span className="flex-1">{item.label}</span>
                {item.meta ? <span className="text-xs font-normal tabular-nums text-muted">{item.meta}</span> : null}
                {item.checked ? <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-accent-text" /> : null}
              </>
            );
            const node = item.href ? (
              <Link
                key={item.label}
                href={item.href}
                role="menuitem"
                tabIndex={-1}
                onClick={() => setOpen(false)}
                className={itemClass(item.danger)}
              >
                {content}
              </Link>
            ) : (
              <button
                key={item.label}
                type="button"
                role={item.checked === undefined ? "menuitem" : "menuitemradio"}
                aria-checked={item.checked === undefined ? undefined : item.checked}
                disabled={item.disabled}
                tabIndex={-1}
                onClick={() => {
                  setOpen(false);
                  // The item is about to leave the page, so focus goes back to the button first; a dialog or an edit
                  // box opened by the item then returns focus to a real element, not to the page body.
                  buttonRef.current?.focus();
                  item.onSelect?.();
                }}
                className={itemClass(item.danger)}
              >
                {content}
              </button>
            );
            return item.separatorBefore ? (
              <div key={item.label} role="none">
                <div role="separator" className="my-1.5 h-px bg-line" />
                {node}
              </div>
            ) : (
              node
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
