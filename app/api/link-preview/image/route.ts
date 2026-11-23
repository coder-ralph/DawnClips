import { auth } from "@clerk/nextjs/server";
import { fetchImage } from "@/lib/link-preview";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * GET /api/link-preview/image?url=… → the picture of a link preview, fetched by the server. The browser only ever talks
 * to DawnClips, so a site linked in a comment cannot learn who scrolled past it (address, browser) just from the card.
 * Same protections as the preview route; only a whole JPEG, PNG, GIF or WebP (judged by its bytes, never SVG) up to
 * 2.5 MB is passed on, with headers that stop it being used as anything else.
 */
export async function GET(request: Request) {
  const { isAuthenticated } = await auth();
  if (!isAuthenticated) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const source = new URL(request.url).searchParams.get("url") ?? "";
  let target: URL;
  try {
    target = new URL(source);
  } catch {
    return Response.json({ error: "Invalid address." }, { status: 400 });
  }
  if ((target.protocol !== "https:" && target.protocol !== "http:") || source.length > 2048) return Response.json({ error: "Invalid address." }, { status: 400 });

  const supabase = createServerSupabaseClient();
  const allowed = await supabase?.rpc("consume_rate_limit", { action: "link_preview_image", max_hits: 120, window_seconds: 300 });
  if (allowed && allowed.data !== true) return Response.json({ error: "Too many previews. Slow down." }, { status: 429 });

  const image = await fetchImage(target.href);
  if (!image) return Response.json({ error: "Image not available." }, { status: 404 });
  return new Response(new Uint8Array(image.body), {
    headers: {
      "Content-Type": image.type,
      "Content-Length": String(image.body.length),
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
