import { Images, MessageCircle, Users, Video, type LucideIcon } from "lucide-react";
import { ownerOrNotFound } from "@/lib/admin/auth";
import { formatCount } from "@/lib/admin/format";
import { getOverviewStats, type Metric } from "@/lib/admin/stats";

function StatCard({ label, icon: Icon, metric }: { label: string; icon: LucideIcon; metric: Metric }) {
  return (
    <div className="min-w-0 rounded-xl border bg-card p-4">
      <dt className="flex items-center justify-between gap-2 text-xs text-muted">
        <span className="truncate">{label}</span>
        <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-accent-text" />
      </dt>
      <dd className="mt-3 text-2xl font-bold tabular-nums">
        {metric.ok ? (
          formatCount(metric.value)
        ) : (
          <span role="alert" className="text-sm font-medium text-danger">
            Could not load
          </span>
        )}
      </dd>
    </div>
  );
}

export async function StatCards() {
  await ownerOrNotFound();
  const stats = await getOverviewStats();
  if (!stats.configured) {
    return (
      <p role="alert" className="rounded-xl border bg-card p-4 text-sm text-danger">
        Supabase service access is not configured (SUPABASE_SERVICE_ROLE_KEY), so the totals cannot be read.
      </p>
    );
  }
  return (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatCard label="Total users" icon={Users} metric={stats.users} />
      <StatCard label="Total clips" icon={Video} metric={stats.clips} />
      <StatCard label="Photo posts" icon={Images} metric={stats.posts} />
      <StatCard label="Comments" icon={MessageCircle} metric={stats.comments} />
    </dl>
  );
}
