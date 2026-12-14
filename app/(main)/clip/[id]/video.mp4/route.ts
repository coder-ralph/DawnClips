import { loadEmbedSource } from "@/lib/embed-source";

/**
 * The video file for Discord's inline player (`og:video`, see lib/embed-video.ts). It is a stable address on purpose:
 * Discord and its media proxy keep the URL they were given and fetch it again later, long after a signed R2 URL would
 * have expired. Each request checks that the clip is still published and public (signed out, never the caller's
 * session) and answers with a redirect to the file as it can be read right now, so a clip made private or deleted stops
 * being served within a minute, and nothing is streamed through this server (R2 serves the bytes, with Range support).
 * HEAD is answered by Next.js from this handler.
 */
const headers = { "cache-control": "public, max-age=0, s-maxage=60", "x-robots-tag": "noindex" };

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const source = await loadEmbedSource(id);
  if (!source) return new Response(null, { status: 404, headers });
  return new Response(null, { status: 302, headers: { ...headers, location: source.videoUrl } });
}
