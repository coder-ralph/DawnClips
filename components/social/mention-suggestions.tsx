"use client";

import { Avatar } from "@/components/ui/avatar";
import type { MentionPicker } from "@/components/social/use-mention-picker";
import { followersLabel } from "@/lib/profile-preview";
import { cn } from "@/lib/utils";

/**
 * The list of people under (or, for a box at the bottom of the screen, above) a text box while an "@name" is being typed.
 * Put it inside a `relative` wrapper around the text box. The picker keeps the text box focused, so a tap on a person
 * must not take focus away (onMouseDown is prevented), and the rows are real buttons for screen readers through the
 * listbox wiring on the text box.
 */
export function MentionSuggestions({ picker, placement = "below", className }: { picker: MentionPicker; placement?: "above" | "below"; className?: string }) {
  if (!picker.open) return null;
  const empty = picker.people.length === 0;
  if (empty && picker.loading) return null;
  const heading = picker.scope === "following" ? "Following" : "All users";
  return (
    <div
      className={cn(
        // A solid surface from the popover tokens (zinc-900 in the dark theme, white in the light one). It sits above the
        // dropzone, the comment buttons and the like counters, none of which may show through.
        "absolute inset-x-0 z-50 overflow-hidden rounded-xl border border-popover-line bg-popover shadow-popover",
        placement === "above" ? "bottom-full mb-2" : "top-full mt-2",
        className,
      )}
    >
      {empty ? (
        <p role="status" className="px-4 py-3 text-sm text-muted">
          {picker.failed
            ? "Could not load people. Keep typing a username."
            : picker.scope === "following"
              ? "You are not following anyone yet. Type a username to search."
              : "No one found."}
        </p>
      ) : (
        <>
          <p className="border-b border-popover-line px-4 pb-2 pt-3 text-sm font-medium text-muted">{heading}</p>
          <ul id={picker.listboxId} role="listbox" aria-label="People you can mention" className="max-h-64 overflow-y-auto overscroll-contain py-1">
            {picker.people.map((person, index) => {
              const followers = followersLabel(person.followers);
              return (
                <li
                  key={person.id}
                  id={picker.optionId(index)}
                  role="option"
                  aria-selected={index === picker.activeIndex}
                  aria-disabled={person.canMention ? undefined : true}
                  // Keep focus in the text box so the tap is not lost to a blur.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => picker.choose(person)}
                  className={cn(
                    "flex items-center gap-3 px-4 py-2.5 transition-colors",
                    person.canMention ? "cursor-pointer" : "cursor-not-allowed opacity-60",
                    // The row the arrow keys are on (and Enter would choose) has the accent tint and bar; the row under
                    // the pointer has the neutral hover tint, so the two can be told apart.
                    index === picker.activeIndex ? "bg-accent-soft shadow-[inset_3px_0_0_var(--accent)]" : person.canMention ? "hover:bg-popover-hover" : "",
                  )}
                >
                  <Avatar src={person.avatarUrl} name={person.displayName} size={40} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-bold leading-5">{person.displayName}</span>
                    <span className="block truncate text-[13px] leading-5 text-muted">
                      @{person.username}
                      {person.canMention ? (followers ? ` · ${followers}` : "") : " · Doesn't allow @mentions"}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
