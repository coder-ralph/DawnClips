"use client";

import { useEffect, useRef, useState, type ImgHTMLAttributes } from "react";
import { MediaSpinner } from "@/components/ui/media-spinner";
import { useDelayedFlag } from "@/lib/use-delayed";
import { cn } from "@/lib/utils";

/**
 * A picture that shows a spinner only if it is slow: nothing while it loads quickly, a spinner once half a second has
 * passed and the image is on screen but not here yet. A lazy picture far below the fold is not "slow", so the wait only
 * counts once it is near the screen.
 */
export function LoadingImage({
  alt,
  className,
  onLoad,
  onError,
  spinnerLabel = "Loading photo",
  ...props
}: ImgHTMLAttributes<HTMLImageElement> & { alt: string; spinnerLabel?: string }) {
  const ref = useRef<HTMLImageElement>(null);
  const frame = useRef<HTMLSpanElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [near, setNear] = useState(props.loading !== "lazy");

  useEffect(() => {
    const node = frame.current;
    if (near || !node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [near]);

  const slow = useDelayedFlag(near && !loaded, undefined, () => !ref.current?.complete);
  return (
    <span ref={frame} className="relative block h-full w-full">
      {/* eslint-disable-next-line @next/next/no-img-element -- signed R2 URLs are per viewer and expire */}
      <img
        {...props}
        ref={ref}
        alt={alt}
        className={cn(className)}
        onLoad={(event) => {
          setLoaded(true);
          onLoad?.(event);
        }}
        onError={(event) => {
          setLoaded(true);
          onError?.(event);
        }}
      />
      {slow ? <MediaSpinner label={spinnerLabel} /> : null}
    </span>
  );
}
