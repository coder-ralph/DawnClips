import type { Metadata } from "next";
import { Suspense } from "react";
import { ClipViewerContent, ClipViewerSkeleton } from "@/components/clip/clip-viewer-content";
import { clipMetadata } from "@/lib/clip-metadata";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  return clipMetadata((await params).id);
}

async function Viewer({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // A video opened here is sent on to /clip/[id].
  return <ClipViewerContent id={id} mode="page" opened="photo" />;
}

/** A photo post: the same viewer as a clip (carousel, likes, comments), under its own address. */
export default function PostPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<ClipViewerSkeleton />}>
      <Viewer params={params} />
    </Suspense>
  );
}
