"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { seedViewer } from "@/lib/viewer-seed";

type Seed = Parameters<typeof seedViewer>[0];

/** A link to a clip or photo post that tells the viewer what is already on screen, so it can open without a blank frame. */
export function SeededLink({ seed, onClick, ...props }: ComponentProps<typeof Link> & { seed: Seed }) {
  return (
    <Link
      {...props}
      onClick={(event) => {
        seedViewer(seed);
        onClick?.(event);
      }}
    />
  );
}
