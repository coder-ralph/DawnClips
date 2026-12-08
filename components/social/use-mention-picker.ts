"use client";

import { type KeyboardEvent, type RefObject, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { applyMention, findMentionTrigger, insertMentionStarter, type MentionTrigger } from "@/lib/mentions";

export type MentionPerson = { id: string; username: string; displayName: string; avatarUrl: string | null; following: boolean; followers: number | null; canMention: boolean };
type Answer = { scope: "none" | "following" | "all"; people: MentionPerson[] };

const FOLLOWING_KEEP_MS = 60_000;
let followingAnswer: { at: number; answer: Answer } | null = null;

export type MentionPicker = ReturnType<typeof useMentionPicker>;

/**
 * Typing "@" in a text box (or pressing its @ button) opens a list of people; choosing one writes "@username " into the
 * text. It watches the caret, so it opens only while the caret is inside an "@name", asks the server as the name is typed
 * (an empty name is the people you follow), and is a WAI-ARIA combobox: arrows move, Enter or Tab choose, Escape closes
 * the list only (never the dialog or viewer around it).
 */
export function useMentionPicker({
  value,
  onChange,
  textareaRef,
  disabled = false,
  maxLength,
}: {
  value: string;
  onChange: (next: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
  /** For a box that is cut off at a length (a comment): a choice that would not fit is not made. */
  maxLength?: number;
}) {
  const listboxId = useId();
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [result, setResult] = useState<{ query: string; answer: Answer | null; failed: boolean }>({ query: "", answer: null, failed: false });
  const pendingCaret = useRef<number | null>(null);

  const found = useMemo(() => (disabled || !focused ? null : findMentionTrigger(value, caret)), [disabled, focused, value, caret]);
  // Escape closes the list for the "@" being typed. Once the caret leaves it (or the "@" is deleted) the next "@" opens it again.
  if (dismissed !== null && !found) setDismissed(null);
  const trigger: MentionTrigger | null = found && found.start !== dismissed ? found : null;
  const open = trigger !== null;
  const query = trigger?.query ?? "";

  // Ask the server for the people to show. The previous answer stays on screen while the next one loads.
  useEffect(() => {
    if (!open) return;
    if (query === "" && followingAnswer && Date.now() - followingAnswer.at < FOLLOWING_KEEP_MS) {
      const cached = followingAnswer.answer;
      const id = window.setTimeout(() => setResult({ query: "", answer: cached, failed: false }), 0);
      return () => window.clearTimeout(id);
    }
    const controller = new AbortController();
    const id = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/mentions/suggest?q=${encodeURIComponent(query)}`, { signal: controller.signal });
        if (!response.ok) throw new Error("failed");
        const body = (await response.json()) as Answer;
        if (query === "") followingAnswer = { at: Date.now(), answer: body };
        setResult({ query, answer: body, failed: false });
      } catch (error) {
        if ((error as { name?: string }).name !== "AbortError") setResult({ query, answer: null, failed: true });
      }
    }, query === "" ? 0 : 140);
    return () => {
      window.clearTimeout(id);
      controller.abort();
    };
  }, [open, query]);

  // Put the caret where a choice or the @ button left it, once React has written the new text.
  useEffect(() => {
    if (pendingCaret.current === null) return;
    const node = textareaRef.current;
    const position = pendingCaret.current;
    pendingCaret.current = null;
    if (!node) return;
    node.focus();
    node.setSelectionRange(position, position);
  }, [value, textareaRef]);

  const loading = open && (result.query !== query || (result.answer === null && !result.failed));
  const people = useMemo(() => (open && result.answer ? result.answer.people : []), [open, result.answer]);
  const activeIndex = Math.min(active, Math.max(people.length - 1, 0));

  const choose = useCallback(
    (person: MentionPerson) => {
      // Someone who does not allow @mentions from you is shown, but never written into the text.
      if (!trigger || !person.canMention) return;
      const next = applyMention(value, trigger, person.username);
      if (maxLength !== undefined && next.value.length > maxLength) return;
      pendingCaret.current = next.caret;
      setCaret(next.caret);
      setActive(0);
      onChange(next.value);
    },
    [maxLength, onChange, trigger, value],
  );

  /** The @ button: an "@" at the caret, and the list opens for it. */
  const insertStarter = useCallback(() => {
    const node = textareaRef.current;
    if (!node || disabled) return;
    const next = insertMentionStarter(value, node.selectionStart, node.selectionEnd);
    if (maxLength !== undefined && next.value.length > maxLength) return;
    pendingCaret.current = next.caret;
    setCaret(next.caret);
    setFocused(true);
    setDismissed(null);
    setActive(0);
    // The text box gets focus once the new text is written (the effect above): focusing it now would read the caret from
    // the old text and the list would not open when the box had no focus yet.
    onChange(next.value);
  }, [disabled, maxLength, onChange, textareaRef, value]);

  /** Call from the text box's onChange too: the caret has moved with the typing before any select event arrives. */
  const syncCaret = useCallback((node: HTMLTextAreaElement) => {
    setCaret(node.selectionStart ?? node.value.length);
  }, []);

  /** Returns true when the key was used by the list, so the text box must not act on it as well. */
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!open || event.nativeEvent.isComposing) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(trigger?.start ?? null);
      return true;
    }
    if (people.length === 0) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((activeIndex + (event.key === "ArrowDown" ? 1 : -1) + people.length) % people.length);
      return true;
    }
    if ((event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.shiftKey) || event.key === "Tab") {
      event.preventDefault();
      choose(people[activeIndex]);
      return true;
    }
    return false;
  }

  const optionId = (index: number) => `${listboxId}-option-${index}`;

  return {
    open,
    query,
    people,
    scope: result.answer?.scope ?? null,
    loading,
    failed: open && result.failed,
    activeIndex,
    setActive,
    listboxId,
    optionId,
    choose,
    insertStarter,
    syncCaret,
    onKeyDown,
    /** Spread on the <textarea>: the combobox wiring and the events that keep the caret in step. */
    textareaProps: {
      role: "combobox" as const,
      "aria-haspopup": "listbox" as const,
      "aria-autocomplete": "list" as const,
      "aria-expanded": open && (people.length > 0 || loading || result.failed || result.answer !== null),
      "aria-controls": open ? listboxId : undefined,
      "aria-activedescendant": open && people.length > 0 ? optionId(activeIndex) : undefined,
      onSelect: (event: React.SyntheticEvent<HTMLTextAreaElement>) => syncCaret(event.currentTarget),
      onFocus: (event: React.FocusEvent<HTMLTextAreaElement>) => {
        setFocused(true);
        syncCaret(event.currentTarget);
      },
      onBlur: () => setFocused(false),
    },
  };
}
