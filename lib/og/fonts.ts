import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";

type CardFont = { name: string; data: ArrayBuffer; weight: 400 | 600 | 700; style: "normal" };

const files = [
  { weight: 400, file: "geist-sans-latin-400-normal.woff" },
  { weight: 600, file: "geist-sans-latin-600-normal.woff" },
  { weight: 700, file: "geist-sans-latin-700-normal.woff" },
] as const;

let fonts: Promise<CardFont[] | undefined> | null = null;

/**
 * Geist (the site's own typeface, SIL Open Font License, see fonts/OFL.txt) for the share card. The renderer's built-in
 * font only has one weight, so the title could not be bold. Returns undefined when a file cannot be read, and the
 * card then falls back to the built-in font instead of failing.
 */
export function loadCardFonts() {
  fonts ??= Promise.all(
    files.map(async ({ weight, file }) => {
      const buffer = await readFile(path.join(process.cwd(), "lib", "og", "fonts", file));
      const data = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
      return { name: "Geist", data, weight, style: "normal" as const };
    }),
  ).catch(() => undefined);
  return fonts;
}
