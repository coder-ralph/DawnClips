import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { PublicProfileSection } from "@/components/settings/public-profile-section";
import { RelationshipLinks } from "@/components/settings/relationship-links";
import { AccountSecurity } from "@/components/settings/account-security";
import { SaveStatusNote } from "@/components/settings/save-status";
import { SettingsPills, SettingsSideNav } from "@/components/settings/settings-nav";
import { SettingsSection } from "@/components/settings/settings-section";
import { Suspense } from "react";
import { DeleteAccount } from "@/components/settings/delete-account";
import { InfoSupport } from "@/components/settings/info-support";
import { PreferencesForm } from "@/components/settings/preferences-form";
import { Users } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-container";
import { RouteLoading } from "@/components/ui/route-loading";
import { siteConfig } from "@/config/site";
import { normalizeLanguage, translate } from "@/lib/i18n";
import { normalizeMentionPolicy } from "@/lib/mention-policy";
import { ensureCurrentProfile } from "@/lib/profile";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Settings",
  robots: { index: false, follow: false },
};

function SettingsHeader() {
  return <PageHeader title="Settings" actions={<SaveStatusNote />} />;
}

/** The Settings layout (section list on wide screens, one 600px column). The loading state uses the same frame, so nothing shifts when the page arrives. */
function SettingsFrame({ side, header, children }: { side?: React.ReactNode; header: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full justify-center gap-8 xl:px-6">
      <aside className="sticky top-0 hidden h-dvh w-[200px] shrink-0 py-5 lg:block">{side}</aside>
      <div className="min-h-dvh w-full max-w-[600px] min-w-0 md:border-x">
        {header}
        {children}
      </div>
    </div>
  );
}

async function SettingsContent() {
  await auth.protect();
  const sync = await ensureCurrentProfile();
  // The session outlived the account (it was just deleted): there is no settings page for it. The confirmation page
  // shows itself only when a deletion just succeeded in this browser, and otherwise sends the person home.
  if (sync.status === "signed_out") redirect("/account-deleted");

  const language = sync.status === "ready" ? normalizeLanguage(sync.profile.language) : "en";
  // The section names follow the person's language where the page already had translations for them.
  const labels = {
    appearance: translate(language, "appearance"),
    privacy: translate(language, "privacy"),
    playback: translate(language, "playback"),
    notifications: translate(language, "notifications"),
  };

  return (
    <SettingsFrame side={<SettingsSideNav labels={labels} />} header={<SettingsHeader />}>
      <>
        <SettingsPills labels={labels} />
        {sync.status === "ready" ? (
          <>
            <PublicProfileSection profile={sync.profile} />
            <SettingsSection id="security" title="Sign-in & security" description="Manage how you sign in to DawnClips and where you are signed in.">
              <AccountSecurity />
            </SettingsSection>
            <RelationshipLinks />
            <SettingsForms profileId={sync.profile.id} language={language} />
          </>
        ) : (
          <>
            <SettingsSection id="security" title="Sign-in & security" description="Manage how you sign in to DawnClips and where you are signed in.">
              <AccountSecurity />
            </SettingsSection>
            <InfoSupport />
            <EmptyState
              icon={Users}
              title={sync.status === "unconfigured" ? "Supabase is not configured" : "Profile unavailable"}
              body={
                sync.status === "error"
                  ? sync.message
                  : sync.status === "pending_deletion"
                    ? "This account is pending deletion."
                    : "Add Supabase credentials and apply schema.sql before editing a profile."
              }
            />
          </>
        )}
        <p className="px-4 py-6 text-xs leading-5 text-muted md:px-5">{siteConfig.disclaimer}</p>
      </>
    </SettingsFrame>
  );
}

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <SettingsFrame header={<PageHeader title="Settings" />}>
          <RouteLoading label="Loading settings" />
        </SettingsFrame>
      }
    >
      <SettingsContent />
    </Suspense>
  );
}

async function SettingsForms({ profileId, language }: { profileId: string; language: ReturnType<typeof normalizeLanguage> }) {
  const supabase = createServerSupabaseClient();
  const settings = await supabase?.from("profile_settings").select("*").eq("profile_id", profileId).maybeSingle();
  const row = settings?.data;

  return (
    <>
      {row ? (
        <PreferencesForm
          settings={{
            theme: row.theme,
            language,
            showHighlights: row.show_highlights,
            showPosts: row.show_posts ?? true,
            showFollowing: row.show_following,
            showFollowers: row.show_followers,
            showComments: row.show_comments,
            showLikes: row.show_likes,
            autoplay: row.autoplay,
            defaultMuted: row.default_muted,
            inAppNotifications: row.in_app_notifications,
            notifyLikes: row.notify_likes,
            notifyComments: row.notify_comments,
            notifyReplies: row.notify_replies,
            notifyFollows: row.notify_follows,
            mentionPolicy: normalizeMentionPolicy(row.mention_policy),
          }}
        />
      ) : (
        <EmptyState title="Settings unavailable" body="Apply schema.sql so preference rows exist." />
      )}
      {/* Above Delete account, which stays the last section (and what the section pills mark at the end of the page). */}
      <InfoSupport />
      <DeleteAccount />
    </>
  );
}
