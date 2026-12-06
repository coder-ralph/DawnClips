import { auth } from "@clerk/nextjs/server";
import { Film, Images, Lock, MessageCircle, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ClipList } from "@/components/feed/clip-list";
import { PeopleList } from "@/components/profile/people-list";
import { ProfileComments } from "@/components/profile/profile-comments";
import { ProfileTabs, profileTab, type ProfileTab } from "@/components/profile/profile-tabs";
import { ProfileView } from "@/components/profile/profile-view";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageContainer } from "@/components/ui/page-container";
import { RouteLoading } from "@/components/ui/route-loading";
import { OpenUploadButton } from "@/components/upload/open-upload-button";
import { siteConfig } from "@/config/site";
import { listProfileFeed } from "@/lib/clips";
import { normalizeLanguage, translate } from "@/lib/i18n";
import { fetchProfilePeople } from "@/lib/people";
import { signPostCover } from "@/lib/post-media";
import { getPublicProfile } from "@/lib/profile";
import { parseProfileComments, type ProfileComment } from "@/lib/profile-comments";
import { parseRelationship } from "@/lib/relationships";
import { callSocial } from "@/lib/social";

type ActivityRow = {
  id?: string;
  clip_id?: string;
  kind?: string;
  title?: string;
  content?: string;
  username?: string;
  display_name?: string;
  avatar_url?: string | null;
  created_at?: string;
};

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const result = await getPublicProfile(id);
  if (result.status !== "ready" || !result.profile) {
    return { title: "Profile", robots: { index: false, follow: false } };
  }
  const { displayName, username, bio } = result.profile;
  const title = `${displayName} (@${username})`;
  const description = bio || `${displayName} on ${siteConfig.name}: MLBB gameplay highlights.`;
  const url = `${siteConfig.url}/profile/${username}`;
  // The share image comes from opengraph-image.tsx / twitter-image.tsx in this folder: the profile picture
  // on a branded card, or the plain DawnClips card when the profile has no picture.
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "profile", username, title: `${title} · ${siteConfig.name}`, description, url, siteName: siteConfig.name },
    twitter: { card: "summary_large_image", title: `${title} · ${siteConfig.name}`, description },
  };
}

