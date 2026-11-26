import "server-only";
import { storageMonitor } from "@/lib/admin/storage-monitor";

/**
 * The upload pause. Called by the three routes that start an upload to R2 (clips, photo posts, comment images) before
 * they do any work. Returns a response to send back when the owner has chosen "block new uploads" and the storage limit is
 * reached (or this upload would not fit), and null otherwise. The answer says nothing about sizes or limits: it is shown to
 * every user. It fails open: if the settings cannot be read the upload goes ahead.
 */
export async function uploadsPausedResponse(incomingBytes: number): Promise<Response | null> {
  if ((await storageMonitor.gate(incomingBytes)) === "allow") return null;
  return Response.json(
    { error: "Uploads are paused for now. Please try again later.", code: "uploads_paused" },
    { status: 503, headers: { "Retry-After": "300" } },
  );
}

/** Called once an upload has been published: the storage just grew, so alerts and the pause are re-checked. Never throws. */
export function noteUploadPublished(): Promise<void> {
  return storageMonitor.afterUpload();
}
