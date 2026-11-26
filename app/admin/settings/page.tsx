import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { Bone, CardSkeleton } from "@/components/admin/skeletons";
import { StorageSettingsForm, type FormValues } from "@/components/admin/storage-settings-form";
import { ownerOrNotFound } from "@/lib/admin/auth";
import { formatBytes } from "@/lib/admin/format";
import { getR2Usage } from "@/lib/admin/r2-usage";
import { getAlertChannel, getStorageConfig } from "@/lib/admin/storage-config";
import { formatLimit, toInputSize } from "@/lib/admin/storage-settings";

export const metadata: Metadata = { title: "Settings" };

export default function AdminSettingsPage() {
  return (
    <div className="max-w-2xl space-y-4">
      <div>
        <Link href="/admin" className="-ml-2 inline-flex h-8 items-center gap-1.5 rounded-full px-2 text-xs font-medium text-muted hover:bg-hover hover:text-foreground">
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          Overview
        </Link>
        <h1 className="mt-1 text-xl font-bold">Settings</h1>
        <p className="mt-0.5 text-xs text-muted">Storage limit, alerts and the upload pause.</p>
      </div>
      <Suspense
        fallback={
          <div className="space-y-4">
            <Bone className="h-12 w-full rounded-xl" />
            <CardSkeleton label="Loading settings" rows={2} />
            <CardSkeleton label="Loading settings" rows={2} />
          </div>
        }
      >
        <SettingsContent />
      </Suspense>
    </div>
  );
}

async function SettingsContent() {
  await ownerOrNotFound();
  const [config, channel, usage] = await Promise.all([getStorageConfig(), getAlertChannel(), getR2Usage()]);
  const { settings } = config;
  const limit = settings.limitBytes === null ? { value: "", unit: "GB" as const } : toInputSize(settings.limitBytes);
  const warning = settings.warningBytes === null ? { value: "", unit: "GB" as const } : toInputSize(settings.warningBytes);
  const initial: FormValues = {
    limitValue: limit.value,
    limitUnit: limit.unit,
    action: settings.action,
    alertBrowser: settings.alertBrowser,
    warningEnabled: settings.warningEnabled,
    warningValue: warning.value,
    warningUnit: warning.unit,
  };

  const used = usage.state === "ok" ? usage.usage.totalBytes : null;
  const partial = usage.state === "ok" && !usage.usage.complete;
  const paused = used !== null && settings.action === "block_uploads" && used >= config.limitBytes;
  return (
    <>
      <div role="status" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border bg-card px-4 py-3 text-sm">
        <span className="text-muted">
          Storage now:{" "}
          <span className="font-medium text-foreground">
            {used === null ? "not available" : `${partial ? "≥ " : ""}${formatBytes(used)}`} of {formatLimit(config.limitBytes)}
          </span>
          <span className="text-muted"> ({config.limitSource === "custom" ? "your limit" : "default limit"})</span>
        </span>
        {paused ? <span className="rounded-full bg-danger-soft px-2.5 py-0.5 text-xs font-semibold text-danger">Uploads paused</span> : null}
      </div>
      <StorageSettingsForm initial={initial} defaultLimit={formatLimit(config.defaultLimitBytes)} available={config.available} channel={channel} />
    </>
  );
}
