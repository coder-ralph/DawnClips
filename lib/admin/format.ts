/**
 * Number formatting and allowance maths for the admin dashboard. Pure.
 *
 * Sizes use decimal units (1 GB = 1 000 000 000 bytes), the way storage services quote them. Cloudflare's pricing page
 * does not spell out which one R2 uses, so the percentage is an estimate either way (see `usedShare`).
 */
const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1000) return `${Math.round(bytes)} B`;
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value.toFixed(2)} ${UNITS[unit]}`;
}

export function formatCount(value: number): string {
  return Number.isFinite(value) ? Math.trunc(value).toLocaleString("en-US") : "—";
}

export const DEFAULT_ALLOWANCE_GB = 10;

/** The free allowance in bytes from `R2_FREE_ALLOWANCE_GB`. A missing or unusable value falls back to the default. */
export function allowanceBytes(value: string | undefined | null): number {
  const parsed = Number(value);
  const gb = value && Number.isFinite(parsed) && parsed > 0 && parsed <= 100_000 ? parsed : DEFAULT_ALLOWANCE_GB;
  return Math.round(gb * 1_000_000_000);
}

export function formatAllowance(bytes: number): string {
  const gb = bytes / 1_000_000_000;
  return `${Number.isInteger(gb) ? gb : gb.toFixed(2)} GB`;
}

export type AllowanceLevel = "within" | "approaching" | "over";

/**
 * How much of the allowance the current storage uses. Cloudflare bills the average of each day's peak over the billing
 * period, so today's size is only an estimate of it: this is "how big is it now", not "how much is billed".
 */
export function usedShare(usedBytes: number, allowance: number) {
  const ratio = allowance > 0 ? usedBytes / allowance : 0;
  const percent = ratio * 100;
  const level: AllowanceLevel = ratio >= 1 ? "over" : ratio >= 0.8 ? "approaching" : "within";
  return {
    percent,
    /** For the label: one decimal, and never "0.0%" for something that is stored. */
    label: percent > 0 && percent < 0.1 ? "<0.1%" : `${percent.toFixed(1)}%`,
    /** For the bar: 0 to 100, with a sliver for anything stored so it stays visible. */
    barPercent: usedBytes > 0 ? Math.min(100, Math.max(1, percent)) : 0,
    remainingBytes: Math.max(0, allowance - usedBytes),
    level,
  };
}
