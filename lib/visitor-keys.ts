import { createHmac } from "node:crypto";
import { isIP } from "node:net";

/**
 * Keys for counting signed-out views and watch time (phase 28). Pure functions with no environment access, so they are
 * tested directly; lib/visitor.ts reads the environment and calls them.
 *
 * Both keys are HMAC-SHA256 values under a server secret. The address and the user agent never reach the database or the
 * logs, and the values cannot be reversed or recomputed without the secret.
 *
 * The keys do NOT include the date: a visitor keeps the same key from one day to the next, so the database's cooldown between
 * two views of a clip (one clip length, from the last view that counted) cannot be restarted by a key that changes at midnight.
 */

export type VisitorKeys = {
  /** Address + user agent. Identifies one browser well enough to apply the cooldown between two views of a clip. */
  visitor: string;
  /** Address only. Caps how many views and watch sessions one address (one /64 for IPv6) can produce per hour. */
  ipKey: string;
};

export const MIN_VISITOR_SECRET_LENGTH = 32;

type Env = { VISITOR_HASH_SECRET?: string; NODE_ENV?: string; VERCEL_ENV?: string };

/** Production (a Vercel preview is not production for this purpose) must have a real, stable secret. */
export function requiresStableSecret(env: Env) {
  return env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview";
}

/**
 * The secret, or null when signed-out visits must not be counted. In production a missing or short secret returns null (fail
 * closed): a random per-instance secret would give every serverless instance its own idea of who has already been counted,
 * which breaks the cooldown. Only local development and Vercel previews fall back to `devSecret()`.
 */
export function resolveVisitorSecret(env: Env, devSecret: () => string): string | null {
  const configured = env.VISITOR_HASH_SECRET?.trim();
  if (configured && configured.length >= MIN_VISITOR_SECRET_LENGTH) return configured;
  return requiresStableSecret(env) ? null : devSecret();
}

function groupsOf(ipv6: string): number[] | null {
  let text = ipv6.toLowerCase();
  const tail = text.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number);
    text = `${text.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (fill < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const groups = [...left, ...Array<string>(fill).fill("0"), ...right].map((group) => Number.parseInt(group, 16));
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}

/**
 * The address as a counting key: IPv4 as is, an IPv4-mapped IPv6 address as its IPv4, any other IPv6 address reduced to its
 * /64 (one customer normally owns a whole /64, so rotating the low 64 bits must not give a fresh allowance).
 */
export function normalizeIp(raw: string): string | null {
  const ip = raw.trim().split("%")[0];
  const kind = isIP(ip);
  if (kind === 4) return ip;
  if (kind !== 6) return null;
  const groups = groupsOf(ip);
  if (!groups) return null;
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  }
  return `${groups.slice(0, 4).map((group) => group.toString(16)).join(":")}::/64`;
}

/**
 * The caller's address. Vercel overwrites x-forwarded-for and x-vercel-forwarded-for (they are the same value) and does not
 * pass on one the client sent, and x-real-ip is the same value; a request that did not come through Vercel is not served.
 * The first entry is used because that is the client.
 */
export function clientIp(headers: Pick<Headers, "get">): string | null {
  const raw = headers.get("x-vercel-forwarded-for") || headers.get("x-real-ip") || headers.get("x-forwarded-for");
  const first = raw?.split(",")[0];
  return first ? normalizeIp(first) : null;
}

/** The two keys for a request, or null when there is no usable address (then the visit is not counted). */
export function visitorKeysFor(secret: string, headers: Pick<Headers, "get">, options: { fallbackIp?: string } = {}): VisitorKeys | null {
  const ip = clientIp(headers) ?? (options.fallbackIp ? normalizeIp(options.fallbackIp) : null);
  if (!ip) return null;
  const userAgent = (headers.get("user-agent") ?? "").slice(0, 256);
  const mac = (label: string, value: string) => createHmac("sha256", secret).update(`${label}\n${value}`).digest("hex");
  return {
    visitor: mac("dawnclips:visitor:v1", `${ip}\n${userAgent}`),
    ipKey: mac("dawnclips:ip:v1", ip),
  };
}
