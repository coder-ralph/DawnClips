/**
 * "Allow @mentions from": who may write "@yourname" in a comment, reply, clip description or photo post and have it count
 * as a mention of you. The database decides (public.mention_allowed); this file holds the names and the wording the
 * Settings page and the error messages share.
 */

export const MENTION_POLICIES = ["everyone", "following", "none"] as const;
export type MentionPolicy = (typeof MENTION_POLICIES)[number];

/** A stored value as a policy; anything unknown (or a row from before the setting existed) is "everyone", the old behaviour. */
export function normalizeMentionPolicy(value: unknown): MentionPolicy {
  return MENTION_POLICIES.find((policy) => policy === value) ?? "everyone";
}

export const mentionPolicyOptions: ReadonlyArray<{ value: MentionPolicy; label: string; description: string }> = [
  { value: "everyone", label: "Everyone", description: "Anyone can @mention you." },
  { value: "following", label: "People you follow", description: "Only people you follow can @mention you." },
  { value: "none", label: "No one", description: "Nobody can @mention you." },
];

/** "@ana doesn't allow @mentions from you." / "@ana and @ben don't allow @mentions from you." */
export function mentionDeniedMessage(handles: readonly string[]) {
  const names = handles.map((handle) => `@${handle.replace(/^@/, "")}`);
  if (names.length === 0) return "That person doesn't allow @mentions from you.";
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${list} ${names.length === 1 ? "doesn't" : "don't"} allow @mentions from you. Remove the @mention to post.`;
}

/** The usernames in the database's "mention not allowed: @a, @b" error, or null when the message is another error. */
export function parseDeniedMentions(message: string): string[] | null {
  const match = /mention not allowed: ([A-Za-z0-9_@, ]+)/.exec(message);
  if (!match) return null;
  return match[1].split(",").map((name) => name.trim().replace(/^@/, "").toLowerCase()).filter(Boolean);
}
