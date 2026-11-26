import { cn } from "@/lib/utils";

/** A grey placeholder block. Decorative: the section around it says it is loading. */
export function Bone({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn("block animate-pulse rounded-md bg-hover", className)} />;
}

export function StatCardsSkeleton() {
  return (
    <div role="status" aria-label="Loading totals" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="rounded-xl border bg-card p-4">
          <Bone className="h-3 w-16" />
          <Bone className="mt-4 h-8 w-20" />
        </div>
      ))}
    </div>
  );
}

export function CardSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-label={label} className="rounded-xl border bg-card p-4">
      <Bone className="h-4 w-28" />
      <Bone className="mt-5 h-8 w-32" />
      {Array.from({ length: rows }, (_, index) => (
        <Bone key={index} className="mt-4 h-4 w-full" />
      ))}
    </div>
  );
}

/** Shown while the server decides whether this visitor is the owner. Nothing in it is admin data. */
export function AdminFrameSkeleton() {
  return (
    <div role="status" aria-label="Loading">
      <div className="flex items-center gap-3 border-b pb-3">
        <Bone className="h-8 w-32" />
        <Bone className="ml-auto h-7 w-24" />
      </div>
      <Bone className="mt-5 h-7 w-32" />
      <div className="mt-5">
        <StatCardsSkeleton />
      </div>
    </div>
  );
}
