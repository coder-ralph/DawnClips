import { embedPlayer } from "@/lib/embed-video";
import { loadEmbedSource } from "@/lib/embed-source";
import { loadFirstCardImage } from "@/lib/og/thumbnail";

/**
 * The frame Discord shows before the video plays (`og:image` in the Discord-only metadata): the clip's own poster,
 * cropped to 16:9 with no text on it, because Discord adds its title above and its own play button on top. Public
 * clips only. If no poster can be read it hands over to the plain DawnClips image (`/og.png`) instead of leaving a broken image.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const source = await loadEmbedSource(id);
  if (!source) return new Response(null, { status: 404, headers: { "cache-control": "public, max-age=0, s-maxage=60", "x-robots-tag": "noindex" } });

  const image = await loadFirstCardImage(source.pictures, embedPlayer);
  if (!image) {
    return new Response(null, {
      status: 302,
      headers: { location: new URL("/og.png", request.url).toString(), "cache-control": "public, max-age=0, s-maxage=60" },
    });
  }
  return new Response(new Uint8Array(image.bytes), {
    headers: {
      "content-type": image.mime,
      "cache-control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
      "x-robots-tag": "noindex",
    },
  });
}
