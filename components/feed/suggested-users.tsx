import Link from "next/link";
import { FollowButton } from "@/components/social/follow-button";
import { ProfileHoverLink } from "@/components/social/profile-hover-card";
import { Avatar } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { suggestionLabel, type SuggestedProfile } from "@/lib/suggestions";

/**
 * One person to follow: avatar, name, @handle and a small label link to the profile and open the profile hover card on
 * mouse hover; the Follow button sits outside the link (never a button inside a link) and shares its state with every
 * other follow button and menu. "rail" is the compact row of the right-hand rail, "page" the roomier row of
 * /explore/players.
 */
export function SuggestedPlayerRow({ person, variant = "rail" }: { person: SuggestedProfile; variant?: "rail" | "page" }) {
  const page = variant === "page";
  return (
    <li
      className={cn(
        "flex items-center gap-2 transition-colors hover:bg-hover",
        page ? "px-4 py-3 md:px-5" : "rounded-xl px-2 py-1.5",
      )}
    >
      <ProfileHoverLink
        username={person.username}
        href={`/profile/${person.username}`}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <Avatar src={person.avatarUrl} name={person.displayName} size={page ? 44 : 40} />
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate font-semibold", page ? "leading-6" : "text-sm leading-5")}>{person.displayName}</span>
          <span className={cn("block truncate text-muted", page ? "text-sm leading-5" : "text-xs leading-4")}>@{person.username}</span>
          <span className={cn("block truncate text-muted", page ? "text-xs leading-4" : "text-[11px] leading-4")}>{suggestionLabel(person)}</span>
        </span>
      </ProfileHoverLink>
      <div className="shrink-0">
        <FollowButton profileId={person.id} following={false} size="sm" name={person.displayName} />
      </div>
    </li>
  );
}

/**
 * "Players to follow" for the right-hand rail: a few people to follow, new accounts included, with "See all" going to
 * /explore/players. Following someone flips the button to "Following" at once and it stays that way until the next
 * visit, when the person is no longer suggested. Nothing is drawn when there is nobody to suggest (signed out, or
 * following everyone).
 */
export function SuggestedUsers({ people }: { people: SuggestedProfile[] }) {
  if (people.length === 0) return null;
  return (
    <section aria-labelledby="rail-suggested">
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <h2 id="rail-suggested" className="text-base font-bold">Players to follow</h2>
        <Link
          href="/explore/players"
          aria-label="See all players to follow"
          className="rounded-md px-1.5 py-0.5 text-xs font-semibold text-accent-text transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          See all
        </Link>
      </div>
      <ul>
        {people.map((person) => (
          <SuggestedPlayerRow key={person.id} person={person} />
        ))}
      </ul>
    </section>
  );
}

/** Placeholder rows for /explore/players while the list loads. */
export function SuggestedPlayersSkeleton() {
  return (
    <div className="space-y-1 px-4 pt-3 md:px-5" role="status" aria-label="Loading players">
      {[0, 1, 2, 3, 4, 5].map((key) => (
        <div key={key} className="flex items-center gap-3 py-2">
          <Skeleton className="h-11 w-11 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-28" />
          </div>
          <Skeleton className="h-8 w-20 rounded-full" />
        </div>
      ))}
    </div>
  );
}
