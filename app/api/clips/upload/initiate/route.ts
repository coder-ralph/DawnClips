import { randomUUID } from "node:crypto";
import { auth } from "@clerk/nextjs/server";
import { sweepStalePhotoPosts } from "@/lib/media-cleanup";
import { refusedMentions } from "@/lib/mention-guard";
import { ensureCurrentProfile } from "@/lib/profile";
import { createUploadUrl, deleteObject, r2Configured } from "@/lib/r2";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { uploadsPausedResponse } from "@/lib/storage-guard";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { uploadInitiateSchema } from "@/lib/validations/clip";
import { clipObjectKey, splitClipKeys } from "@/lib/video";

export async function POST(request: Request) {
  const { isAuthenticated } = await auth();
  if (!isAuthenticated) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!r2Configured()) return Response.json({ error: "Video storage is not configured." }, { status: 503 });

  const parsed = uploadInitiateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid upload." }, { status: 400 });
  if (!parsed.data.fileName.toLowerCase().endsWith(".mp4")) {
    return Response.json({ error: "Only MP4 videos are accepted." }, { status: 400 });
  }

  // The owner can pause new uploads when the R2 storage limit is reached (/admin/settings).
  const paused = await uploadsPausedResponse(parsed.data.fileSize + (parsed.data.posterSize ?? 0));
  if (paused) return paused;

  const profile = await ensureCurrentProfile();
  if (profile.status !== "ready") return Response.json({ error: "Create a profile before uploading." }, { status: 409 });

  const supabase = createServerSupabaseClient();
  if (!supabase) return Response.json({ error: "Supabase is not configured." }, { status: 503 });
  // Naming someone who does not allow @mentions from you is refused before anything is reserved or counted.
  const refused = await refusedMentions(supabase, parsed.data.description);
  if (refused) return refused;
  // Clip rows are written with the service role: signed-in users cannot insert or change storage keys, status,
  // size or type themselves (supabase/schema-phase10.sql). Every write below is scoped to the verified owner.
  const admin = createAdminSupabaseClient();
  if (!admin) return Response.json({ error: "Database is not configured." }, { status: 503 });

  const allowed = await supabase.rpc("consume_rate_limit", {
    action: "clip_upload",
    max_hits: 10,
    window_seconds: 3600,
  });
  if (allowed.error || allowed.data !== true) {
    return Response.json({ error: "Upload limit reached. Try again later." }, { status: 429 });
  }

  const cutoff = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const stale = await supabase
    .from("clips")
    .select("id, r2_object_key, thumbnail_object_key")
    .eq("user_id", profile.profile.id)
    .eq("kind", "video")
    .in("status", ["pending", "processing"])
    .lt("created_at", cutoff);
  for (const clip of stale.data ?? []) {
    const { own } = splitClipKeys({ id: clip.id, ownerId: profile.profile.id }, [clip.r2_object_key, clip.thumbnail_object_key]);
    for (const key of own) await deleteObject(key, profile.profile.id);
    await admin.from("clips").update({ status: "failed" }).eq("id", clip.id).eq("user_id", profile.profile.id);
  }

  // Abandoned photo posts are swept the same way (their images are deleted), so they never count toward the limit below.
  await sweepStalePhotoPosts(admin, profile.profile.id);

  const pending = await supabase
    .from("clips")
    .select("id", { count: "exact", head: true })
    .eq("user_id", profile.profile.id)
    .in("status", ["pending", "processing"]);
  if ((pending.count ?? 0) >= 3) {
    return Response.json({ error: "Finish or cancel your current uploads first." }, { status: 429 });
  }

  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const recent = await supabase
    .from("clips")
    .select("id", { count: "exact", head: true })
    .eq("user_id", profile.profile.id)
    .gte("created_at", dayAgo);
  if ((recent.count ?? 0) >= 20) {
    return Response.json({ error: "Daily upload quota reached." }, { status: 429 });
  }

  const clipId = randomUUID();
  const objectKey = clipObjectKey(profile.profile.id, clipId, "mp4");
  const posterKey = parsed.data.posterSize ? clipObjectKey(profile.profile.id, clipId, "jpg") : null;
  const input = parsed.data;
  const inserted = await admin.from("clips").insert({
    id: clipId,
    user_id: profile.profile.id,
    title: input.title,
    description: input.description,
    r2_object_key: objectKey,
    thumbnail_object_key: posterKey,
    hero_tags: input.heroTags,
    file_size: input.fileSize,
    mime_type: input.mimeType,
    visibility: input.visibility,
    status: "pending",
  }).select("id").single();

  if (inserted.error) return Response.json({ error: "Could not start the upload." }, { status: 500 });

  const video = await createUploadUrl(objectKey, "video/mp4", input.fileSize);
  const poster = posterKey && input.posterSize
    ? await createUploadUrl(posterKey, "image/jpeg", input.posterSize)
    : null;

  return Response.json({
    clipId,
    uploadUrl: video.url,
    headers: video.headers,
    posterUploadUrl: poster?.url ?? null,
    posterHeaders: poster?.headers ?? null,
  });
}
