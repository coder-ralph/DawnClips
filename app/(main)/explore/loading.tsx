import { PageContainer, PageHeader } from "@/components/ui/page-container";
import { Skeleton } from "@/components/ui/skeleton";

// Explore keeps its shimmer (clips and photo posts take a moment), under the real header so the title does not flash.
export default function ExploreLoading() {
  return (
    <PageContainer>
      <PageHeader title="Explore" />
      <div className="space-y-4 px-4 pt-4 md:px-5" role="status" aria-label="Loading explore">
        <Skeleton className="h-10 w-full rounded-full" />
        <div className="grid grid-cols-2 gap-3 pt-3">
          {[0, 1, 2, 3].map((key) => (
            <Skeleton key={key} className="aspect-video rounded-xl" />
          ))}
        </div>
      </div>
    </PageContainer>
  );
}
