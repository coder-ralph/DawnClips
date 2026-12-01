"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { chipAction } from "@/components/ui/chip-style";
import { useToast } from "@/components/ui/toast";
import { copyText } from "@/lib/copy-text";

/** How long "Copied" stays on screen before the chip goes back to the copy icon. */
const COPIED_MS = 2000;

/**
 * Copies an ID in one click. The copy icon turns into a green "Copied" the moment the browser has accepted the text, and
 * back after two seconds. If the browser refuses, a toast says so instead of showing "Copied".
 *   chip   a small monospace chip with a border ("Game ID: 257763679"), used in Settings
 *   inline plain text that sits in a line of profile details ("Game ID: 257763679") with a small copy icon, no border
 */
export function CopyChip({
  label,
  value,
  title,
  failureMessage,
  variant = "chip",
}: {
  label: string;
  value: string;
  title: string;
  failureMessage?: string;
  variant?: "chip" | "inline";
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  async function copy() {
    const ok = await copyText(value);
    if (!ok) {
      toast(failureMessage ?? `Could not copy the ${label}`, "error");
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  }

  const feedback = copied ? (
    <span className="inline-flex items-center gap-1 font-medium text-success">
      <Check aria-hidden="true" className="h-3.5 w-3.5" />
      Copied
    </span>
  ) : (
    <Copy aria-hidden="true" className={variant === "inline" ? "h-3 w-3" : "h-3.5 w-3.5"} />
  );
  // Screen readers hear the result; the button's own label does not change.
  const status = (
    <span role="status" className="sr-only">
      {copied ? `${label} copied` : ""}
    </span>
  );

  if (variant === "inline") {
    return (
      <>
        <span className="inline-flex items-center gap-1">
          <span>
            {label}: <span className="tabular-nums text-foreground">{value}</span>
          </span>
          <button
            type="button"
            onClick={() => void copy()}
            title={title}
            aria-label={`${label} ${value}. ${title}`}
            className="-my-1 inline-flex h-6 cursor-pointer items-center justify-center gap-1 rounded-md px-1 text-xs text-muted transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-text"
          >
            {feedback}
          </button>
        </span>
        {status}
      </>
    );
  }

  return (
    <>
      <button type="button" onClick={() => void copy()} title={title} aria-label={`${label} ${value}. ${title}`} className={chipAction}>
        <span>{label}:</span>
        <span className="font-mono tabular-nums text-foreground">{value}</span>
        {feedback}
      </button>
      {status}
    </>
  );
}
