"use client";

import { RefreshCw } from "lucide-react";
import { useState, useTransition } from "react";
import { refreshStorageUsage } from "@/app/admin/actions";

/** Asks the server to list the bucket again (the server decides whether enough time has passed). */
export function RefreshStorageButton({ label = "Refresh" }: { label?: string }) {
  const [pending, start] = useTransition();
  const [note, setNote] = useState("");
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setNote("");
            const result = await refreshStorageUsage().catch(() => ({ ok: false, message: "Could not refresh." }));
            setNote(result.message ?? "");
          })
        }
        className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted transition-colors hover:bg-hover hover:text-foreground disabled:opacity-60"
      >
        <RefreshCw aria-hidden="true" className={pending ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
        {pending ? "Refreshing…" : label}
      </button>
      <span role="status" className="text-xs text-muted">{note}</span>
    </span>
  );
}
