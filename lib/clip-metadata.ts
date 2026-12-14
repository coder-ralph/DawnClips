import type { Metadata } from "next";
import { headers } from "next/headers";
import { siteConfig } from "@/config/site";
import { loadClip } from "@/lib/clips";
import { isDiscordCrawler, withDiscordVideo } from "@/lib/embed-video";
import { tagLabel } from "@/lib/heroes";
import { clipPath } from "@/lib/routes";

const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** Page metadata for /clip/[id] and /post/[id]: the canonical URL is always the one for the content's own kind. */
export async function clipMetadata(id: string): Promise<Metadata> {
  const clip = await loadClip(id);
  if (!clip || clip.visibility !== "public") {
    return { title: "Clip", robots: { index: false, follow: false } };
  }
  const url = `${siteConfig.url}${clipPath(clip)}`;
  const heroes = clip.heroTags.slice(0, 3).map(tagLabel);
  // Hashtags read as noise in a preview, so they are dropped from the description.
  const summary = clip.description.replace(/(^|\s)#[\p{L}\p{N}_]+/gu, " ").replace(/\s+/g, " ").trim();
  // What Facebook, Messenger, X and Discord show under the title: the caption, or a line built from the clip's facts.
  const photo = clip.kind === "photo";
  const description = summary
    ? shorten(summary, 200)
    : photo
      ? `See ${clip.displayName}'s MLBB photos${heroes.length ? ` featuring ${heroes.join(", ")}` : ""} on DawnClips.`
      : `Watch ${clip.displayName}'s MLBB highlight${heroes.length ? ` featuring ${heroes.join(", ")}` : ""} on DawnClips.`;
  const heading = clip.title || (photo ? `Photo post by ${clip.displayName}` : clip.title);
  const title = shorten(heading, 90);
  const metadata: Metadata = {
    title: heading,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: photo ? "article" : "video.other",
      siteName: siteConfig.name,
      title,
      description,
      url,
      locale: "en_US",
    },
    twitter: { card: "summary_large_image", title, description },
  };

  // Discord only plays a video inline when `og:video` is a direct file, and its play button is drawn over the frame, so
  // its crawler (and only its crawler) gets the video tags and a plain poster. Every other platform keeps the card above.
  if (photo || !isDiscordCrawler((await headers()).get("user-agent"))) return metadata;
  return withDiscordVideo(metadata, {
    siteUrl: siteConfig.url,
    id: clip.id,
    title,
    description,
    alt: `${heading} by ${clip.displayName}`,
  });
}
