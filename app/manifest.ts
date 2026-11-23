import type { MetadataRoute } from "next";
import { siteConfig } from "@/config/site";

/**
 * Lets DawnClips be added to the home screen and run in its own window. On iPhone and iPad, browser notifications only
 * work for a site added to the home screen (iOS 16.4 or later), so this is what makes them available there.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: siteConfig.name,
    short_name: siteConfig.name,
    description: siteConfig.description,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#101010",
    theme_color: "#101010",
    icons: [
      { src: "/logo-mark.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/logo.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
