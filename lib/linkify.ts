import { blockedLinkDomains, shortenerDomains } from "@/config/link-safety";

/**
 * Finds web addresses in plain text so they can be shown as links. Only http:// , https:// and www. addresses are
 * recognised, so `javascript:`, `data:` and every other scheme stay ordinary text. The text itself is never changed:
 * the segments joined together are exactly the input.
 */
export type LinkSegment =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; href: string; host: string; shortener: boolean }
  | { kind: "blocked"; text: string; host: string; reason: BlockedReason };

export type BlockedReason = "blocked-domain" | "credentials" | "ip-address" | "lookalike";

export const blockedReasonText: Record<BlockedReason, string> = {
  "blocked-domain": "This address is known for spam or phishing.",
  credentials: "This address hides its real destination behind a name and an @.",
  "ip-address": "This address points to a raw IP number.",
  lookalike: "This address uses look-alike characters.",
};

const candidate = /(?<![\w@./-])(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
const closing: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function matchesDomain(host: string, domains: readonly string[]) {
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** Removes the punctuation that ends a sentence, and a closing bracket that has no opening one in the address. */
function trimTrailing(value: string) {
  let end = value.length;
  while (end > 0) {
    const last = value[end - 1];
    if (".,!?;:*_~'\"".includes(last)) {
      end -= 1;
    } else if (last in closing) {
      const body = value.slice(0, end);
      const opens = body.split(closing[last]).length - 1;
      const closes = body.split(last).length - 1;
      if (closes > opens) end -= 1;
      else break;
    } else break;
  }
  return value.slice(0, end);
}

const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function classify(text: string): LinkSegment {
  const plain: LinkSegment = { kind: "text", text };
  let url: URL;
  try {
    url = new URL(/^www\./i.test(text) ? `https://${text}` : text);
  } catch {
    return plain;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return plain;
  if (url.href.length > 2048) return plain;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const isIp = ipv4.test(host) || host.startsWith("[");
  // A real address needs a dot and a letters-only ending (a name such as "localhost" or "intranet" is just text).
  if (!isIp && !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]{1,}$/.test(host)) return plain;
  if (url.username || url.password) return { kind: "blocked", text, host, reason: "credentials" };
  if (isIp) return { kind: "blocked", text, host, reason: "ip-address" };
  if (host.split(".").some((label) => label.startsWith("xn--"))) return { kind: "blocked", text, host, reason: "lookalike" };
  if (matchesDomain(host, blockedLinkDomains)) return { kind: "blocked", text, host, reason: "blocked-domain" };
  return { kind: "link", text, href: url.href, host, shortener: matchesDomain(host, shortenerDomains) };
}

export function linkify(text: string): LinkSegment[] {
  const segments: LinkSegment[] = [];
  let last = 0;
  const push = (value: string) => {
    if (!value) return;
    const previous = segments[segments.length - 1];
    if (previous?.kind === "text") previous.text += value;
    else segments.push({ kind: "text", text: value });
  };
  for (const match of text.matchAll(candidate)) {
    const start = match.index ?? 0;
    const found = trimTrailing(match[0]);
    if (!found) continue;
    push(text.slice(last, start));
    const segment = classify(found);
    if (segment.kind === "text") push(found);
    else segments.push(segment);
    last = start + found.length;
  }
  push(text.slice(last));
  return segments;
}

export function hasLinks(text: string) {
  return linkify(text).some((segment) => segment.kind !== "text");
}
