import Link from "next/link";
import { EditProfileLauncher } from "@/components/profile/edit-profile-launcher";
import { SettingsSection } from "@/components/settings/settings-section";
import { AvatarViewer } from "@/components/ui/avatar-viewer";
import { chipLink, chipStatic } from "@/components/ui/chip-style";
import { CopyChip } from "@/components/ui/copy-chip";
import type { OwnProfile } from "@/types/database";

const editButton =
  "inline-flex h-10 select-none items-center justify-center whitespace-nowrap rounded-lg bg-foreground px-4 text-sm font-semibold text-background transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-text";

/** Read-only summary of what other players see. Editing happens in the Edit profile modal. */
export function PublicProfileSection({ profile }: { profile: OwnProfile }) {
  return (
    <SettingsSection id="profile" title="Public profile" description="How your profile and MLBB game ID appear across DawnClips.">
      <div className="rounded-xl border p-4 sm:p-5">
        <div className="flex items-start gap-4">
          <AvatarViewer src={profile.avatarUrl} name={profile.displayName} size={64} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <p className="truncate text-base font-semibold">{profile.displayName}</p>
              <span className="truncate text-sm text-muted">@{profile.username}</span>
            </div>
            {profile.bio ? <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-6">{profile.bio}</p> : <p className="mt-1.5 text-sm text-muted">No bio yet.</p>}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {profile.roleId ? (
                <CopyChip label="Game ID" value={profile.roleId} title="Click to copy MLBB Game ID" />
              ) : (
                <span className={chipStatic}>Game ID: <span className="font-mono text-accent-text">Not set</span></span>
              )}
              {/* The Zone ID is private: only whether it is set is shown, never the number. */}
              <span className={chipStatic}>
                Zone ID: <span className={`font-mono ${profile.zoneId ? "text-foreground" : "text-accent-text"}`}>{profile.zoneId ? "Set (private)" : "Not set"}</span>
              </span>
            </div>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t pt-4">
          <EditProfileLauncher
            triggerClassName={editButton}
            initial={{
              displayName: profile.displayName,
              username: profile.username,
              bio: profile.bio,
              roleId: profile.roleId,
              zoneId: profile.zoneId,
              country: profile.country,
              highestRank: profile.highestRank,
              rankStars: profile.rankStars,
              favoriteRoles: profile.favoriteRoles,
              avatarUrl: profile.avatarUrl,
            }}
          />
          <Link href={`/profile/${profile.username}`} className={chipLink}>View profile</Link>
        </div>
      </div>
    </SettingsSection>
  );
}
