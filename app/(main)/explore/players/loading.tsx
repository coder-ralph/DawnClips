import { SuggestedPlayersSkeleton } from "@/components/feed/suggested-users";
import { PageContainer, PageHeader } from "@/components/ui/page-container";

export default function DiscoverPlayersLoading() {
  return (
    <PageContainer>
      <PageHeader title="Discover players" />
      <SuggestedPlayersSkeleton />
    </PageContainer>
  );
}
