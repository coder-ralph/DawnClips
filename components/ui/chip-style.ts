/**
 * One look for the small ID chips (Game ID, Zone ID) and the chip-styled "View profile" link, so they match on the
 * profile page and in Settings. Plain strings, so server and client components can both use them.
 */
const surface = "border bg-hover/40";
const interactive = "transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-text";

/** A read-only chip, for example "Zone ID: Not set". */
export const chipStatic = `inline-flex h-7 max-w-full items-center gap-1.5 rounded-md px-2.5 text-xs text-muted ${surface}`;

/** A chip that does something when pressed, for example copying the Game ID. */
export const chipAction = `${chipStatic} cursor-pointer hover:text-foreground ${interactive}`;

/** The same surface at button size, for "View profile". */
export const chipLink = `inline-flex h-10 select-none items-center justify-center whitespace-nowrap rounded-lg px-4 text-sm font-medium text-foreground ${surface} ${interactive}`;
