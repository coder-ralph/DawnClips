"use client";

import { AtSign } from "lucide-react";
import { useRef } from "react";
import { MentionSuggestions } from "@/components/social/mention-suggestions";
import { useMentionPicker } from "@/components/social/use-mention-picker";
import { CharCounter } from "@/components/ui/char-counter";
import { clipTextLength } from "@/lib/clip-text";
import { cn } from "@/lib/utils";

/**
 * The text of a post, shared by New clip, New photo post and Edit: a Title (one line, the headline, with its own counter)
 * and, under a divider, a Description with an "@ Mention" button and its own counter, all in one card. Typing "@" in the
 * description (or pressing the button) lists people to mention. Neither field is cut off at its limit: the counter turns
 * to a warning and says how many characters are over, so pasted text is never silently trimmed.
 */
export function PostTextFields({
  idPrefix,
  title,
  onTitleChange,
  description,
  onDescriptionChange,
  titleMax,
  descriptionMax,
  titlePlaceholder = "What's your highlight?",
  descriptionPlaceholder = "Add a description. Type @ to mention someone.",
  disabled = false,
  autoFocus = false,
}: {
  idPrefix: string;
  title: string;
  onTitleChange: (next: string) => void;
  description: string;
  onDescriptionChange: (next: string) => void;
  titleMax: number;
  descriptionMax: number;
  titlePlaceholder?: string;
  descriptionPlaceholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const picker = useMentionPicker({ value: description, onChange: onDescriptionChange, textareaRef: textarea, disabled });
  const titleLength = clipTextLength(title);
  const descriptionLength = clipTextLength(description);
  const titleOver = titleLength > titleMax;
  const descriptionOver = descriptionLength > descriptionMax;

  return (
    <div className="relative">
      <div
        className={cn(
          "rounded-xl border border-line-strong bg-card/50 transition-colors focus-within:border-accent-text focus-within:outline-2 focus-within:outline-accent-text",
          disabled && "opacity-60",
        )}
      >
        <div className="flex items-center gap-3 px-3.5">
          <label htmlFor={`${idPrefix}-title`} className="sr-only">Title</label>
          <input
            id={`${idPrefix}-title`}
            type="text"
            value={title}
            onChange={(event) => onTitleChange(event.target.value)}
            onKeyDown={(event) => {
              // Enter finishes the title and moves on to the description; it must not post the form.
              if (event.key === "Enter") {
                event.preventDefault();
                textarea.current?.focus();
              }
            }}
            disabled={disabled}
            autoFocus={autoFocus}
            autoComplete="off"
            aria-invalid={titleOver}
            placeholder={titlePlaceholder}
            className="min-w-0 flex-1 bg-transparent py-3 text-base font-semibold outline-none placeholder:font-normal placeholder:text-muted md:text-[15px]"
          />
          <CharCounter length={titleLength} max={titleMax} className="shrink-0" />
        </div>
        <div aria-hidden="true" className="border-t border-line-strong/60" />
        <label htmlFor={`${idPrefix}-description`} className="sr-only">Description</label>
        <textarea
          ref={textarea}
          id={`${idPrefix}-description`}
          value={description}
          disabled={disabled}
          aria-invalid={descriptionOver}
          rows={3}
          placeholder={descriptionPlaceholder}
          {...picker.textareaProps}
          onChange={(event) => {
            onDescriptionChange(event.target.value);
            picker.syncCaret(event.currentTarget);
          }}
          onKeyDown={(event) => {
            picker.onKeyDown(event);
          }}
          className="block max-h-[40dvh] min-h-[5.5rem] w-full resize-none bg-transparent px-3.5 pb-1 pt-3 text-base leading-6 outline-none [field-sizing:content] placeholder:text-muted md:text-[15px]"
        />
        <div className="flex items-center justify-between gap-3 px-2 pb-2">
          <button
            type="button"
            disabled={disabled}
            // The text box keeps focus, so the "@" goes where the caret is.
            onMouseDown={(event) => event.preventDefault()}
            onClick={picker.insertStarter}
            className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-muted hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent-text disabled:cursor-not-allowed disabled:opacity-50"
          >
            <AtSign aria-hidden="true" className="h-4 w-4" />
            Mention
          </button>
          <CharCounter length={descriptionLength} max={descriptionMax} className="pr-1.5" />
        </div>
      </div>
      <MentionSuggestions picker={picker} placement="below" />
    </div>
  );
}
