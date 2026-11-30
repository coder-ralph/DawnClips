import { Fragment } from "react";
import { MentionLink } from "@/components/social/mention-link";
import { SafeLink } from "@/components/ui/safe-link";
import { blockedReasonText, linkify } from "@/lib/linkify";
import { splitMentions } from "@/lib/mentions";

/**
 * Shows a piece of user text with its web addresses as clickable links. It returns plain inline content (no wrapper),
 * so the paragraph around it keeps its own spacing, line breaks and colours. It never makes a preview, thumbnail or
 * embed itself (a comment's preview card is a separate component, made through the server). An address that is on the block list or looks deceptive stays plain text with a short note.
 * With `mentions`, an "@username" outside a web address also becomes a link to that profile when it is a real account
 * (a post's description and a comment can mention people; a title cannot, so it is shown without).
 */
export function LinkedText({ text, mentions = false }: { text: string; mentions?: boolean }) {
  return (
    <>
      {linkify(text).map((segment, index) => {
        if (segment.kind === "text") {
          if (!mentions || !segment.text.includes("@")) return segment.text;
          return (
            <Fragment key={index}>
              {splitMentions(segment.text).map((part, partIndex) =>
                part.kind === "text" ? part.text : <MentionLink key={partIndex} handle={part.handle} text={part.text} />,
              )}
            </Fragment>
          );
        }
        if (segment.kind === "link") {
          return (
            <SafeLink key={index} href={segment.href} host={segment.host} shortener={segment.shortener}>
              {segment.text}
            </SafeLink>
          );
        }
        return (
          <span key={index} title={blockedReasonText[segment.reason]}>
            <span className="break-words [overflow-wrap:anywhere]">{segment.text}</span>
            <span className="ml-1 whitespace-nowrap rounded bg-card px-1.5 py-0.5 align-middle text-[11px] font-medium text-muted">Link disabled</span>
          </span>
        );
      })}
    </>
  );
}
