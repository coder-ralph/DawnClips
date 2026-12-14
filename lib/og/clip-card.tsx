import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { siteConfig } from "@/config/site";
import { loadAvatarDataUri } from "@/lib/og/avatar";
import { loadCardFonts } from "@/lib/og/fonts";
import { BrandMark, Wordmark, brandIcon } from "@/lib/og/profile-card";
import { type PictureSource, loadFirstCardImage } from "@/lib/og/thumbnail";
import { formatCount } from "@/lib/video";

export const clipCardSize = { width: 1200, height: 630 };

export type ClipCardData = {
  /** "clip" gets a play button and the view count; "post" shows the cover photo, with a 1/N badge when it has several. */
  kind: "clip" | "post";
  title: string;
  displayName: string;
  username: string;
  avatarUrl: string | null;
  /** Picture URLs to try in order (a function is only called when the ones before it gave nothing). */
  pictures: PictureSource[];
  /** Photos in a post (the card shows the first one). */
  imageCount: number;
  viewsCount: number;
};

/** The dark canvas, the rounded card on it and the card's inside (the card minus its 3px gradient border). */
const canvas = { x: 30, y: 40, width: 1140, height: 550, radius: 38, border: 3 };
const inner = {
  width: canvas.width - canvas.border * 2,
  height: canvas.height - canvas.border * 2,
  radius: canvas.radius - canvas.border,
  /** Space between the card's edge and its content. */
  padX: 42,
  padTop: 34,
  padBottom: 36,
};
/** Play button: a gradient ring around a dark disc, centred on the card. */
const play = { size: 124, ring: 5 };
/** Pictures are fetched a little larger than the card so they stay sharp when a platform scales it. */
const pictureSize = { width: 1600, height: 768 };

const accent = "linear-gradient(135deg, #a855f7 0%, #ec4899 50%, #fb923c 100%)";

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/**
 * Title size and width. A clip's title has to stay left of the play button in the middle of the card, so it gets a narrow
 * column; a post has no button and can use more width. Longer titles get smaller type and more lines, never overflow.
 */
function titleLayout(title: string, isClip: boolean) {
  const long = title.length;
  if (isClip) {
    const size = long <= 18 ? 64 : long <= 40 ? 50 : long <= 70 ? 40 : 34;
    return { size, width: 440, lines: long > 70 ? 4 : 3 };
  }
  const size = long <= 30 ? 62 : long <= 60 ? 52 : long <= 90 ? 44 : 38;
  return { size, width: 620, lines: 3 };
}

async function plainCard() {
  try {
    const file = await readFile(path.join(process.cwd(), "public", "og.png"));
    return new Response(new Uint8Array(file), { headers: { "content-type": "image/png", "cache-control": "public, max-age=3600" } });
  } catch {
    return null;
  }
}

/**
 * 1200x630 share card for a public clip or photo post: the poster (or the post's cover photo) fills a rounded card with a
 * purple-to-orange border, with the logo top-left, the title at the left, and the creator's avatar, name and username
 * bottom-left. A clip also gets a play button in the middle and its real view count in a dark pill bottom-right; a
 * post gets a 1/N badge instead when it has several photos. Everything is drawn from the clip's data. The card sits inside a
 * dark margin and its content keeps clear of the edges because Facebook and Messenger crop the top and bottom a little.
 * Without a clip (private, unlisted, missing) it is the plain DawnClips image, so nothing about a hidden clip leaks.
 */
