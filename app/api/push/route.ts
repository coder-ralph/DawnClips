import { auth } from "@clerk/nextjs/server";
import { ensureCurrentProfile } from "@/lib/profile";
import { pushConfigured, syncPushSetting, vapidPublicKey } from "@/lib/push";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { pushSubscriptionSchema, pushUnsubscribeSchema } from "@/lib/validations/push";

/** Whether browser notifications can be turned on here, the public key the browser needs, and whether they are on. */
export async function GET() {
  const { isAuthenticated } = await auth();
  if (!isAuthenticated) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const profile = await ensureCurrentProfile();
  if (profile.status !== "ready") return Response.json({ error: "Create a profile first." }, { status: 409 });
  const admin = createAdminSupabaseClient();
  const configured = pushConfigured() && Boolean(admin);
  let enabled = false;
  if (admin && configured) {
    const settings = await admin.from("profile_settings").select("web_push_enabled").eq("profile_id", profile.profile.id).maybeSingle();
    enabled = Boolean(settings.data?.web_push_enabled);
  }
  return Response.json({ configured, publicKey: configured ? vapidPublicKey() : null, enabled });
}

/** Saves this browser's subscription. The person must have asked for it (the settings switch calls this). */
export async function POST(request: Request) {
  const { isAuthenticated } = await auth();
  if (!isAuthenticated) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!pushConfigured()) return Response.json({ error: "Browser notifications are not set up on this server." }, { status: 503 });

  const parsed = pushSubscriptionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid subscription." }, { status: 400 });

  const profile = await ensureCurrentProfile();
  if (profile.status !== "ready") return Response.json({ error: "Create a profile first." }, { status: 409 });

  const supabase = createServerSupabaseClient();
  const allowed = await supabase?.rpc("consume_rate_limit", { action: "push_subscribe", max_hits: 20, window_seconds: 3600 });
  if (!allowed || allowed.error || allowed.data !== true) return Response.json({ error: "Too many attempts. Try again later." }, { status: 429 });

  const admin = createAdminSupabaseClient();
  if (!admin) return Response.json({ error: "Supabase is not configured." }, { status: 503 });

  // One row per browser endpoint. If this browser was subscribed under another account on the same device, the row moves
  // to the account that is signed in now, so the previous person stops receiving this device's notifications.
  const previous = await admin.from("push_subscriptions").select("profile_id").eq("endpoint", parsed.data.endpoint).maybeSingle();
  const saved = await admin.from("push_subscriptions").upsert(
    {
      profile_id: profile.profile.id,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      user_agent: (request.headers.get("user-agent") ?? "").slice(0, 200),
    },
    { onConflict: "endpoint" },
  ).select("profile_id");
  if (saved.error) return Response.json({ error: "Could not turn on browser notifications." }, { status: 500 });
  await syncPushSetting(profile.profile.id);
  const before = previous.data?.profile_id as string | undefined;
  if (before && before !== profile.profile.id) await syncPushSetting(before);
  return Response.json({ ok: true });
}

/** Removes this browser's subscription. The setting turns itself off when no browser is left. */
export async function DELETE(request: Request) {
  const { isAuthenticated } = await auth();
  if (!isAuthenticated) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = pushUnsubscribeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const profile = await ensureCurrentProfile();
  if (profile.status !== "ready") return Response.json({ error: "Create a profile first." }, { status: 409 });
  const admin = createAdminSupabaseClient();
  if (!admin) return Response.json({ error: "Supabase is not configured." }, { status: 503 });
  const removed = await admin.from("push_subscriptions").delete().eq("endpoint", parsed.data.endpoint).eq("profile_id", profile.profile.id);
  if (removed.error) return Response.json({ error: "Could not turn off browser notifications." }, { status: 500 });
  await syncPushSetting(profile.profile.id);
  return Response.json({ ok: true });
}
