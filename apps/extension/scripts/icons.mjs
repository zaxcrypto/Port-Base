import { mkdirSync, writeFileSync } from "node:fs";
import { encodePng } from "./png.mjs";

/**
 * Renders Fazer's icon, the white F on a cobalt tile, as the extension's icons and the website's
 * favicon.ico, so the toolbar and the browser tab match. The F is a polygon, so it's drawn here with
 * no image library: every pixel is sampled on a grid and kept where it falls inside the shape.
 * Run with `node scripts/icons.mjs`; the files are committed.
 */

// The flat mark, and its heavier version made for 16 to 32 px (apps/web/src/components/wordmark.tsx has the flat one).
const MARK =
  "M205.802 836.233 L438.256 620.612 L659.488 574.923 L478.334 550.876 L476.731 548.471 L699.566 522.02 L824.611 418.618 L459.097 475.529 L353.29 615.803 L274.737 711.189 L288.363 683.134 L338.06 598.97 L404.59 493.965 L451.883 425.03 L804.571 349.683 L921.6 256.701 L402.186 272.733 L133.661 194.179 L102.4 187.767 L301.188 366.516 L499.977 345.675 L548.872 343.27 L322.831 406.594Z";
const SMALL_MARK =
  "M162.946 907.898 L431.517 674.665 L684.571 616.03 L683.434 586.041 L598.208 572.997 L750.669 554.899 L877.396 422.614 L865.795 400.143 L438.007 463.174 L417.091 490.904 L436.067 503.126 L282.371 736.602 L259.026 765.022 L216.678 730.236 L238.35 703.852 L389.992 473.45 L413.934 488.87 L450.59 435.439 L879.367 343.836 L993.28 228.806 L984.142 207.25 L381.335 214.236 L45.878 116.102 L34.796 122.812 L30.72 148.912 L248.348 366.54 L351.705 355.97 L268.232 380.976 L265.898 383.432 L140.735 894.342Z";

/** The cobalt tile, a touch lighter at the top. */
const TOP = [0x3f, 0x67, 0xff];
const BOTTOM = [0x2a, 0x50, 0xee];

/** Chrome's guidance: the 128px icon is 96px of artwork in 16px of padding; small icons fill more. */
const PADDING = { 16: 0, 32: 1, 48: 3, 128: 16 };
const SAMPLES = 6; // per axis, for smooth edges

const points = (d) => [...d.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])]);

/** Even-odd: inside when a ray to the right crosses the outline an odd number of times. */
function inside(poly, x, y) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function insideTile(x, y, x0, size, radius) {
  const x1 = x0 + size;
  const cx = Math.min(Math.max(x, x0 + radius), x1 - radius);
  const cy = Math.min(Math.max(y, x0 + radius), x1 - radius);
  return Math.hypot(x - cx, y - cy) <= radius && x >= x0 && x <= x1 && y >= x0 && y <= x1;
}

function renderIcon(size) {
  const pad = PADDING[size];
  const tile = size - 2 * pad;
  const radius = tile * 0.24;
  // Small sizes get the heavier mark, which keeps its gap open at 16 px.
  const poly = points(size <= 32 ? SMALL_MARK : MARK);
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  // The mark spans 70% of the tile's width, centered.
  const scale = (tile * 0.7) / (maxX - minX);
  const ox = pad + (tile - (maxX - minX) * scale) / 2 - minX * scale;
  const oy = pad + (tile - (maxY - minY) * scale) / 2 - minY * scale;

  const out = new Uint8Array(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let covered = 0;
      let white = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const x = px + (sx + 0.5) / SAMPLES;
          const y = py + (sy + 0.5) / SAMPLES;
          if (!insideTile(x, y, pad, tile, radius)) continue;
          covered++;
          if (inside(poly, (x - ox) / scale, (y - oy) / scale)) white++;
        }
      }
      if (covered === 0) continue;
      const t = (py + 0.5 - pad) / tile;
      const blue = TOP.map((c, k) => c + (BOTTOM[k] - c) * Math.min(1, Math.max(0, t)));
      const w = white / covered;
      const i = (py * size + px) * 4;
      out[i] = Math.round(blue[0] + (255 - blue[0]) * w);
      out[i + 1] = Math.round(blue[1] + (255 - blue[1]) * w);
      out[i + 2] = Math.round(blue[2] + (255 - blue[2]) * w);
      out[i + 3] = Math.round((255 * covered) / (SAMPLES * SAMPLES));
    }
  }
  return encodePng(size, size, out);
}

/** An ICO file holding PNG images, which every current browser reads. */
function encodeIco(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(([size, png], i) => {
    const e = 6 + 16 * i;
    header[e] = size >= 256 ? 0 : size;
    header[e + 1] = size >= 256 ? 0 : size;
    header.writeUInt16LE(1, e + 4); // colour planes
    header.writeUInt16LE(32, e + 6); // bits per pixel
    header.writeUInt32LE(png.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...pngs.map(([, png]) => png)]);
}

const dir = new URL("../public/icons/", import.meta.url);
mkdirSync(dir, { recursive: true });
const icons = Object.fromEntries([16, 32, 48, 128].map((size) => [size, renderIcon(size)]));
for (const [size, png] of Object.entries(icons)) writeFileSync(new URL(`icon-${size}.png`, dir), png);
writeFileSync(new URL("../../web/src/app/favicon.ico", import.meta.url), encodeIco([16, 32, 48].map((size) => [size, icons[size]])));
console.log("Wrote public/icons/icon-{16,32,48,128}.png and the website's favicon.ico");
