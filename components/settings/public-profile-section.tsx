import Link from "next/link";
import { EditProfileLauncher } from "@/components/profile/edit-profile-launcher";
import { SettingsSection } from "@/components/settings/settings-section";
import { Avatar } from "@/components/ui/avatar";
import { buttonClasses } from "@/components/ui/button";
import { CopyChip } from "@/components/ui/copy-chip";
import type { OwnProfile } from "@/types/database";

/** Read-only summary of what other players see. Editing happens in the Edit profile modal. */
export function PublicProfileSection({ profile }: { profile: OwnProfile }) {
  return (
    <SettingsSection id="profile" title="Public profile" description="This is how other players see you.">
      <div className="rounded-xl border p-4">
        <div className="flex items-start gap-4">
          <Avatar src={profile.avatarUrl} name={profile.displayName} size={64} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-lg font-bold leading-6">{profile.displayName}</p>
            <p className="truncate text-sm text-muted">@{profile.username}</p>
            {profile.bio ? <p className="mt-2 whitespace-pre-wrap break-words text-[15px] leading-6">{profile.bio}</p> : <p className="mt-2 text-sm text-muted">No bio yet.</p>}
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted">
              {profile.roleId ? <CopyChip label="Role ID" value={profile.roleId} title="Click to copy MLBB Role ID" /> : <span>Role ID: not set</span>}
              <span>Zone ID: {profile.zoneId ? "set (private)" : "not set"}</span>
            </div>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <EditProfileLauncher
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
          <Link href={`/profile/${profile.username}`} className={buttonClasses({ variant: "secondary", fullWidth: true })}>View your profile</Link>
        </div>
      </div>
    </SettingsSection>
  );
}
