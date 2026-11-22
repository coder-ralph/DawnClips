import type { Metadata } from "next";
import { Suspense } from "react";
import { ClipViewerContent, ClipViewerSkeleton } from "@/components/clip/clip-viewer-content";
import { clipMetadata } from "@/lib/clip-metadata";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  return clipMetadata((await params).id);
}

async function Viewer({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // A photo post opened here (an old link) is sent on to /post/[id].
  return <ClipViewerContent id={id} mode="page" opened="video" />;
}

export default function ClipPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<ClipViewerSkeleton />}>
      <Viewer params={params} />
    </Suspense>
  );
}
