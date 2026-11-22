/**
 * Where a piece of content lives. Videos keep /clip/[id]; photo posts have /post/[id]. Both are rows of the same table
 * (clips, with a `kind`), so every link, share URL and redirect picks its path here instead of writing it out.
 */
export type ContentKind = "video" | "photo";

export function clipPath(content: { id: string; kind?: string | null }, suffix = "") {
  return `${content.kind === "photo" ? "/post" : "/clip"}/${content.id}${suffix}`;
}

/**
 * The address a page should send the visitor to when it was opened under the wrong route (an old /clip/ link to a photo
 * post, or a /post/ link to a video), or null when the address is already right.
 */
export function canonicalRedirect(opened: ContentKind, content: { id: string; kind?: string | null }) {
  const actual: ContentKind = content.kind === "photo" ? "photo" : "video";
  return actual === opened ? null : clipPath(content);
}
