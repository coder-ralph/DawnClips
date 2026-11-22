import { auth } from "@clerk/nextjs/server";
import { ensureCurrentProfile } from "@/lib/profile";
import { callSocial } from "@/lib/social";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { plainText } from "@/lib/text";
import { reportSchema } from "@/lib/validations/clip";

export async function POST(request: Request) {
  const { isAuthenticated } = await auth();
  if (!isAuthenticated) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = reportSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid report." }, { status: 400 });

  const profile = await ensureCurrentProfile();
  if (profile.status !== "ready") return Response.json({ error: "Create a profile before reporting." }, { status: 409 });

  const supabase = createServerSupabaseClient();
  if (!supabase) return Response.json({ error: "Supabase is not configured." }, { status: 503 });

  const allowed = await supabase.rpc("consume_rate_limit", {
    action: "report",
    max_hits: 10,
    window_seconds: 3600,
  });
  if (allowed.error || allowed.data !== true) {
    return Response.json({ error: "Too many reports. Try again later." }, { status: 429 });
  }

  // The database function files the report: it refuses a report of your own post, comment or profile, a target that does
  // not exist or that you cannot see, and a second open report of the same target by the same person.
  const filed = await callSocial<{ ok: boolean; duplicate: boolean }>("report_content", {
    target_kind: parsed.data.targetType,
    target: parsed.data.targetId,
    report_reason: parsed.data.reason,
    report_details: plainText(parsed.data.description),
  });
  if (!filed.ok) return Response.json({ error: filed.error }, { status: filed.status });
  return Response.json({ ok: true });
}
