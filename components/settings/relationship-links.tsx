import { Ban, ChevronRight, ShieldAlert, VolumeX, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { SettingsSection } from "@/components/settings/settings-section";
import { relationshipLists, type RelationshipListKind } from "@/lib/relationships";
import { ensureCurrentProfile } from "@/lib/profile";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const rows: Array<{ kind: RelationshipListKind; icon: LucideIcon }> = [
  { kind: "blocked", icon: Ban },
  { kind: "restricted", icon: ShieldAlert },
  { kind: "muted", icon: VolumeX },
];

/** How many people are on each list. Null when it cannot be read: the row then simply shows no number. */
async function loadCounts(): Promise<Record<RelationshipListKind, number | null>> {
  const none = { blocked: null, restricted: null, muted: null };
  try {
    const sync = await ensureCurrentProfile();
    const supabase = createServerSupabaseClient();
    if (sync.status !== "ready" || !supabase) return none;
    const id = sync.profile.id;
    const [blocked, restricted, muted] = await Promise.all([
      supabase.from("blocks").select("blocked_id", { count: "exact", head: true }).eq("blocker_id", id),
      supabase.from("profile_controls").select("target_id", { count: "exact", head: true }).eq("owner_id", id).eq("kind", "restrict"),
      supabase.from("profile_controls").select("target_id", { count: "exact", head: true }).eq("owner_id", id).eq("kind", "mute"),
    ]);
    return {
      blocked: blocked.error ? null : blocked.count,
      restricted: restricted.error ? null : restricted.count,
      muted: muted.error ? null : muted.count,
    };
  } catch {
    return none;
  }
}

/** Settings entry points for the three relationship lists. Each opens its own page at /settings/<kind>. */
export async function RelationshipLinks() {
  const counts = await loadCounts();
  return (
    <SettingsSection id="people" title="Blocked, restricted & muted" description="Manage the people you have limited. They are never told.">
      <ul className="divide-y rounded-xl border">
        {rows.map(({ kind, icon: Icon }) => (
          <li key={kind}>
            <Link
              href={`/settings/${kind}`}
              className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
            >
              <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-medium">{relationshipLists[kind].title}</span>
                <span className="block truncate text-sm text-muted">{relationshipLists[kind].summary}</span>
              </span>
              {counts[kind] !== null ? <span className="rounded-full bg-hover px-2 py-0.5 text-xs font-medium tabular-nums text-muted">{counts[kind]}</span> : null}
              <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 text-muted" />
            </Link>
          </li>
        ))}
      </ul>
    </SettingsSection>
  );
}