async function ProfileContent({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { id } = await params;
  const tab = profileTab((await searchParams).tab);
  const result = await getPublicProfile(id);

  if (result.status === "unconfigured") {
    return (
      <EmptyState
        icon={Users}
        title="Profiles need Supabase"
        body="Add the Supabase URL and anon key, then apply schema.sql. This page will not invent a profile."
      />
    );
  }
  if (result.status === "error") return <EmptyState icon={Users} title="Profile unavailable" body={result.message} />;
  if (!result.profile) notFound();
  const profile = result.profile;

  const hidden = [
    !profile.showHighlights && !profile.isOwn ? "highlights" : null,
    !profile.showPosts && !profile.isOwn ? "posts" : null,
    !profile.showLikes && !profile.isOwn ? "liked" : null,
    !profile.showComments && !profile.isOwn ? "comments" : null,
    !profile.showFollowing && !profile.isOwn ? "following" : null,
    !profile.showFollowers && !profile.isOwn ? "followers" : null,
  ].filter(Boolean) as ProfileTab[];
  const isHidden = hidden.includes(tab);
  const isClipTab = tab === "highlights" || tab === "posts" || tab === "liked";

  const peopleTab = tab === "followers" || tab === "following";
  const [relationship, activity, people, clips, session] = await Promise.all([
    callSocial<Record<string, unknown>>("profile_relationship", { target: profile.id }),
    isClipTab || isHidden || peopleTab ? Promise.resolve(null) : callSocial<ActivityRow[]>("profile_activity", { target: profile.id, tab, page_limit: 24 }),
    peopleTab && !isHidden ? fetchProfilePeople(profile.id, tab, null) : Promise.resolve(null),
    isClipTab && !isHidden ? listProfileFeed(profile.id, tab, 24) : Promise.resolve(null),
    auth(),
  ]);
  const language = normalizeLanguage((await cookies()).get("dawnclips-language")?.value);
  const rows = activity?.ok ? activity.data ?? [] : [];
  // The Comments tab shows each comment's post or clip thumbnail. A photo post's cover is private, so it is signed here
  // (the database already left out everything this viewer may not see).
  const comments: ProfileComment[] =
    tab === "comments" && !isHidden
      ? await Promise.all(
          parseProfileComments(rows).map(async ({ clipUserId, videoThumbnailUrl, cover, ...comment }) => ({
            ...comment,
            thumbnailUrl: cover ? ((await signPostCover(clipUserId, comment.clipId, cover))?.url ?? null) : videoThumbnailUrl,
          })),
        )
      : [];

  return (
    <>
      <ProfileView profile={profile} relationship={parseRelationship(relationship.ok ? relationship.data : null)} />
      <ProfileTabs username={profile.username} active={tab} language={language} hidden={hidden} />

      <div role="region" aria-label={translate(language, tab)}>
        {peopleTab ? (
          <p className="border-b px-4 py-2.5 text-sm font-semibold md:px-5">
            {tab === "followers" ? "Followers" : "Following"}
            <Link href={`/profile/${profile.username}`} scroll={false} className="ml-3 font-normal text-accent-text hover:underline">Back to highlights</Link>
          </p>
        ) : null}

        {isHidden ? <EmptyState icon={Lock} title={translate(language, "privateTab")} /> : null}

        {!isHidden && ((clips && !clips.ok) || (activity && !activity.ok) || (people && !people.ok)) ? (
          <EmptyState icon={Users} title="Could not load this tab" body="Try again in a moment." />
        ) : null}

        {!isHidden && clips?.ok ? (
          <ClipList
            key={tab}
            clips={clips.clips}
            empty={
              <EmptyState
                icon={tab === "posts" ? Images : Film}
                title={tab === "highlights" ? "No highlights yet" : tab === "posts" ? "No photo posts yet" : "No liked clips yet"}
                body={translate(language, "noResults")}
                action={
                  (tab === "highlights" || tab === "posts") && profile.isOwn ? (
                    <OpenUploadButton className={buttonClasses()}>{tab === "posts" ? "Post your first photos" : "Upload your first clip"}</OpenUploadButton>
                  ) : undefined
                }
              />
            }
          />
        ) : null}

        {!isHidden && activity?.ok && rows.length === 0 ? (
          <EmptyState icon={tab === "comments" ? MessageCircle : Users} title={translate(language, tab)} body={translate(language, "noResults")} />
        ) : null}

        {!isHidden && tab === "comments" && comments.length > 0 ? (
          <ProfileComments
            key={profile.id}
            items={comments}
            person={{ displayName: profile.displayName, username: profile.username, avatarUrl: profile.avatarUrl ?? null }}
          />
        ) : null}

        {!isHidden && people?.ok && people.page.people.length === 0 ? (
          <EmptyState
            icon={Users}
            title={tab === "followers" ? "No followers yet" : "Not following anyone yet"}
            body={
              profile.isOwn
                ? tab === "followers"
                  ? "When people follow you, they will show up here."
                  : "Follow creators to see their clips in your Following feed."
                : tab === "followers"
                  ? `Nobody follows @${profile.username} yet.`
                  : `@${profile.username} isn't following anyone yet.`
            }
          />
        ) : null}

        {!isHidden && people?.ok && people.page.people.length > 0 && (tab === "followers" || tab === "following") ? (
          // The key starts a fresh list (and page cursor) when switching between followers and following.
          <PeopleList
            key={`${profile.id}:${tab}`}
            profileId={profile.id}
            kind={tab}
            initial={people.page}
            canFollow={session.isAuthenticated}
            isOwnList={profile.isOwn}
          />
        ) : null}
      </div>
    </>
  );
}

export default function ProfilePage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  return (
    <PageContainer>
      <Suspense fallback={<RouteLoading label="Loading profile" />}>
        <ProfileContent params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </PageContainer>
  );
}
