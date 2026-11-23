"use client";

import { useRef, useState } from "react";
import { Avatar } from "@/components/ui/avatar";
import { ImageLightbox } from "@/components/ui/image-lightbox";

/**
 * A profile photo that opens full screen when pressed. Without a photo (the initial-letter fallback) there is nothing
 * larger to show, so it stays a plain, non-interactive avatar.
 */
export function AvatarViewer({ src, name, size }: { src?: string | null; name: string; size: number }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!src) return <Avatar src={src} name={name} size={size} />;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`View ${name}'s profile photo`}
        className="shrink-0 cursor-pointer rounded-full transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-text"
      >
        <Avatar src={src} name={name} size={size} />
      </button>
      {open ? (
        <ImageLightbox
          src={src}
          alt={`${name}'s profile photo`}
          round
          onClose={() => {
            setOpen(false);
            // The viewer is removed on close, so hand focus back to the photo that opened it (after the modal has gone).
            setTimeout(() => trigger.current?.focus(), 0);
          }}
        />
      ) : null}
    </>
  );
}
