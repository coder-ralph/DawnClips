import { ChevronRight, Images, UserPlus, Video, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { RelativeTime } from "@/components/ui/relative-time";
import { ownerOrNotFound } from "@/lib/admin/auth";
import { getRecentActivity } from "@/lib/admin/activity";
import type { ActivityKind } from "@/lib/admin/activity-merge";

const icons: Record<ActivityKind, LucideIcon> = { user: UserPlus, clip: Video, post: Images };

export async function RecentActivity() {
  await ownerOrNotFound();
  const result = await getRecentActivity();
  return (
    <section aria-labelledby="activity-title" className="min-w-0 rounded-xl border bg-card p-4">
      <h2 id="activity-title" className="text-[15px] font-semibold">Recent activity</h2>
      {!result.ok ? (
        <p role="alert" className="mt-3 text-sm text-danger">Could not load recent activity.</p>
      ) : result.items.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Nothing yet.</p>
      ) : (
        <ul className="mt-2">
          {result.items.map((item) => {
            const Icon = icons[item.kind];
            const body = (
              <>
                <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-accent-text" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{item.title}</span>
                  <span className="block truncate text-xs text-muted">
                    {item.username ? `@${item.username} · ` : ""}
                    <RelativeTime value={item.at} />
                    {item.href ? "" : " · Private"}
                  </span>
                </span>
              </>
            );
            return (
              <li key={item.key}>
                {item.href ? (
                  <Link href={item.href} className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-hover">
                    {body}
                    <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted" />
                  </Link>
                ) : (
                  <div className="-mx-2 flex items-center gap-3 px-2 py-2">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
