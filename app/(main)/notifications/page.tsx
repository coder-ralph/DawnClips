import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { Suspense } from "react";
import { NotificationList } from "@/components/notifications/notification-list";
import { PageContainer, PageHeader } from "@/components/ui/page-container";
import { RouteLoading } from "@/components/ui/route-loading";
import { callSocial } from "@/lib/social";

export const metadata: Metadata = {
  title: "Notifications",
  robots: { index: false, follow: false },
};

async function NotificationsContent() {
  await auth.protect();
  const result = await callSocial<Parameters<typeof NotificationList>[0]["initial"]>("list_notifications", { page_limit: 30 });
  if (!result.ok) return <p role="alert" className="px-4 py-8 text-sm text-danger md:px-5">{result.error}</p>;
  return <NotificationList initial={result.data ?? []} />;
}

// The header is part of the page, not of the data: it is on screen at once, and only the list waits.
export default function NotificationsPage() {
  return (
    <PageContainer>
      <Suspense
        fallback={
          <>
            <PageHeader title="Notifications" />
            <RouteLoading label="Loading notifications" />
          </>
        }
      >
        <NotificationsContent />
      </Suspense>
    </PageContainer>
  );
}
