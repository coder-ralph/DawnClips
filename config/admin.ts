/**
 * The sections of the admin area. Only a section that exists as a working page is listed here: add one when its page is
 * built (a future Users, Clips, Posts, Comments, Reports, Storage or System page). The navigation appears on its own as
 * soon as there is more than one.
 */
export type AdminSection = { href: string; label: string };

export const adminSections: readonly AdminSection[] = [{ href: "/admin", label: "Overview" }];

/** The R2 usage figures are cached for this long; the Refresh button can ask again at most once per cooldown. */
export const R2_USAGE_CACHE_SECONDS = 3600;
export const R2_REFRESH_COOLDOWN_SECONDS = 60;
export const R2_USAGE_TAG = "admin-r2-usage";
