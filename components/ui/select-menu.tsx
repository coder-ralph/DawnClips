"use client";

import { Check, ChevronDown } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { inputClass } from "@/components/ui/field";
import { cn } from "@/lib/utils";

const listMaxHeight = 320;

export type SelectOption = { value: string; label: string };

/**
 * Single-choice dropdown that looks and behaves like the Country and Favorite roles pickers: a field with a chevron, a
 * list under it with the chosen row marked by the gold check, the highlighted row shaded, and the same keyboard handling
 * (arrows, Home/End, Enter or Space to choose, Escape closes only the list so an open dialog stays, typing jumps to a
 * match). It replaces the browser's own <select> list, which cannot be styled. The choice goes out in a hidden field named
 * `name`, so it works inside a plain <form action> exactly like the <select> it replaces.
 */
export function SelectMenu({
  id,
  name,
  options,
  defaultValue,
  onChange,
  labelledBy,
  ariaLabel,
}: {
  id?: string;
  name: string;
  options: readonly SelectOption[];
  defaultValue: string;
  onChange?: (value: string) => void;
  /** The id of the element that labels this field (use this or `ariaLabel` when there is no <label htmlFor={id}>). */
  labelledBy?: string;
  ariaLabel?: string;
}) {
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const typeahead = useRef({ text: "", timer: 0 });
  const [value, setValue] = useState(() => (options.some((option) => option.value === defaultValue) ? defaultValue : options[0]?.value ?? ""));
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const [active, setActive] = useState(0);
  const optionId = (index: number) => `${listId}-${index}`;
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const current = options[selectedIndex];

  const close = useCallback(() => setOpen(false), []);

  function openList() {
    if (open) return;
    // Open upward when there is little room below (end of a scrolling dialog or page, or the keyboard on a phone).
    const button = buttonRef.current;
    if (button) {
      const rect = button.getBoundingClientRect();
      const dialogRect = button.closest("dialog")?.getBoundingClientRect();
      const viewport = window.visualViewport;
      const floor = Math.min(dialogRect?.bottom ?? Infinity, viewport ? viewport.offsetTop + viewport.height : window.innerHeight);
      const below = floor - rect.bottom;
      const room = rect.top - (dialogRect?.top ?? 0);
      const needed = Math.min(listMaxHeight, options.length * 40 + 16) + 16;
      setAbove(below < needed && room >= needed);
    }
    setActive(selectedIndex);
    setOpen(true);
  }

  function choose(index: number) {
    const option = options[index];
    if (!option) return;
    setValue(option.value);
    setOpen(false);
    if (option.value !== value) onChange?.(option.value);
  }

  // Opening downward near the end of a scrolling form: bring the whole list into view.
  useEffect(() => {
    if (open) listRef.current?.scrollIntoView({ block: "nearest" });
  }, [open]);

  // Keep the highlighted row visible inside a list that scrolls, without moving the page or dialog behind it.
  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const row = document.getElementById(`${listId}-${active}`);
    if (!list || !row) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [open, active, listId]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) close();
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, close]);

  useEffect(() => {
    const state = typeahead.current;
    return () => window.clearTimeout(state.timer);
  }, []);

  function onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) openList();
      else setActive((index) => Math.min(options.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) openList();
      else setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Home" && open) {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End" && open) {
      event.preventDefault();
      setActive(options.length - 1);
    } else if (event.key === " " || event.key === "Enter") {
      // Never submits the form from here; opens the list, then chooses the highlighted row.
      event.preventDefault();
      if (!open) openList();
      else choose(active);
    } else if (event.key === "Escape" && open) {
      // Close the list only; a dialog behind it stays open.
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Tab") {
      close();
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Typing a few letters jumps to the first option that starts with them, as a native <select> does.
      const state = typeahead.current;
      window.clearTimeout(state.timer);
      state.text += event.key.toLowerCase();
      state.timer = window.setTimeout(() => {
        state.text = "";
      }, 700);
      const from = open ? active : selectedIndex;
      const order = [...options.keys()].map((_, offset) => (from + (state.text.length > 1 ? 0 : 1) + offset) % options.length);
      const match = order.find((index) => options[index].label.toLowerCase().startsWith(state.text));
      if (match !== undefined) {
        event.preventDefault();
        if (open) setActive(match);
        else choose(match);
      }
    }
  }

  return (
    <div ref={rootRef} className="relative">
      <input type="hidden" name={name} value={value} />
      <button
        ref={buttonRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-activedescendant={open ? optionId(active) : undefined}
        onClick={() => (open ? close() : openList())}
        onKeyDown={onKeyDown}
        onBlur={close}
        className={cn(inputClass, "flex items-center justify-between gap-3 text-left")}
      >
        <span className="min-w-0 flex-1 truncate">{current?.label}</span>
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 shrink-0 text-muted transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-labelledby={labelledBy}
          aria-label={labelledBy ? undefined : ariaLabel}
          // Keeps the button focused while the list is clicked or scrolled with its scrollbar.
          onMouseDown={(event) => event.preventDefault()}
          style={{ maxHeight: listMaxHeight }}
          className={cn(
            "absolute inset-x-0 z-30 overflow-y-auto overscroll-contain rounded-xl border bg-background p-1.5 shadow-[0_8px_30px_rgb(0_0_0/0.3)]",
            above ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          {options.map((option, index) => {
            const selected = option.value === value;
            return (
              <div
                key={option.value}
                id={optionId(index)}
                role="option"
                aria-selected={selected}
                onMouseMove={() => setActive(index)}
                onClick={() => choose(index)}
                className={cn("flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm", index === active && "bg-hover")}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {selected ? <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-accent-text" /> : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
