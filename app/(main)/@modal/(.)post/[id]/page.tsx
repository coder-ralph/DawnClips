import { Suspense } from "react";
import { ClipViewerContent, ClipViewerSkeleton } from "@/components/clip/clip-viewer-content";

async function Viewer({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClipViewerContent id={id} mode="modal" opened="photo" />;
}

/** Opens a photo post in the media viewer over the current page. A direct visit to /post/[id] renders the full page. */
export default function InterceptedPost({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<ClipViewerSkeleton />}>
      <Viewer params={params} />
    </Suspense>
  );
}
