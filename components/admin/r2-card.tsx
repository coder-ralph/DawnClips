import Link from "next/link";
import { RefreshStorageButton } from "@/components/admin/refresh-storage-button";
import { RelativeTime } from "@/components/ui/relative-time";
import { ownerOrNotFound } from "@/lib/admin/auth";
import { formatBytes, formatCount, usedShare } from "@/lib/admin/format";
import { getR2Usage } from "@/lib/admin/r2-usage";
import { getStorageConfig } from "@/lib/admin/storage-config";
import { formatLimit, storageLevel } from "@/lib/admin/storage-settings";
import type { PrefixName } from "@/lib/admin/usage";
import { cn } from "@/lib/utils";

const prefixLabels: Record<PrefixName, string> = {
  clips: "Clips (videos and thumbnails)",
  posts: "Photo posts",
  "comment-images": "Comment images",
  other: "Other",
};

function Chip({ tone, children }: { tone: "success" | "accent" | "danger"; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold",
        tone === "success" && "bg-success/15 text-success",
        tone === "accent" && "bg-accent-soft text-accent-text",
        tone === "danger" && "bg-danger-soft text-danger",
      )}
    >
      {children}
    </span>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right font-medium tabular-nums">{children}</dd>
    </div>
  );
}

export async function R2Card() {
  await ownerOrNotFound();
  const [result, config] = await Promise.all([getR2Usage(), getStorageConfig()]);
  const shell = "min-w-0 rounded-xl border bg-card p-4";

  if (result.state !== "ok") {
    return (
      <section aria-labelledby="r2-title" className={shell}>
        <h2 id="r2-title" className="text-[15px] font-semibold">R2 Storage</h2>
        <p role="alert" className="mt-4 text-sm text-danger">
          {result.state === "unconfigured" ? "R2 is not configured (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME)." : result.message}
        </p>
        {result.state === "error" ? (
          <div className="mt-3">
            <RefreshStorageButton label="Try again" />
          </div>
        ) : null}
      </section>
    );
  }

  const { usage } = result;
  // The limit in force: the owner's own (Settings), or else the free allowance from R2_FREE_ALLOWANCE_GB.
  const allowance = config.limitBytes;
  const custom = config.limitSource === "custom";
  const share = usedShare(usage.totalBytes, allowance);
  const level = storageLevel(usage.totalBytes, config.settings, config.defaultLimitBytes);
  const pausing = config.settings.action === "block_uploads" && share.level === "over";
  const partial = !usage.complete;
  // A lower bound cannot say "within": only "over" is certain. Partial figures are always called partial, never exact.
  const chip =
    share.level === "over" ? <Chip tone="danger">{custom ? "Over limit" : "Over free allowance"}</Chip>
    : partial ? <Chip tone="accent">Partial result</Chip>
    : share.level === "approaching" || level === "warning" ? <Chip tone="accent">{custom ? "Approaching limit" : "Approaching allowance"}</Chip>
    : <Chip tone="success">{custom ? "Within limit" : "Within free allowance"}</Chip>;

  return (
    <section aria-labelledby="r2-title" className={shell}>
      <div className="flex items-center justify-between gap-3">
        <h2 id="r2-title" className="text-[15px] font-semibold">R2 Storage</h2>
        {chip}
      </div>

      <p className="mt-4 text-2xl font-bold tabular-nums">
        {partial ? <span className="mr-1 text-base font-semibold text-muted">≥</span> : null}
        {formatBytes(usage.totalBytes)}
      </p>

      <div
        role="progressbar"
        aria-label={custom ? "Share of the storage limit in use" : "Share of the free storage allowance in use"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share.percent)}
        aria-valuetext={`${partial ? "at least " : ""}${share.label} of ${formatLimit(allowance)}`}
        className="mt-3 h-2 overflow-hidden rounded-full bg-active"
      >
        <div className={cn("h-full rounded-full", share.level === "over" ? "bg-danger" : "bg-accent")} style={{ width: `${share.barPercent}%` }} />
      </div>
      <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted">
        <span>{partial ? "≥ " : ""}{share.label} of {formatLimit(allowance)}{custom ? " limit" : ""}</span>
        <span>{partial ? "≤ " : ""}{formatBytes(share.remainingBytes)} remaining</span>
      </div>

      {pausing ? (
        <p role="note" className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">
          New uploads are paused. Raise the limit or free up space in <Link href="/admin/settings" className="font-semibold underline">Settings</Link> to resume them.
        </p>
      ) : null}

      {partial ? (
        <p role="note" className="mt-3 rounded-lg bg-accent-soft px-3 py-2 text-xs text-accent-text">
          The bucket listing stopped after {formatCount(usage.pages)} pages, before the end. The size and object count are lower
          bounds, not totals, and the amount remaining is an upper bound.
        </p>
      ) : null}

      <dl className="mt-4 border-t pt-3">
        <Row label="Objects stored">{partial ? "≥ " : ""}{formatCount(usage.objectCount)}</Row>
        <Row label="GB-month usage">
          <span title="Cloudflare bills the average of each day's peak storage over the billing period. The S3 API cannot report it, so it is not estimated here." className="text-muted">
            Unavailable
          </span>
        </Row>
      </dl>

      <details className="group mt-2 text-sm">
        <summary className="cursor-pointer select-none py-1.5 text-xs font-medium text-muted hover:text-foreground">By type</summary>
        <dl className="pb-1">
          {(Object.keys(prefixLabels) as PrefixName[]).map((name) => (
            <Row key={name} label={prefixLabels[name]}>
              <span className="text-muted">{formatCount(usage.byPrefix[name].objects)} · </span>
              {formatBytes(usage.byPrefix[name].bytes)}
            </Row>
          ))}
        </dl>
      </details>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t pt-3 text-xs text-muted">
        <span>
          Listed <RelativeTime value={usage.computedAt} />
        </span>
        <RefreshStorageButton />
      </div>
      <p className="mt-2 text-[11px] leading-4 text-muted">
        {custom
          ? `Current size compared with your ${formatLimit(allowance)} limit (the free allowance is ${formatLimit(config.defaultLimitBytes)}). Not the billed amount. `
          : "Current size compared with the free GB-month allowance: an estimate, not the billed amount. "}
        <Link href="/admin/settings" className="font-medium text-accent-text hover:underline">Limit and alerts</Link>
      </p>
    </section>
  );
}
