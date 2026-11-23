import { linkify } from "@/lib/linkify";

/**
 * Pure helpers shared by the comment card (browser) and the preview route (server).
 *
 * Which address in a comment gets a preview is decided with the same rules that decide which addresses are links at
 * all (`linkify`): an address on the block list, one with a name and an @ in it, a raw IP number, a look-alike name and a
 * shortened address (it hides where it goes) never get a card, so a preview can never make a risky address look safe.
 */

/** The first address in the text that may have a preview card, or null. */
export function previewTarget(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const segment of linkify(text)) {
    if (segment.kind === "link" && !segment.shortener) return segment.href;
  }
  return null;
}

/** Same check for one address the route receives: it must be exactly one plain, previewable link. */
export function previewableUrl(value: string): URL | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  const segments = linkify(trimmed);
  const only = segments.length === 1 ? segments[0] : null;
  if (!only || only.kind !== "link" || only.shortener) return null;
  try {
    return new URL(only.href);
  } catch {
    return null;
  }
}

const youtubeHosts = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"]);
const videoId = /^[A-Za-z0-9_-]{11}$/;

/** The 11-character id of a YouTube video address (watch, youtu.be, shorts, embed, live), or null. */
export function youtubeVideoId(input: string | URL): string | null {
  let url: URL;
  try {
    url = typeof input === "string" ? new URL(input) : input;
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  let candidate: string | null = null;
  if (host === "youtu.be") {
    candidate = url.pathname.split("/")[1] ?? null;
  } else if (youtubeHosts.has(host)) {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "watch") candidate = url.searchParams.get("v");
    else if (["shorts", "embed", "live", "v"].includes(parts[0] ?? "")) candidate = parts[1] ?? null;
  }
  return candidate && videoId.test(candidate) ? candidate : null;
}

/** The poster image of a YouTube video (16:9 content shown without the black bars once cropped to a 16:9 box). */
export function youtubeThumbnail(id: string) {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

/** The address of the image proxy for one picture, so the person's browser never contacts the other site. */
export function previewImagePath(source: string) {
  return `/api/link-preview/image?url=${encodeURIComponent(source)}`;
}
