import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";
import { previewImagePath, youtubeThumbnail, youtubeVideoId } from "@/lib/link-preview-url";

/**
 * Link previews, made on the server. The server opens an address that a visitor typed, so everything here is built to
 * make that safe:
 *
 *  - Only public addresses are contacted. The name is resolved by our own lookup, every address it returns is checked
 *    (private, loopback, link-local, carrier-grade NAT, multicast, reserved and documentation ranges, and IPv6 forms
 *    that wrap an IPv4 address are all refused) and the connection is made to exactly the address that was checked, so a
 *    name that changes its answer between the check and the connection (DNS rebinding) cannot reach the inside network.
 *  - Only ports 80 and 443, no name:password in the address, at most 3 redirects, and every redirect is checked again.
 *  - A short deadline, a hard cap on the bytes read (also after decompression), and only HTML (or a picture) is accepted.
 *  - The page is only read, never run: a few meta tags are picked out of its text and everything is cut to a safe length.
 */

export type LinkPreview = {
  url: string;
  host: string;
  siteName: string;
  title: string;
  description: string | null;
  /** A path on this site (the image proxy), never the other site's own address. */
  image: string | null;
  video: boolean;
};

// ---------------------------------------------------------------------------------------------------------------------
// Which addresses may be contacted
// ---------------------------------------------------------------------------------------------------------------------

