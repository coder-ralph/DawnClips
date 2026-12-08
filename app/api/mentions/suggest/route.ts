import { auth } from "@clerk/nextjs/server";
import { callSocial } from "@/lib/social";
import { createServerSupabaseClient } from "@/lib/supabase/server";

type Suggestions = { scope: "none" | "following" | "all"; people: Array<{ id: string; username: string; display_name: string; avatar_url: string | null; following: boolean; followers: number | null; can_mention?: boolean }> };

/**
 * GET /api/mentions/suggest?q=… → who can be mentioned. An empty q is the people you follow; otherwise anyone whose
 * username or name starts with q (people you follow first). Only signed-in people can ask, every person is rate limited
 * (the box asks as they type), and the database leaves out yourself, blocked people and deleted accounts. `canMention` is false for someone whose
 * "Allow @mentions from" setting does not include you: they are still listed (so you can see why), but cannot be chosen.
 */
export async function GET(request: Request) {
  const { isAuthenticated } = await auth();
  if (!isAuthenticated) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const q = (new URL(request.url).searchParams.get("q") ?? "").slice(0, 40);
  const supabase = createServerSupabaseClient();
  const allowed = await supabase?.rpc("consume_rate_limit", { action: "mention_search", max_hits: 240, window_seconds: 60 });
  if (allowed && allowed.data !== true) return Response.json({ error: "Too many searches. Slow down." }, { status: 429 });

  const result = await callSocial<Suggestions>("mention_suggestions", { search: q, page_limit: 8 });
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json(
    {
      scope: result.data.scope,
      people: result.data.people.map((person) => ({
        id: person.id,
        username: person.username,
        displayName: person.display_name,
        avatarUrl: person.avatar_url,
        following: person.following,
        followers: person.followers,
        // Missing before the phase 27 SQL is run: everyone can be mentioned then, as before.
        canMention: person.can_mention !== false,
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
