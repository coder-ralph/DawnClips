/**
 * "Players to follow": people the signed-in person may want to follow, in the right-hand rails and on /explore/players
 * ("Discover players"). The choosing happens in the database (supabase/schema-phase24.sql, suggest_profiles); this file
 * only reads what it returns and words the little label under each name. Pure, so it is tested without a server.
 */
export type SuggestionReason = "follows_you" | "followed_by" | "new" | "suggested";

export type SuggestedProfile = {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  reason: SuggestionReason;
  /** For `followed_by`: the name of one person the viewer follows who follows them. */
  viaName: string | null;
};

/** How many people the rail shows. */
export const suggestionCount = 4;

/** How many people the "Discover players" page shows (the most suggest_profiles returns). */
export const discoverCount = 30;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reasons = new Set<string>(["follows_you", "followed_by", "new", "suggested"]);

/** Reads the jsonb from suggest_profiles. Rows that are not shaped right are skipped, and a person only appears once. */
export function mapSuggestedProfiles(raw: unknown): SuggestedProfile[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const people: SuggestedProfile[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || !uuidPattern.test(row.id) || typeof row.username !== "string" || !row.username) continue;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const reason = typeof row.reason === "string" && reasons.has(row.reason) ? (row.reason as SuggestionReason) : "suggested";
    const viaName = typeof row.via_name === "string" && row.via_name.trim() ? row.via_name.trim() : null;
    people.push({
      id: row.id,
      username: row.username,
      displayName: typeof row.display_name === "string" && row.display_name ? row.display_name : row.username,
      avatarUrl: typeof row.avatar_url === "string" && row.avatar_url ? row.avatar_url : null,
      // "Followed by <nobody>" cannot be worded, so it falls back to the plain label.
      reason: reason === "followed_by" && !viaName ? "suggested" : reason,
      viaName: reason === "followed_by" ? viaName : null,
    });
  }
  return people;
}

/** The label under a suggestion. */
export function suggestionLabel(person: Pick<SuggestedProfile, "reason" | "viaName">): string {
  if (person.reason === "follows_you") return "Follows you";
  if (person.reason === "followed_by" && person.viaName) return `Followed by ${person.viaName}`;
  if (person.reason === "new") return "New to DawnClips";
  return "Suggested for you";
}
