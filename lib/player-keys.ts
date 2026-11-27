/**
 * The player's single-letter shortcuts, as plain rules so they can be tested without a browser.
 *
 *   K   play / pause
 *   M   mute / unmute
 *   F   full screen / exit full screen
 *
 * A shortcut never fires while the person is typing, with Ctrl, Alt or Cmd held (Ctrl+F is "find", Cmd+M is "minimise"),
 * for a key held down (it would flicker), or while an input method is composing text. Caps Lock is fine: "K" works like "k".
 */
export type PlayerShortcut = "toggle" | "mute" | "fullscreen";

export type KeyInput = {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
};

export function playerShortcut(event: KeyInput): PlayerShortcut | null {
  if (event.defaultPrevented || event.repeat || event.isComposing) return null;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  switch (event.key.toLowerCase()) {
    case "k":
      return "toggle";
    case "m":
      return "mute";
    case "f":
      return "fullscreen";
    default:
      return null;
  }
}

/** Fields where a letter is text, not a shortcut. */
const editable = "input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='textbox'], [role='slider'], [role='combobox']";

export function isEditableTarget(target: EventTarget | null): boolean {
  const node = target as { closest?: (selector: string) => unknown } | null;
  return typeof node?.closest === "function" && Boolean(node.closest(editable));
}
