import { auth } from "@clerk/nextjs/server";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { watchSchema } from "@/lib/validations/clip";
import { visitorKeys } from "@/lib/visitor";

/**
 * Records how long a play session lasted so creators can see watch sessions and watch time in Insights. Separate from the
 * public view count. Signed in or not, the database caps it per viewer, address and clip (phase 28).
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ recorded: false }, { status: 404 });
  const parsed = watchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ recorded: false }, { status: 400 });

  const { isAuthenticated, userId } = await auth();
  const signedIn = isAuthenticated && userId ? userId : null;
  if (signedIn) {
    const supabase = createServerSupabaseClient();
    const allowed = await supabase?.rpc("consume_rate_limit", { action: "clip_watch", max_hits: 120, window_seconds: 600 });
    if (allowed && allowed.data !== true) return Response.json({ recorded: false });
  }

  // See the view route: a signed-out visitor needs the keyed hashes; a signed-in person does not.
  const keys = visitorKeys(request);
  if (!signedIn && !keys) return Response.json({ recorded: false });
  const admin = createAdminSupabaseClient();
  if (!admin) return Response.json({ recorded: false });
  const { data, error } = await admin.rpc("record_watch_session", {
    target: id,
    clerk_user_id: signedIn,
    visitor: signedIn ? null : keys?.visitor ?? null,
    ip_key: keys?.ipKey ?? null,
    seconds: parsed.data.seconds,
  });
  return Response.json({ recorded: !error && data === true });
}
