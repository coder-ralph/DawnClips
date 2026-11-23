/**
 * Plain helpers for the Sign-in & security section: how a session is described, how times read, and how Clerk's
 * errors turn into a sentence a person can act on. No Clerk imports, so they are tested without a browser.
 */
export type SessionActivityLike = {
  browserName?: string | null;
  deviceType?: string | null;
  city?: string | null;
  country?: string | null;
  ipAddress?: string | null;
  isMobile?: boolean | null;
};

export type SessionLike = {
  id: string;
  lastActiveAt?: Date | number | null;
  latestActivity?: SessionActivityLike | null;
};

const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

/** "Chrome on Windows", "Chrome" or "Unknown device". */
export function deviceLabel(activity: SessionActivityLike | null | undefined) {
  const browser = clean(activity?.browserName);
  const device = clean(activity?.deviceType) || (activity?.isMobile ? "mobile" : "");
  if (browser && device) return `${browser} on ${device}`;
  return browser || device || "Unknown device";
}

/** "Cebu City, Philippines"; either part may be missing. */
export function locationLabel(activity: SessionActivityLike | null | undefined) {
  return [clean(activity?.city), clean(activity?.country)].filter(Boolean).join(", ") || "Location unknown";
}

const toMs = (value: Date | number | null | undefined) => {
  const ms = value instanceof Date ? value.getTime() : value;
  return typeof ms === "number" && Number.isFinite(ms) ? ms : null;
};

/** "Active now" for the session in use, otherwise "Last active 2h ago". */
export function lastActiveLabel(value: Date | number | null | undefined, current: boolean, now = Date.now()) {
  if (current) return "Active now";
  const ms = toMs(value);
  if (ms === null) return "";
  const seconds = Math.max(0, Math.floor((now - ms) / 1000));
  if (seconds < 90) return "Last active just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Last active ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Last active ${hours}h ago`;
  return `Last active ${Math.floor(hours / 24)}d ago`;
}

/** The session in use first, then the others, most recently active first. */
export function sortSessions<T extends SessionLike>(sessions: readonly T[], currentId: string | null | undefined) {
  const time = (session: T) => toMs(session.lastActiveAt) ?? 0;
  return [...sessions].sort((a, b) => Number(b.id === currentId) - Number(a.id === currentId) || time(b) - time(a));
}

export function sessionCountLabel(count: number) {
  return `${count} active ${count === 1 ? "session" : "sessions"}`;
}

export const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

export function isValidEmail(value: string) {
  const email = normalizeEmail(value);
  return email.length <= 254 && emailPattern.test(email);
}

/** The verification code is exactly six digits; spaces and pasted dashes are ignored. */
export function normalizeCode(value: string) {
  return value.replace(/\D/g, "").slice(0, 6);
}

export function isCompleteCode(value: string) {
  return /^\d{6}$/.test(value);
}

type ClerkErrorLike = { errors?: Array<{ code?: string; message?: string; longMessage?: string }>; code?: string; message?: string };

/** Clerk's reverification prompt was closed by the person: not an error worth showing. */
export function isCancelledByPerson(error: unknown) {
  const code = (error as ClerkErrorLike | null)?.code ?? "";
  return /reverification_cancelled|user_cancelled|action_cancelled/i.test(code);
}

const friendly: Record<string, string> = {
  form_identifier_exists: "That email address is already used by another account.",
  form_param_format_invalid: "Enter a valid email address.",
  form_code_incorrect: "That code is not right. Check it and try again.",
  verification_failed: "That code is not right. Check it and try again.",
  verification_expired: "That code has expired. Send a new one.",
  too_many_requests: "Too many attempts. Wait a minute and try again.",
  form_identification_not_found: "That email address could not be found.",
  session_exists: "You are already signed in.",
  external_account_not_found: "That connected account could not be found.",
};

/** One sentence for an error thrown by a Clerk call; never the raw payload. */
export function clerkErrorMessage(error: unknown, fallback: string) {
  const first = (error as ClerkErrorLike | null)?.errors?.[0];
  const code = first?.code ?? (error as ClerkErrorLike | null)?.code;
  if (code && friendly[code]) return friendly[code];
  // Clerk's own long message is written for people ("You must keep at least one way to sign in"), so it is used when
  // there is no mapped sentence for the code. Anything that looks technical falls back.
  const text = clean(first?.longMessage ?? first?.message);
  if (text && text.length <= 160 && !/[{}\[\]<>]/.test(text)) return text;
  return fallback;
}

/** A connected account can only be disconnected while another way to sign in remains. */
export function canDisconnectAccount({ connectedCount, hasVerifiedEmail }: { connectedCount: number; hasVerifiedEmail: boolean }) {
  return hasVerifiedEmail || connectedCount > 1;
}

export function providerName(provider: string) {
  const key = provider.replace(/^oauth_/, "").toLowerCase();
  const names: Record<string, string> = { google: "Google", discord: "Discord", github: "GitHub", facebook: "Facebook", apple: "Apple", twitter: "X" };
  return names[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
}
