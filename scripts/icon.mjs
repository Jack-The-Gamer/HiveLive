// HiveLive's app icon (the shapes of apps/web/public/favicon.svg: an amber hexagon with a dark play triangle),
// drawn without any image library: anti-aliased polygons → PNG → a Windows .ico holding several sizes.
//   node scripts/icon.mjs out.ico     (scripts/package.mjs uses writeIco directly)
//   node scripts/icon.mjs out.ico apps/server/assets/hivelive.ico   (also the BMP icon the tray loads)
import { writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

/** The favicon's shapes in its 32×32 viewBox, drawn in order. */
const SHAPES = [
  { color: [0xfb, 0xbf, 0x24], points: [[16, 2], [28.1, 9], [28.1, 23], [16, 30], [3.9, 23], [3.9, 9]] },
  { color: [0x18, 0x18, 0x1b], points: [[13, 11], [21, 16], [13, 21]] },
];

function inside(x, y, points) {
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** RGBA pixels at size×size, 4×4 samples per pixel. */
function render(size) {
  const px = Buffer.alloc(size * size * 4);
  const n = 4;
  const scale = 32 / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const ux = (x + (sx + 0.5) / n) * scale;
          const uy = (y + (sy + 0.5) / n) * scale;
          // Topmost shape wins.
          const shape = [...SHAPES].reverse().find((s) => inside(ux, uy, s.points));
          if (!shape) continue;
          r += shape.color[0];
          g += shape.color[1];
          b += shape.color[2];
          a++;
        }
      }
      const i = (y * size + x) * 4;
      if (a) {
        px[i] = Math.round(r / a);
        px[i + 1] = Math.round(g / a);
        px[i + 2] = Math.round(b / a);
        px[i + 3] = Math.round((a / (n * n)) * 255);
      }
    }
  }
  return px;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function png(size) {
  const px = render(size);
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * A .ico of 32-bit BMP images. Windows Forms (the tray icon) cannot load the PNG images writeIco uses;
 * Explorer and the installers can, and those stay PNG so the large sizes stay small.
 */
export function bmpIco(sizes = [16, 32, 48]) {
  const images = sizes.map((size) => {
    const px = render(size);
    const header = Buffer.alloc(40);
    header.writeUInt32LE(40, 0);
    header.writeInt32LE(size, 4);
    header.writeInt32LE(size * 2, 8); // XOR bitmap plus the AND mask
    header.writeUInt16LE(1, 12);
    header.writeUInt16LE(32, 14);
    const xor = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const s = ((size - 1 - y) * size + x) * 4;
        const d = (y * size + x) * 4;
        xor[d] = px[s + 2];
        xor[d + 1] = px[s + 1];
        xor[d + 2] = px[s];
        xor[d + 3] = px[s + 3];
      }
    }
    const row = Math.ceil(size / 32) * 4;
    return Buffer.concat([header, xor, Buffer.alloc(row * size)]);
  });
  return icoFile(sizes, images);
}

function icoFile(sizes, images) {
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, i) => {
    const e = 6 + 16 * i;
    header[e] = size >= 256 ? 0 : size;
    header[e + 1] = size >= 256 ? 0 : size;
    header.writeUInt16LE(1, e + 4); // planes
    header.writeUInt16LE(32, e + 6); // bits per pixel
    header.writeUInt32LE(images[i].length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += images[i].length;
  });
  return Buffer.concat([header, ...images]);
}

/** A .ico with PNG images at the usual sizes (PNG entries work in Windows Vista and later). */
export function writeIco(path, sizes = [16, 32, 48, 256]) {
  writeFileSync(path, icoFile(sizes, sizes.map(png)));
}

export function writeBmpIco(path, sizes = [16, 32, 48]) {
  writeFileSync(path, bmpIco(sizes));
}

/** A macOS .icns with PNG images (ic07–ic10: 128, 256, 512 and 1024 px, the last for 512@2x). */
export function writeIcns(path) {
  const entries = [
    ["ic07", 128],
    ["ic08", 256],
    ["ic09", 512],
    ["ic10", 1024],
  ].map(([type, size]) => {
    const data = png(size);
    const head = Buffer.alloc(8);
    head.write(type, 0, "ascii");
    head.writeUInt32BE(8 + data.length, 4);
    return Buffer.concat([head, data]);
  });
  const header = Buffer.alloc(8);
  header.write("icns", 0, "ascii");
  header.writeUInt32BE(8 + entries.reduce((n, e) => n + e.length, 0), 4);
  writeFileSync(path, Buffer.concat([header, ...entries]));
}

if (import.meta.url ===`file://${process.argv[1]?.replace(/\\/g, "/").replace(/^(?=[A-Za-z]:)/, "/")}`) {
  writeIco(process.argv[2] ?? "hivelive.ico");
  if (process.argv[3]) writeBmpIco(process.argv[3]);
}
