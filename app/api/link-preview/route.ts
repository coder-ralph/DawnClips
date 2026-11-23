import { auth } from "@clerk/nextjs/server";
import { getPreview } from "@/lib/link-preview";
import { previewableUrl } from "@/lib/link-preview-url";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const privateHeaders = { "Cache-Control": "private, max-age=3600" };

/**
 * GET /api/link-preview?url=… → { preview } for one address typed in a comment, or { preview: null } when there is
 * nothing to show. Only signed-in people can ask (so the server is not an open fetcher for the whole internet), every
 * person is rate limited, and only addresses that are ordinary previewable links are read (the block list, shortened and
 * look-alike addresses and raw IPs are refused by the same rules that decide which text is a link).
 */
export async function GET(request: Request) {
  const { isAuthenticated } = await auth();
  if (!isAuthenticated) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const url = previewableUrl(new URL(request.url).searchParams.get("url") ?? "");
  if (!url) return Response.json({ error: "This address cannot have a preview." }, { status: 400 });

  const supabase = createServerSupabaseClient();
  const allowed = await supabase?.rpc("consume_rate_limit", { action: "link_preview", max_hits: 60, window_seconds: 300 });
  if (allowed && allowed.data !== true) return Response.json({ error: "Too many previews. Slow down." }, { status: 429 });

  const preview = await getPreview(url);
  return Response.json({ preview }, { headers: privateHeaders });
}
