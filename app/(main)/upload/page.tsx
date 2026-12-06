import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { Clapperboard } from "lucide-react";
import { Suspense } from "react";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageContainer, PageHeader } from "@/components/ui/page-container";
import { RouteLoading } from "@/components/ui/route-loading";
import { OpenUploadButton } from "@/components/upload/open-upload-button";
import { UploadLauncher } from "@/components/upload/upload-launcher";

export const metadata: Metadata = {
  title: "New clip",
  robots: { index: false, follow: false },
};

async function UploadContent() {
  await auth.protect();
  return (
    <>
      <UploadLauncher />
      <EmptyState
        icon={Clapperboard}
        title="Share an MLBB highlight"
        body="MP4 only, up to 100 MB. Add a caption and tag the heroes you played."
        action={<OpenUploadButton className={buttonClasses()}>Start a new clip</OpenUploadButton>}
      />
    </>
  );
}

/** Direct link to the uploader: opens the New clip modal over a simple page. */
export default function UploadPage() {
  return (
    <PageContainer>
      <PageHeader title="New clip" />
      <Suspense fallback={<RouteLoading />}>
        <UploadContent />
      </Suspense>
    </PageContainer>
  );
}
