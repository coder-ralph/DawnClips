import { auth } from "@clerk/nextjs/server";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { visitorKeys } from "@/lib/visitor";

/**
 * Reports one playback session as a view (the player calls this once real playback has run for a few seconds, see
 * lib/view-session.ts). Signed in or not, the database decides whether it counts: one view per viewer per clip per cooldown
 * (one clip length, 1 to 5 minutes), plus caps per viewer, address and clip (phase 28). This route only identifies the viewer.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "Clip not found." }, { status: 404 });

  const { isAuthenticated, userId } = await auth();
  const signedIn = isAuthenticated && userId ? userId : null;
  if (signedIn) {
    const supabase = createServerSupabaseClient();
    const allowed = await supabase?.rpc("consume_rate_limit", {
      action: "clip_view",
      max_hits: 60,
      window_seconds: 600,
    });
    if (allowed && allowed.data !== true) return Response.json({ counted: false });
  }

  // Keyed hashes of the address (and user agent). A signed-out visitor is identified by them, so without them (no address,
  // or no VISITOR_HASH_SECRET in production) the visit is not counted. A signed-in person is identified by their account and
  // is still counted; only the per-address caps are skipped.
  const keys = visitorKeys(request);
  if (!signedIn && !keys) return Response.json({ counted: false });
  const admin = createAdminSupabaseClient();
  if (!admin) return Response.json({ counted: false });
  const { data, error } = await admin.rpc("record_view_session", {
    target: id,
    clerk_user_id: signedIn,
    visitor: signedIn ? null : keys?.visitor ?? null,
    ip_key: keys?.ipKey ?? null,
  });
  return Response.json({ counted: !error && data === true });
}
