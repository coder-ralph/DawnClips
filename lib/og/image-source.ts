/**
 * The pure parts of loading a picture for a share card: which hosts may be fetched and what a downloaded file is.
 * Kept free of server-only imports so tests can run it.
 */
export type CardImageFormat = "jpeg" | "png" | "webp";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The only hosts a share card ever downloads from: the public R2 host, and the account's R2 endpoint that signed URLs
 * point at (the bucket is private, so posts and non-public posters come from there). A clip row can therefore never make
 * the server request some other site.
 */
export function allowedCardImageHosts(env: Env): string[] {
  const hosts: string[] = [];
  try {
    if (env.R2_PUBLIC_URL) hosts.push(new URL(env.R2_PUBLIC_URL).hostname);
  } catch {
    // An unusable R2_PUBLIC_URL just means no public host.
  }
  if (env.R2_ACCOUNT_ID && /^[a-z0-9]+$/i.test(env.R2_ACCOUNT_ID)) hosts.push(`${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`);
  return hosts.map((host) => host.toLowerCase());
}

/** The parsed URL when it is https and on an allowed host, otherwise null. */
export function parseCardImageUrl(url: string | null | undefined, env: Env): URL | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return allowedCardImageHosts(env).includes(parsed.hostname.toLowerCase()) ? parsed : null;
  } catch {
    return null;
  }
}

/** What the bytes really are (the response header of a signed URL is not trusted). */
export function sniffCardImage(bytes: Uint8Array): CardImageFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "RIFF" &&
    String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === "WEBP"
  ) {
    return "webp";
  }
  return null;
}
