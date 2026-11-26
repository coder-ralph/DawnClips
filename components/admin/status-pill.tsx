import { ownerOrNotFound } from "@/lib/admin/auth";
import { systemStatus, type CheckState } from "@/lib/admin/health";
import { getR2Usage } from "@/lib/admin/r2-usage";
import { getOverviewStats } from "@/lib/admin/stats";
import { cn } from "@/lib/utils";

/** "System operational" only when the checks this page makes all succeeded; otherwise it says what is wrong. */
export async function StatusPill() {
  await ownerOrNotFound();
  const [stats, storage] = await Promise.all([getOverviewStats(), getR2Usage()]);
  const database: CheckState = !stats.configured ? "unconfigured" : [stats.users, stats.clips, stats.posts, stats.comments].every((metric) => metric.ok) ? "ok" : "failed";
  const status = systemStatus({ database, storage: storage.state === "ok" ? "ok" : storage.state === "unconfigured" ? "unconfigured" : "failed" });
  return (
    <span
      title={status.issues.join(". ") || undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold",
        status.level === "operational" && "bg-success/15 text-success",
        status.level === "attention" && "bg-accent-soft text-accent-text",
        status.level === "degraded" && "bg-danger-soft text-danger",
      )}
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
      {status.label}
    </span>
  );
}
