import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// A small PNG reader (8-bit RGBA, not interlaced), enough to look at the real pixels of the badge.
function decodeRgba(file: Buffer) {
  assert.equal(file.subarray(1, 4).toString(), "PNG");
  let pos = 8;
  let width = 0;
  let height = 0;
  const data: Buffer[] = [];
  while (pos < file.length) {
    const length = file.readUInt32BE(pos);
    const type = file.subarray(pos + 4, pos + 8).toString();
    const body = file.subarray(pos + 8, pos + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      assert.deepEqual([body[8], body[9], body[12]], [8, 6, 0], "8-bit RGBA, not interlaced");
    }
    if (type === "IDAT") data.push(body);
    pos += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * 4;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x];
      const left = x >= 4 ? out[y * stride + x - 4] : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] : 0;
      const upLeft = x >= 4 && y > 0 ? out[(y - 1) * stride + x - 4] : 0;
      const paeth = () => {
        const p = left + up - upLeft;
        const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
        return pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      };
      const add = [0, left, up, (left + up) >> 1, paeth()][filter];
      out[y * stride + x] = (value + add) & 255;
    }
  }
  return { width, height, pixels: out };
}

test("the push badge is a square, truly transparent, pure white silhouette that fills the badge", () => {
  const { width, height, pixels } = decodeRgba(readFileSync(new URL("../public/push-badge.png", import.meta.url)));
  assert.equal(width, height);
  assert.ok(width >= 72 && width <= 128, "a small square, as Android wants for a status-bar badge");
  let opaque = 0;
  let clear = 0;
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < width * height; i++) {
    const [r, g, b, a] = [pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2], pixels[i * 4 + 3]];
    assert.deepEqual([r, g, b], [255, 255, 255], "every pixel is white; the shape is carried by alpha alone");
    if (a === 0) clear++;
    if (a === 255) opaque++;
    if (a > 0) {
      const x = i % width;
      const y = Math.floor(i / width);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  assert.ok(clear > width * height * 0.5, "the background is really transparent (alpha 0), not a drawn pattern");
  assert.ok(opaque > 200, "the shape is solid");
  // It fills the badge like other apps' badges (Android draws it small), with a thin margin so nothing touches the edge.
  const margin = Math.round(width * 0.03);
  assert.ok(minX >= margin && minY >= margin && width - 1 - maxX >= margin && height - 1 - maxY >= margin, "a little transparent padding on every side");
  assert.ok(maxX - minX + 1 >= width * 0.8, "the logo spans most of the width, so it is not tiny in the status bar");
});

test("pushes use the badge for the status bar and keep the colour logo as the large icon", () => {
  for (const file of ["lib/push-message.ts", "lib/admin/storage-monitor.ts"]) {
    const source = read(file);
    assert.match(source, /icon: "\/logo-mark\.png", badge: "\/push-badge\.png"/, file);
  }
  const worker = read("public/sw.js");
  assert.match(worker, /icon: typeof data\.icon === "string" \? data\.icon : "\/logo-mark\.png"/);
  assert.match(worker, /badge: typeof data\.badge === "string" \? data\.badge : "\/push-badge\.png"/);
});