function ipv4Public(parts: number[]) {
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local, including cloud metadata services
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // protocol assignments, documentation
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

/** Splits an IPv6 address into eight 16-bit groups (an embedded dotted IPv4 tail counts as two), or null. */
function ipv6Groups(address: string): number[] | null {
  let text = address.toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  if (text.includes(".")) {
    const cut = text.lastIndexOf(":");
    const tail = text.slice(cut + 1).split(".").map(Number);
    if (tail.length !== 4 || tail.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
    text = `${text.slice(0, cut + 1)}${((tail[0] << 8) | tail[1]).toString(16)}:${((tail[2] << 8) | tail[3]).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest].map((part) => (/^[0-9a-f]{1,4}$/.test(part) ? parseInt(part, 16) : NaN));
  return groups.length === 8 && groups.every((part) => !Number.isNaN(part)) ? groups : null;
}

/** True only for an address on the public internet. Anything that cannot be understood is refused. */
export function isPublicAddress(address: string): boolean {
  const kind = net.isIP(address.replace(/^\[|\]$/g, ""));
  const bare = address.replace(/^\[|\]$/g, "");
  if (kind === 4) {
    const parts = bare.split(".").map(Number);
    return parts.length === 4 && ipv4Public(parts);
  }
  if (kind !== 6) return false;
  const groups = ipv6Groups(bare);
  if (!groups) return false;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  // IPv4 carried inside IPv6 (mapped ::ffff:a.b.c.d, the old compatible form, NAT64 64:ff9b::/96) is judged as that IPv4.
  const embedded = [g6 >> 8, g6 & 255, g7 >> 8, g7 & 255];
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) return ipv4Public(embedded);
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return ipv4Public(embedded);
  // Everything else must be global unicast (2000::/3), minus the ranges set aside for protocols, documentation and 6to4.
  if (g0 < 0x2000 || g0 > 0x3fff) return false;
  if (g0 === 0x2001 && (g1 <= 0x01ff || g1 === 0x0db8)) return false;
  if (g0 === 0x2002) return false;
  if (g0 === 0x3fff && g1 <= 0x0fff) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------------------------------------------------

type LookupCallback = (error: NodeJS.ErrnoException | null, address?: string | dns.LookupAddress[], family?: number) => void;

export type FetchDeps = {
  /** Decides whether a resolved address may be used. Only tests change this. */
  addressAllowed?: (address: string) => boolean;
  /** Extra ports that may be used (a test server). Only tests change this. */
  extraPorts?: string[];
  /** Resolves a name. Only tests change this. */
  resolve?: (hostname: string) => Promise<dns.LookupAddress[]>;
};

export type FetchOptions = {
  accept: string;
  maxBytes: number;
  timeoutMs?: number;
  maxRedirects?: number;
};

export type Fetched = {
  status: number;
  contentType: string;
  body: Buffer;
  finalUrl: URL;
};

const userAgent = "Mozilla/5.0 (compatible; DawnClips-LinkPreview/1.0)";

function defaultResolve(hostname: string) {
  return new Promise<dns.LookupAddress[]>((resolve, reject) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => (error ? reject(error) : resolve(addresses)));
  });
}

function guardedLookup(deps: FetchDeps) {
  const allowed = deps.addressAllowed ?? isPublicAddress;
  const resolve = deps.resolve ?? defaultResolve;
  return (hostname: string, options: dns.LookupOptions | LookupCallback, callback?: LookupCallback) => {
    const cb = (typeof options === "function" ? options : callback) as LookupCallback;
    const wantsAll = typeof options === "object" && options.all === true;
    resolve(hostname).then(
      (addresses) => {
        // One private answer among public ones is enough to refuse: the name is not trustworthy.
        if (addresses.length === 0 || !addresses.every((item) => allowed(item.address))) {
          cb(Object.assign(new Error("Address not allowed"), { code: "EBLOCKED" }));
          return;
        }
        if (wantsAll) cb(null, addresses);
        else cb(null, addresses[0].address, addresses[0].family);
      },
      (error: NodeJS.ErrnoException) => cb(error),
    );
  };
}

function allowedTarget(url: URL, deps: FetchDeps) {
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port !== "" && url.port !== "80" && url.port !== "443" && !deps.extraPorts?.includes(url.port)) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // A literal IP never goes through the lookup, so it is judged here.
  if (net.isIP(host)) return (deps.addressAllowed ?? isPublicAddress)(host);
  return host.includes(".");
}

function readOnce(url: URL, options: FetchOptions, deps: FetchDeps, deadline: number): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new Error("timeout"));
    const request = client.request(
      url,
      {
        method: "GET",
        lookup: guardedLookup(deps) as unknown as net.LookupFunction,
        headers: { Accept: options.accept, "Accept-Encoding": "gzip, deflate, br", "User-Agent": userAgent, "Accept-Language": "en" },
        agent: false,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.resume();
          resolve({ status, headers: response.headers, body: Buffer.alloc(0) });
          return;
        }
        const encoding = String(response.headers["content-encoding"] ?? "identity").toLowerCase();
        let stream: NodeJS.ReadableStream = response;
        if (encoding === "gzip" || encoding === "x-gzip") stream = response.pipe(zlib.createGunzip());
        else if (encoding === "deflate") stream = response.pipe(zlib.createInflate());
        else if (encoding === "br") stream = response.pipe(zlib.createBrotliDecompress());
        else if (encoding !== "identity" && encoding !== "") {
          response.resume();
          return reject(new Error("unsupported encoding"));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          resolve({ status, headers: response.headers, body: Buffer.concat(chunks) });
        };
        stream.on("data", (chunk: Buffer) => {
          if (finished) return;
          const room = options.maxBytes - size;
          chunks.push(room >= chunk.length ? chunk : chunk.subarray(0, room));
          size += Math.min(room, chunk.length);
          // Enough has been read (a page's meta tags come first). Stop the download here.
          if (size >= options.maxBytes) {
            done();
            request.destroy();
          }
        });
        stream.on("end", done);
        stream.on("error", (error) => (finished ? undefined : reject(error)));
      },
    );
    const timer = setTimeout(() => request.destroy(new Error("timeout")), remaining);
    request.on("close", () => clearTimeout(timer));
    request.on("error", reject);
    request.end();
  });
}

/**
 * Reads one public web address, following a few redirects. Returns null for anything that is refused, slow, too big,
 * not successful or of the wrong kind. It never throws.
 */
export async function fetchPublic(
  address: string | URL,
  options: FetchOptions,
  deps: FetchDeps = {},
  accepts: (contentType: string) => boolean = () => true,
): Promise<Fetched | null> {
  const deadline = Date.now() + (options.timeoutMs ?? 5000);
  const maxRedirects = options.maxRedirects ?? 3;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (!allowedTarget(url, deps)) return null;
      const result = await readOnce(url, options, deps, deadline);
      if (result.status >= 300 && result.status < 400) {
        const location = result.headers.location;
        if (!location) return null;
        url = new URL(location, url);
        continue;
      }
      if (result.status < 200 || result.status >= 300) return null;
      const contentType = String(result.headers["content-type"] ?? "").toLowerCase();
      if (!accepts(contentType)) return null;
      return { status: result.status, contentType, body: result.body, finalUrl: url };
    }
  } catch {
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading a page
// ---------------------------------------------------------------------------------------------------------------------

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

function decodeEntities(value: string) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (!Number.isFinite(code) || code < 32 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "";
      return String.fromCodePoint(code);
    }
    return entities[name.toLowerCase()] ?? whole;
  });
}

function clean(value: string | undefined, max: number) {
  if (!value) return null;
  const text = decodeEntities(value).replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩﻿]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function attributesOf(tag: string) {
  const attributes = new Map<string, string>();
  for (const match of tag.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const name = match[1].toLowerCase();
    if (!attributes.has(name)) attributes.set(name, match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attributes;
}

function charsetOf(contentType: string, head: string) {
  const fromHeader = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1];
  const fromMeta = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  return (fromHeader ?? fromMeta ?? "utf-8").toLowerCase();
}

export function decodeHtml(body: Buffer, contentType: string) {
  const head = body.subarray(0, 2048).toString("latin1");
  try {
    return new TextDecoder(charsetOf(contentType, head), { fatal: false }).decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

function absolute(value: string | null | undefined, base: URL) {
  if (!value) return null;
  try {
    const url = new URL(decodeEntities(value).trim(), base);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.href.length > 2048 || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Picks the title, description, site name and picture out of a page's meta tags. Pure; nothing in the page is run. */
export function parsePreview(html: string, pageUrl: URL): Omit<LinkPreview, "video" | "image"> & { imageSource: string | null } | null {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const meta = new Map<string, string>();
  for (const match of text.matchAll(/<meta\b([^>]*)>/gi)) {
    const attributes = attributesOf(match[1]);
    const key = (attributes.get("property") ?? attributes.get("name") ?? "").toLowerCase();
    const content = attributes.get("content");
    if (key && content !== undefined && !meta.has(key)) meta.set(key, content);
  }
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(text)?.[1];
  const host = pageUrl.hostname.replace(/^www\./, "");
  const title = clean(meta.get("og:title") ?? meta.get("twitter:title") ?? titleTag, 140);
  const description = clean(meta.get("og:description") ?? meta.get("twitter:description") ?? meta.get("description"), 220);
  const imageSource = absolute(meta.get("og:image:secure_url") ?? meta.get("og:image") ?? meta.get("twitter:image") ?? meta.get("twitter:image:src"), pageUrl);
  if (!title && !description) return null;
  return {
    url: pageUrl.href,
    host,
    siteName: clean(meta.get("og:site_name"), 60) ?? host,
    title: title ?? host,
    description,
    imageSource,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Making a preview
// ---------------------------------------------------------------------------------------------------------------------

const pageLimit = 256 * 1024;

async function youtubePreview(id: string, original: URL, deps: FetchDeps): Promise<LinkPreview> {
  const watch = `https://www.youtube.com/watch?v=${id}`;
  const oembed = await fetchPublic(
    `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`,
    { accept: "application/json", maxBytes: 32 * 1024, timeoutMs: 4000 },
    deps,
    (type) => type.includes("json"),
  );
  let title: string | null = null;
  let author: string | null = null;
  if (oembed) {
    try {
      const data = JSON.parse(oembed.body.toString("utf8")) as { title?: unknown; author_name?: unknown };
      title = typeof data.title === "string" ? clean(data.title, 140) : null;
      author = typeof data.author_name === "string" ? clean(data.author_name, 80) : null;
    } catch {
      // The poster and a generic title still make a useful card.
    }
  }
  return {
    url: original.href,
    host: original.hostname.replace(/^www\./, ""),
    siteName: "YouTube",
    title: title ?? "YouTube video",
    description: author,
    image: previewImagePath(youtubeThumbnail(id)),
    video: true,
  };
}

/** Builds the card for an address that has already been accepted as previewable. Null when there is nothing to show. */
export async function buildPreview(url: URL, deps: FetchDeps = {}): Promise<LinkPreview | null> {
  const id = youtubeVideoId(url);
  if (id) return youtubePreview(id, url, deps);
  const page = await fetchPublic(url, { accept: "text/html,application/xhtml+xml;q=0.9", maxBytes: pageLimit }, deps, (type) => type.includes("text/html") || type.includes("application/xhtml+xml"));
  if (!page) return null;
  const parsed = parsePreview(decodeHtml(page.body, page.contentType), page.finalUrl);
  if (!parsed) return null;
  const { imageSource, ...rest } = parsed;
  // The card keeps the address that was posted, not where a redirect ended.
  return { ...rest, url: url.href, image: imageSource ? previewImagePath(imageSource) : null, video: false };
}

// A small per-server memory so a popular link is read once, not once per viewer. Misses are remembered for less time.
const cache = new Map<string, { expires: number; value: Promise<LinkPreview | null> }>();
const maxEntries = 300;
const hitMs = 60 * 60 * 1000;
const missMs = 5 * 60 * 1000;

export function getPreview(url: URL, load: (url: URL) => Promise<LinkPreview | null> = buildPreview, now = Date.now()) {
  const key = url.href;
  const known = cache.get(key);
  if (known && known.expires > now) return known.value;
  const entry = { expires: now + missMs, value: load(url).catch(() => null) };
  cache.set(key, entry);
  void entry.value.then((value) => {
    entry.expires = Date.now() + (value ? hitMs : missMs);
  });
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return entry.value;
}

export function clearPreviewCache() {
  cache.clear();
}

// ---------------------------------------------------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------------------------------------------------

export const imageLimit = 2.5 * 1024 * 1024;

/** The picture type judged from the file's first bytes (never from what the other site claims). SVG is never allowed. */
export function sniffImage(body: Buffer): "image/jpeg" | "image/png" | "image/gif" | "image/webp" | null {
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return "image/jpeg";
  if (body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (body.length >= 6 && (body.subarray(0, 6).toString("latin1") === "GIF87a" || body.subarray(0, 6).toString("latin1") === "GIF89a")) return "image/gif";
  if (body.length >= 12 && body.subarray(0, 4).toString("latin1") === "RIFF" && body.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** Fetches one picture for the proxy. Null unless it is a whole, small JPEG, PNG, GIF or WebP from a public address. */
export async function fetchImage(address: string, deps: FetchDeps = {}) {
  const result = await fetchPublic(address, { accept: "image/jpeg,image/png,image/gif,image/webp", maxBytes: imageLimit + 1, timeoutMs: 6000 }, deps);
  if (!result || result.body.length > imageLimit) return null;
  const type = sniffImage(result.body);
  return type ? { type, body: result.body } : null;
}
