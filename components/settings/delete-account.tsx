"use client";

import { useClerk } from "@clerk/nextjs";
import { useState } from "react";
import { SettingsSection } from "@/components/settings/settings-section";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { inputClass } from "@/components/ui/field";

export function DeleteAccount() {
  const { signOut } = useClerk();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  function close() {
    if (pending) return;
    setOpen(false);
    setConfirmation("");
    setError("");
  }

  async function remove() {
    setPending(true);
    setError("");
    let response: Response;
    try {
      response = await fetch("/api/user/delete", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation }),
      });
    } catch {
      setPending(false);
      setError("Could not reach the server. Check your connection and try again.");
      return;
    }
    const body = (await response.json().catch(() => null)) as { error?: string; ok?: boolean } | null;
    if (!response.ok || !body?.ok) {
      setPending(false);
      setError(body?.error ?? "Deletion did not finish.");
      return;
    }
    // The sign-in account no longer exists, so ending its session can fail on Clerk's side. The account is gone
    // either way: leave through a full page load to the confirmation page instead of showing an error.
    try {
      await signOut({ redirectUrl: "/account-deleted" });
    } catch {
      window.location.href = new URL("/account-deleted", window.location.origin).href;
    }
  }

  return (
    <SettingsSection id="delete" title="Delete account" danger>
      <div className="flex flex-col gap-3 rounded-xl border border-danger/40 p-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm leading-6 text-muted">
          This permanently removes your clips, comments, follows, and sign-in account. It cannot be undone.
        </p>
        <Button variant="dangerSolid" className="shrink-0 self-start sm:self-center" onClick={() => setOpen(true)}>Delete account</Button>
      </div>
      <Dialog
        open={open}
        onClose={close}
        title="Delete your account?"
        description="Your clips, comments, follows and sign-in account will be permanently removed. This cannot be undone."
        footer={
          <>
            <Button variant="ghost" disabled={pending} onClick={close}>Cancel</Button>
            <Button variant="dangerSolid" loading={pending} disabled={confirmation !== "DELETE"} onClick={() => void remove()}>
              {pending ? "Deleting…" : "Delete account"}
            </Button>
          </>
        }
      >
        <label htmlFor="delete-confirmation" className="block text-sm font-medium">Type DELETE to confirm</label>
        <input
          id="delete-confirmation"
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className={`${inputClass} mt-1.5`}
        />
        {error ? <p className="mt-3 text-sm text-danger" role="alert">{error}</p> : null}
      </Dialog>
    </SettingsSection>
  );
}
