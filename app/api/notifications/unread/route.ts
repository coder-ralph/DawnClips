import { auth } from "@clerk/nextjs/server";
import { callSocial } from "@/lib/social";

/**
 * The number on the notification badge. Other tabs and devices ask for it when a notification changes elsewhere.
 * Unlike the server-rendered count, a failure here is reported as one (never as 0), so a hiccup cannot clear the badge.
 */
export async function GET() {
  const { isAuthenticated } = await auth();
  if (!isAuthenticated) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const result = await callSocial<number>("unread_notification_count", {});
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  const count = typeof result.data === "number" && Number.isFinite(result.data) ? Math.max(0, Math.trunc(result.data)) : null;
  if (count === null) return Response.json({ error: "Could not read notifications." }, { status: 502 });
  return Response.json({ count }, { headers: { "Cache-Control": "no-store" } });
}
