"use client";

import { useCallback, useState } from "react";
import { EditProfileModal, type EditableProfile } from "@/components/profile/edit-profile-modal";
import { Button } from "@/components/ui/button";

/** "Edit profile" button that opens the Edit profile modal. */
export function EditProfileLauncher({
  initial,
  variant = "secondary",
  fullWidth = true,
  triggerClassName,
}: {
  initial?: EditableProfile | null;
  variant?: "secondary" | "primary";
  fullWidth?: boolean;
  /** Replaces the standard button look (Settings uses its own). */
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      {triggerClassName ? (
        <button type="button" onClick={() => setOpen(true)} className={triggerClassName}>Edit profile</button>
      ) : (
        <Button variant={variant} fullWidth={fullWidth} onClick={() => setOpen(true)}>Edit profile</Button>
      )}
      <EditProfileModal open={open} onClose={close} initial={initial} />
    </>
  );
}
