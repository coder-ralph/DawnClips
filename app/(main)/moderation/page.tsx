import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ModerationQueue } from "@/components/moderation/queue";
import { PageContainer, PageHeader } from "@/components/ui/page-container";
import { RouteLoading } from "@/components/ui/route-loading";
import { isModerator } from "@/lib/deletion-plan";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

export const metadata: Metadata = { title: "Moderation", robots: { index: false, follow: false } };

async function ModerationContent() {
  const { userId } = await auth();
  if (!isModerator(userId)) notFound();
  const admin = createAdminSupabaseClient();
  const reports = await admin?.from("reports").select("id, target_type, target_id, reason, description, status, created_at").eq("status", "open").order("created_at", { ascending: false }).limit(50);
  return (
    <div className="px-4 pb-8 md:px-5">
      <ModerationQueue initial={reports?.data ?? []} />
    </div>
  );
}

export default function ModerationPage() {
  return (
    <PageContainer>
      <PageHeader title="Moderation" description="Open reports, newest first." />
      <Suspense fallback={<RouteLoading label="Loading reports" />}>
        <ModerationContent />
      </Suspense>
    </PageContainer>
  );
}
