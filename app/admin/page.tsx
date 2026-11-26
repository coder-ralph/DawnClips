import type { Metadata } from "next";
import { Suspense } from "react";
import { R2Card } from "@/components/admin/r2-card";
import { RecentActivity } from "@/components/admin/recent-activity";
import { Bone, CardSkeleton, StatCardsSkeleton } from "@/components/admin/skeletons";
import { StatCards } from "@/components/admin/stat-cards";
import { StatusPill } from "@/components/admin/status-pill";

export const metadata: Metadata = { title: "Overview" };

/**
 * Every section below fetches its own data (each checks the owner itself) and streams in on its own, so a slow bucket
 * listing never holds back the totals, and one failing section shows its own error.
 */
export default function AdminOverviewPage() {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div>
          <h1 className="text-xl font-bold">Overview</h1>
          <p className="mt-0.5 text-xs text-muted">Your platform at a glance.</p>
        </div>
        <Suspense fallback={<Bone className="h-6 w-56 rounded-full" />}>
          <StatusPill />
        </Suspense>
      </div>

      <Suspense fallback={<StatCardsSkeleton />}>
        <StatCards />
      </Suspense>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Suspense fallback={<CardSkeleton label="Loading R2 storage" rows={3} />}>
          <R2Card />
        </Suspense>
        <Suspense fallback={<CardSkeleton label="Loading recent activity" rows={4} />}>
          <RecentActivity />
        </Suspense>
      </div>
    </div>
  );
}
