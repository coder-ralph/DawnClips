/**
 * @mentions. A mention is the plain text "@username" (3-20 letters, digits or "_"), written as the person typed it, in a
 * post's description or in a comment. The same rule runs in the browser (to show a link and to open the suggestions) and
 * in Postgres (public.extract_mention_handles, which decides who is told), so what looks like a mention is what is
 * counted as one. The "@" must start the text or follow a character that cannot be part of a name or an address, so an
 * e-mail address (name@host.com), "@@name" and an "@" inside a web address are not mentions.
 */

export const MENTION_HANDLE_MIN = 3;
export const MENTION_HANDLE_MAX = 20;
/** At most this many people are told by one post or comment (the database enforces it). */
export const MENTION_NOTIFY_MAX = 10;

const MENTION_SOURCE = "(?<![A-Za-z0-9_@./+-])@([A-Za-z0-9_]{3,20})(?![A-Za-z0-9_])";
const WORD_CHAR = /[A-Za-z0-9_]/;
const BEFORE_AT = /[A-Za-z0-9_@./+-]/;

export type MentionSegment = { kind: "text"; text: string } | { kind: "mention"; text: string; handle: string };

/** Splits a text into plain text and mentions. Joined together, the segments are exactly the input. */
export function splitMentions(text: string): MentionSegment[] {
  const segments: MentionSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(new RegExp(MENTION_SOURCE, "g"))) {
    const start = match.index ?? 0;
    if (start > last) segments.push({ kind: "text", text: text.slice(last, start) });
    segments.push({ kind: "mention", text: match[0], handle: match[1].toLowerCase() });
    last = start + match[0].length;
  }
  if (last < text.length) segments.push({ kind: "text", text: text.slice(last) });
  return segments;
}

/** The distinct usernames mentioned in a text, lower case, in the order they first appear. */
export function extractMentionHandles(text: string): string[] {
  const seen = new Set<string>();
  for (const segment of splitMentions(text)) if (segment.kind === "mention") seen.add(segment.handle);
  return [...seen];
}

/** The "@query" being typed at the caret: where it starts and ends in the text, and what follows the "@". */
export type MentionTrigger = { start: number; end: number; query: string };

/**
 * Whether the caret is inside an "@name" the person is typing. The "@" has to start the text or follow a character that
 * cannot belong to a name or address ("a@b" and "@@" never open the suggestions). The trigger covers the whole word, so
 * choosing a person replaces what is typed on both sides of the caret.
 */
export function findMentionTrigger(value: string, caret: number): MentionTrigger | null {
  const position = Math.min(Math.max(caret, 0), value.length);
  let start = position;
  while (start > 0 && WORD_CHAR.test(value[start - 1]) && position - start <= MENTION_HANDLE_MAX) start -= 1;
  if (start === 0 || value[start - 1] !== "@") return null;
  const at = start - 1;
  if (at > 0 && BEFORE_AT.test(value[at - 1])) return null;
  let end = position;
  while (end < value.length && WORD_CHAR.test(value[end]) && end - start < MENTION_HANDLE_MAX) end += 1;
  return { start: at, end, query: value.slice(start, position) };
}

/** Replaces the typed "@query" with "@username " (the space is skipped when whitespace already follows). */
export function applyMention(value: string, trigger: MentionTrigger, username: string) {
  const after = value.slice(trigger.end);
  const space = after.length === 0 || !/^\s/.test(after) ? " " : "";
  const inserted = `@${username}${space}`;
  return { value: value.slice(0, trigger.start) + inserted + after, caret: trigger.start + inserted.length };
}

/**
 * What the "@ Mention" button does: puts an "@" at the caret (replacing any selection), with a space in front when the
 * text before it would otherwise swallow the "@", so the suggestions open at once.
 */
export function insertMentionStarter(value: string, selectionStart: number | null, selectionEnd: number | null) {
  const start = Math.min(Math.max(selectionStart ?? value.length, 0), value.length);
  const end = Math.min(Math.max(selectionEnd ?? start, start), value.length);
  const needsSpace = start > 0 && !/\s/.test(value[start - 1]);
  const inserted = needsSpace ? " @" : "@";
  return { value: value.slice(0, start) + inserted + value.slice(end), caret: start + inserted.length };
}
