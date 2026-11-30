import { callSocial } from "@/lib/social";
import { MENTION_HANDLE_MAX, MENTION_HANDLE_MIN } from "@/lib/mentions";

const handleFormat = new RegExp(`^[a-z0-9_]{${MENTION_HANDLE_MIN},${MENTION_HANDLE_MAX}}$`);

/**
 * GET /api/mentions/resolve?u=alice&u=bob → which of up to 20 written @names belong to a real, visible account, so a page
 * links only those and leaves any other "@something" as plain text. Public usernames only (the same ones every profile
 * page shows); a name that is blocked or belongs to a deleted account is simply not returned.
 */
export async function GET(request: Request) {
  const wanted = [...new Set(new URL(request.url).searchParams.getAll("u").map((value) => value.toLowerCase()).filter((value) => handleFormat.test(value)))].slice(0, 20);
  if (wanted.length === 0) return Response.json({ people: [] });
  const result = await callSocial<Array<{ username: string; display_name: string }>>("resolve_mentions", { handles: wanted });
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json(
    { people: result.data.map((person) => ({ username: person.username, displayName: person.display_name })) },
    { headers: { "Cache-Control": "private, max-age=60" } },
  );
}
