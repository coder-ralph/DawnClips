import { auth } from "@clerk/nextjs/server";
import { Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { SuggestedPlayerRow } from "@/components/feed/suggested-users";
import { BackButton } from "@/components/ui/back-button";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageContainer, PageHeader } from "@/components/ui/page-container";
import { RouteLoading } from "@/components/ui/route-loading";
import { loadSuggestedProfiles } from "@/lib/people";
import { discoverCount } from "@/lib/suggestions";

export const metadata: Metadata = {
  title: "Discover players",
  robots: { index: false, follow: false },
};

/**
 * Up to 30 people to follow, new accounts included (they do not need a clip or photo post yet). The same list as the
 * "Players to follow" section of the rails, just longer: the signed-in person, everyone they follow, deleted accounts and
 * blocked, muted or restricted people are left out in the database, and only public profile fields come back.
 */
async function Players() {
  const { isAuthenticated } = await auth();
  if (!isAuthenticated) {
    return (
      <EmptyState
        icon={Users}
        title="Log in to discover players"
        body="Players you may want to follow show up here once you are signed in."
        action={<Link href="/sign-in" className={buttonClasses({ size: "sm" })}>Log in</Link>}
      />
    );
  }

  const result = await loadSuggestedProfiles(discoverCount);
  if (!result.ok) {
    return (
      <div role="alert" className="flex flex-col items-center gap-3 px-6 py-12 text-center">
        <p className="text-sm text-danger">Could not load players. Try again in a moment.</p>
        <Link href="/explore/players" className="text-sm font-semibold text-accent-text hover:underline">Try again</Link>
      </div>
    );
  }
  if (result.people.length === 0) {
    return (
      <EmptyState
        icon={Users}
        title="No one new to suggest right now"
        body="You already follow everyone we would suggest. Check back as more players join."
        action={<Link href="/explore" className={buttonClasses({ variant: "secondary" })}>Explore clips</Link>}
      />
    );
  }
  return (
    <ul>
      {result.people.map((person) => (
        <SuggestedPlayerRow key={person.id} person={person} variant="page" />
      ))}
    </ul>
  );
}

export default function DiscoverPlayersPage() {
  return (
    <PageContainer>
      <PageHeader title="Discover players" leading={<BackButton fallbackHref="/explore" />} />
      <Suspense fallback={<RouteLoading label="Loading players" />}>
        <Players />
      </Suspense>
    </PageContainer>
  );
}
