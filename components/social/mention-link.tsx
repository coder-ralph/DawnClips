"use client";

import { ProfileHoverLink } from "@/components/social/profile-hover-card";
import { useResolvedMention } from "@/lib/mention-resolve";

/**
 * One "@username" in a post or comment. It becomes a link to that profile (with the hover card on a mouse) only when the
 * name belongs to a real, visible account; any other "@something", and every name until the answer arrives, is plain text.
 * A click on it never counts as a click on the card or viewer around the text.
 */
export function MentionLink({ handle, text }: { handle: string; text: string }) {
  const resolved = useResolvedMention(handle);
  if (resolved?.status !== "found") return <>{text}</>;
  return (
    <ProfileHoverLink
      username={resolved.username}
      href={`/profile/${resolved.username}`}
      onClick={(event) => event.stopPropagation()}
      className="font-semibold text-accent-text hover:underline focus-visible:underline"
    >
      {text}
    </ProfileHoverLink>
  );
}