export async function renderClipCard(card: ClipCardData | null) {
  if (!card) {
    const plain = await plainCard();
    if (plain) return plain;
  }
  const [picture, avatar, icon, fonts] = await Promise.all([
    loadFirstCardImage(card?.pictures ?? [], pictureSize),
    loadAvatarDataUri(card?.avatarUrl),
    brandIcon(),
    loadCardFonts(),
  ]);
  const thumbnail = picture ? `data:${picture.mime};base64,${picture.bytes.toString("base64")}` : null;
  const title = cut((card?.title ?? siteConfig.name).trim(), 110);
  const initial = (card?.displayName ?? siteConfig.name).trim().charAt(0).toUpperCase() || "D";
  const isClip = card?.kind === "clip";
  const views = card ? `${formatCount(card.viewsCount)} ${card.viewsCount === 1 ? "view" : "views"}` : "";
  const imageBadge = card?.kind === "post" && card.imageCount > 1 ? `1/${card.imageCount}` : null;
  const layout = titleLayout(title, isClip);
  const fill = { position: "absolute", top: 0, left: 0, width: inner.width, height: inner.height } as const;

  return new ImageResponse(
    (
      <div style={{ display: "flex", position: "relative", width: "100%", height: "100%", background: "#05030f", color: "#ffffff", fontFamily: "Geist, sans-serif" }}>
        {/* The rounded card: a gradient border (padding around the inside) with everything clipped to the rounded inside. */}
        <div
          style={{
            display: "flex",
            position: "absolute",
            top: canvas.y,
            left: canvas.x,
            width: canvas.width,
            height: canvas.height,
            padding: canvas.border,
            borderRadius: canvas.radius,
            background: accent,
          }}
        >
          <div
            style={{
              display: "flex",
              position: "relative",
              width: inner.width,
              height: inner.height,
              borderRadius: inner.radius,
              overflow: "hidden",
              background: "linear-gradient(135deg, #1b0f3d 0%, #3b1766 55%, #5a1d5e 100%)",
            }}
          >
            {thumbnail ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumbnail} alt="" width={inner.width} height={inner.height} style={{ ...fill, objectFit: "cover" }} />
            ) : null}

            {/* Dark gradients so the logo, title and creator stay readable on any picture, and purple corner accents. */}
            <div style={{ ...fill, background: "linear-gradient(90deg, rgba(5,3,15,0.84) 0%, rgba(5,3,15,0.6) 36%, rgba(5,3,15,0.08) 70%, rgba(5,3,15,0) 100%)" }} />
            <div style={{ ...fill, height: 190, background: "linear-gradient(180deg, rgba(5,3,15,0.62) 0%, rgba(5,3,15,0) 100%)" }} />
            <div style={{ ...fill, top: inner.height - 220, height: 220, background: "linear-gradient(0deg, rgba(5,3,15,0.86) 0%, rgba(5,3,15,0) 100%)" }} />
            <div style={{ ...fill, background: "linear-gradient(135deg, rgba(124,58,237,0.5) 0%, rgba(124,58,237,0) 24%)" }} />
            <div style={{ ...fill, background: "linear-gradient(315deg, rgba(192,72,230,0.5) 0%, rgba(236,72,153,0) 20%)" }} />

            {isClip ? (
              <div
                style={{
                  display: "flex",
                  position: "absolute",
                  top: (inner.height - play.size) / 2,
                  left: (inner.width - play.size) / 2,
                  width: play.size,
                  height: play.size,
                  padding: play.ring,
                  borderRadius: play.size / 2,
                  background: accent,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: play.size - play.ring * 2,
                    height: play.size - play.ring * 2,
                    borderRadius: play.size / 2,
                    background: "rgba(8,5,24,0.55)",
                  }}
                >
                  <svg width="50" height="50" viewBox="0 0 24 24" style={{ marginLeft: 6 }}>
                    <path d="M6 3.5v17a1 1 0 0 0 1.5.86l14-8.5a1 1 0 0 0 0-1.72l-14-8.5A1 1 0 0 0 6 3.5z" fill="#ffffff" />
                  </svg>
                </div>
              </div>
            ) : null}

            {/* Content: logo on top, title in the middle, creator and views along the bottom. */}
            <div
              style={{
                ...fill,
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                padding: `${inner.padTop}px ${inner.padX}px ${inner.padBottom}px`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div style={{ display: "flex", alignItems: "center" }}>
                  {icon ? <BrandMark src={icon} size={58} /> : null}
                  <div style={{ display: "flex", marginLeft: icon ? 16 : 0, fontWeight: 600 }}>
                    <Wordmark size={40} />
                  </div>
                </div>
                {imageBadge ? (
                  <div style={{ display: "flex", padding: "6px 18px", borderRadius: 999, background: "rgba(8,5,24,0.72)", border: "1px solid rgba(255,255,255,0.18)", fontSize: 26, fontWeight: 600 }}>
                    {imageBadge}
                  </div>
                ) : null}
              </div>

              <div style={{ display: "flex", alignItems: "center", flexGrow: 1 }}>
                <div
                  style={{
                    display: "flex",
                    width: layout.width,
                    fontSize: layout.size,
                    fontWeight: 700,
                    lineHeight: 1.12,
                    letterSpacing: -1,
                    color: "#ffffff",
                    textShadow: "0 2px 18px rgba(0,0,0,0.6)",
                    wordBreak: "break-word",
                    lineClamp: layout.lines,
                  }}
                >
                  {title}
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between" }}>
                <div style={{ display: "flex", alignItems: "center" }}>
                  {avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={avatar} alt="" width={66} height={66} style={{ width: 66, height: 66, borderRadius: 33, objectFit: "cover", border: "3px solid rgba(255,255,255,0.85)" }} />
                  ) : (
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 66, height: 66, borderRadius: 33, background: "#e0a84a", color: "#1b1204", fontSize: 30, fontWeight: 700, border: "3px solid rgba(255,255,255,0.85)" }}>
                      {initial}
                    </div>
                  )}
                  <div style={{ display: "flex", flexDirection: "column", marginLeft: 18 }}>
                    <div style={{ display: "flex", fontSize: 30, fontWeight: 700, lineHeight: 1.2, color: "#ffffff", textShadow: "0 1px 10px rgba(0,0,0,0.6)" }}>
                      {cut(card?.displayName ?? siteConfig.name, 24)}
                    </div>
                    <div style={{ display: "flex", fontSize: 24, lineHeight: 1.25, color: "#c9c5e8", textShadow: "0 1px 10px rgba(0,0,0,0.6)" }}>
                      {card ? `@${cut(card.username, 24)}` : siteConfig.tagline}
                    </div>
                  </div>
                </div>

                {isClip ? (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      padding: "12px 26px",
                      borderRadius: 999,
                      background: "rgba(8,5,24,0.74)",
                      border: "1px solid rgba(255,255,255,0.16)",
                      fontSize: 28,
                      fontWeight: 600,
                      color: "#ffffff",
                    }}
                  >
                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: 12 }}>
                      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                    <div style={{ display: "flex" }}>{views}</div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </div>
    ),
    {
      ...clipCardSize,
      ...(fonts ? { fonts } : {}),
      headers: { "cache-control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800" },
    },
  );
}
