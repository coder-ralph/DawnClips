import "server-only";
import { parseCardImageUrl, sniffCardImage } from "@/lib/og/image-source";

/** Largest picture the card will download. Post photos are WebP of a few hundred KB; this only guards against abuse. */
const maxDownloadBytes = 15 * 1024 * 1024;
/** Without the image converter only small JPEG/PNG files are passed through as they are. */
const maxPassThroughBytes = 3 * 1024 * 1024;

type Resizer = (input: Buffer, width: number, height: number) => Promise<Buffer>;

let resizer: Promise<Resizer | null> | null = null;

/** sharp ships with Next.js; if it is missing the card simply goes without a picture instead of failing. */
function loadResizer(): Promise<Resizer | null> {
  resizer ??= import("sharp")
    .then((module): Resizer => {
      const sharp = module.default;
      return (input, width, height) =>
        sharp(input, { failOn: "none", limitInputPixels: 120_000_000 })
          .rotate()
          .resize(width, height, { fit: "cover", position: "centre" })
          .flatten({ background: "#1a0b33" })
          .jpeg({ quality: 82, mozjpeg: false })
          .toBuffer();
    })
    .catch(() => null);
  return resizer;
}

/**
 * Downloads a clip poster or a post photo, cropped to `size`, as JPEG (or the original small PNG/JPEG when the image
 * converter is missing), or null.
 *
 * The renderer behind `ImageResponse` cannot draw WebP (what every post photo is) and the bucket is private, so the
 * picture is fetched from R2 (public host or signed URL), decoded, cropped to the frame and re-encoded as JPEG.
 * Only the R2 hosts are ever fetched.
 */
export async function loadCardImage(
  url: string | null | undefined,
  size: { width: number; height: number },
): Promise<{ bytes: Buffer; mime: "image/jpeg" | "image/png" } | null> {
  const parsed = parseCardImageUrl(url, process.env);
  if (!parsed) return null;
  try {
    const response = await fetch(parsed, { signal: AbortSignal.timeout(5000), redirect: "error" });
    if (!response.ok) return null;
    const declared = Number(response.headers.get("content-length") ?? 0);
    if (declared > maxDownloadBytes) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > maxDownloadBytes) return null;
    const format = sniffCardImage(bytes);
    if (!format) return null;

    const resize = await loadResizer();
    if (resize) return { bytes: await resize(bytes, size.width, size.height), mime: "image/jpeg" };
    if (format === "webp" || bytes.length > maxPassThroughBytes) return null;
    return { bytes, mime: format === "png" ? "image/png" : "image/jpeg" };
  } catch {
    return null;
  }
}

/** The same picture as a data URI, which is what the card renderer draws. */
export async function loadCardImageDataUri(
  url: string | null | undefined,
  size: { width: number; height: number },
): Promise<string | null> {
  const image = await loadCardImage(url, size);
  return image ? `data:${image.mime};base64,${image.bytes.toString("base64")}` : null;
}

/** Picture URLs to try in order (a function is only called when the ones before it gave nothing). */
export type PictureSource = string | null | undefined | (() => Promise<string | null>);

/** The first source that can be downloaded and decoded. */
export async function loadFirstCardImage(sources: PictureSource[], size: { width: number; height: number }) {
  for (const source of sources) {
    try {
      const url = typeof source === "function" ? await source() : source;
      const image = await loadCardImage(url, size);
      if (image) return image;
    } catch {
      // Try the next source.
    }
  }
  return null;
}
