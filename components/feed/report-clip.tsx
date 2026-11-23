"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { SelectMenu } from "@/components/ui/select-menu";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/lib/api-client";

const reasons = [
  ["spam", "Spam"],
  ["harassment", "Harassment"],
  ["hate", "Hate"],
  ["violence", "Violence"],
  ["sexual", "Sexual content"],
  ["copyright", "Copyright"],
  ["other", "Other"],
] as const;

export function ReportDialog({
  open,
  onClose,
  targetId,
  targetType,
  noun,
}: {
  open: boolean;
  onClose: () => void;
  targetId: string;
  targetType: "clip" | "comment";
  /** What the person calls it in the title ("post" for a photo post); defaults to the target type. */
  noun?: string;
}) {
  const toast = useToast();
  const reasonId = useId();
  const reasonLabelId = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(formData: FormData) {
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetId,
          targetType,
          reason: formData.get("reason"),
          description: formData.get("description"),
        }),
      });
      if (!response.ok) {
        setError(await apiErrorMessage(response, "Could not submit the report."));
        return;
      }
      toast("Report sent. Thanks for helping keep DawnClips safe.");
      onClose();
    } catch {
      setError("Could not submit the report. Check your connection.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title={`Report this ${noun ?? targetType}`} description="Tell us what is wrong. Reports are reviewed by moderators.">
      <form action={submit} className="space-y-4">
        <div>
          <label id={reasonLabelId} htmlFor={reasonId} className="block text-sm font-medium text-foreground">Reason</label>
          <div className="mt-1.5">
            <SelectMenu id={reasonId} labelledBy={reasonLabelId} name="reason" defaultValue="spam" options={reasons.map(([value, label]) => ({ value, label }))} />
          </div>
        </div>
        <Field label="Details (optional)">
          <textarea name="description" maxLength={1000} rows={3} className={inputClass} />
        </Field>
        {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={pending}>{pending ? "Sending…" : "Submit report"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
