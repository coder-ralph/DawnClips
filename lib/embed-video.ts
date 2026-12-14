import type { Metadata } from "next";

/**
 * Discord inline video embeds. Pure helpers (no server-only imports) so tests can run them; the data access is in
 * lib/embed-source.ts.
 *
 * What Discord's link-preview documentation (docs.discord.com/developers/link-previews) requires, and how this maps:
 * - `og:video` must point straight at a .mp4/.webm/.mov file, over https (an iframe/player page is not used). That is
 *   `/clip/[id]/video.mp4`, which redirects to the file in R2.
 * - `og:type` is `video.*`, `og:image` is required and becomes the frame shown before play (`/clip/[id]/poster.jpg`).
 * - The width/height are optional because Discord measures the file; they only matter when it cannot, so a
 *   landscape 16:9 value is declared (MLBB recordings are landscape; the clips table has no dimensions to read).
 * - The page is read once, within about 10 seconds, and previews are cached for roughly 30 minutes.
 */
export const embedPlayer = { width: 1280, height: 720 } as const;

export const embedVideoPath = (id: string) => `/clip/${id}/video.mp4`;
export const embedPosterPath = (id: string) => `/clip/${id}/poster.jpg`;

/**
 * Who may be embedded: a published, public video. Unlisted and private clips and photo posts never get video tags,
 * a poster or a redirect, so nothing about them is reachable without the owner's session.
 */
export function canEmbed(row: { status?: unknown; visibility?: unknown; kind?: unknown }) {
  return row.status === "published" && row.visibility === "public" && row.kind !== "photo";
}

/** Discord's link-preview crawler identifies itself as "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)". */
export function isDiscordCrawler(userAgent: string | null | undefined) {
  return /discordbot/i.test(userAgent ?? "");
}

type Page = { siteUrl: string; id: string; title: string; description: string; alt: string };

/**
 * The video tags for Discord, added on top of a public clip's ordinary metadata. Only Discord's crawler gets them
 * (see lib/clip-metadata.ts), so Facebook, Messenger, Threads, X and the rest keep the normal link card. Setting
 * `images` here also replaces the file-based `opengraph-image`, so Discord gets the plain 16:9 poster instead of the
 * card (which already has a play button of its own, and Discord draws its play button over the frame).
 */
export function withDiscordVideo(base: Metadata, page: Page): Metadata {
  const root = page.siteUrl.replace(/\/$/, "");
  const video = `${root}${embedVideoPath(page.id)}`;
  const poster = `${root}${embedPosterPath(page.id)}`;
  const { width, height } = embedPlayer;
  return {
    ...base,
    openGraph: {
      ...base.openGraph,
      type: "video.other",
      title: page.title,
      description: page.description,
      images: [{ url: poster, width, height, type: "image/jpeg", alt: page.alt }],
      videos: [{ url: video, secureUrl: video, type: "video/mp4", width, height }],
    },
    twitter: {
      card: "player",
      title: page.title,
      description: page.description,
      images: [poster],
      players: [{ playerUrl: `${root}/embed/${page.id}`, streamUrl: video, width, height }],
    },
  };
}
