"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/ui/toast";
import { copyText } from "@/lib/copy-text";

/** How long "Copied" stays on screen before the chip goes back to the copy icon. */
const COPIED_MS = 2000;

/**
 * A small monospace chip ("Role ID: 257763679") that copies its value in one click. The copy icon turns into a green
 * "Copied" the moment the browser has accepted the text, and back after two seconds. If the browser refuses, a toast
 * says so instead of showing "Copied".
 */
export function CopyChip({ label, value, title, failureMessage }: { label: string; value: string; title: string; failureMessage?: string }) {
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

  return (
    <>
      <button
        type="button"
        onClick={() => void copy()}
        title={title}
        aria-label={`${label} ${value}. ${title}`}
        className="inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-md border bg-hover/40 px-2.5 text-xs text-muted transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-text"
      >
        <span>{label}:</span>
        <span className="font-mono tabular-nums text-foreground">{value}</span>
        {copied ? (
          <span className="inline-flex items-center gap-1 font-medium text-success">
            <Check aria-hidden="true" className="h-3.5 w-3.5" />
            Copied
          </span>
        ) : (
          <Copy aria-hidden="true" className="h-3.5 w-3.5" />
        )}
      </button>
      {/* Screen readers hear the result; the button's own label does not change. */}
      <span role="status" className="sr-only">{copied ? `${label} copied` : ""}</span>
    </>
  );
}
