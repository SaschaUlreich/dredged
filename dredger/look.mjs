// Measures what an image looks like. The meaning of the numbers is described in look.js.
import sharp from "sharp";
import { CELLS, COLOURS, GRID, LENGTH, TURNS } from "../look.js";

const SIZE = 64;
const linear = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

// OKLab: distances in it match what the eye sees.
function oklab(r, g, b) {
  [r, g, b] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function colour(l, chroma, hue) {
  if (l < 0.2) return "black";
  if (hue > 40 && hue < 110 && l > 0.75 && chroma > 0.02 && chroma < 0.075) return "beige";
  if (chroma < 0.04) return l < 0.32 ? "black" : l < 0.55 ? "dark-grey" : l < 0.9 ? "grey" : "white";
  if (hue > 25 && hue < 95 && l < 0.58 && chroma < 0.13) return "brown";
  if (hue < 12 || hue >= 332) return "pink";
  if (hue < 42) return l > 0.74 ? "pink" : "red";
  if (hue < 80) return "orange";
  if (hue < 118) return "yellow";
  if (hue < 168) return "green";
  if (hue < 225) return "teal";
  if (hue < 285) return "blue";
  return "purple";
}

export async function measure(buffer) {
  const data = await sharp(buffer).flatten({ background: "#ffffff" }).resize(SIZE, SIZE, { fit: "fill" }).toColourspace("srgb").removeAlpha().raw().toBuffer();
  const channels = data.length / (SIZE * SIZE); // grey images have one
  const count = SIZE * SIZE;
  const shares = Object.fromEntries(COLOURS.map((name) => [name, 0]));
  const light = new Float32Array(count);
  const fields = new Float32Array(GRID * GRID * 3);
  let sum = 0, squares = 0, chromas = 0, vivid = 0;

  for (let i = 0; i < count; i++) {
    const [r, g, b] = channels < 3 ? Array(3).fill(data[i * channels]) : data.subarray(i * channels, i * channels + 3);
    const [l, a, bb] = oklab(r, g, b);
    const chroma = Math.hypot(a, bb);
    shares[colour(l, chroma, ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360)]++;
    light[i] = l;
    sum += l;
    squares += l * l;
    chromas += chroma;
    if (chroma > 0.14) vivid++;
    const field = (Math.floor((Math.floor(i / SIZE) * GRID) / SIZE) * GRID + Math.floor(((i % SIZE) * GRID) / SIZE)) * 3;
    fields[field] += l;
    fields[field + 1] += a;
    fields[field + 2] += bb;
  }

  const edges = new Float32Array(CELLS * CELLS * TURNS);
  let busy = 0;
  for (let y = 1; y < SIZE - 1; y++) {
    for (let x = 1; x < SIZE - 1; x++) {
      const at = (dx, dy) => light[(y + dy) * SIZE + x + dx];
      const gx = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1);
      const gy = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1);
      const strength = Math.hypot(gx, gy);
      if (strength < 0.12) continue;
      busy++;
      const turn = Math.floor((((Math.atan2(gy, gx) + Math.PI) % Math.PI) / Math.PI) * TURNS) % TURNS;
      edges[(Math.floor((y * CELLS) / SIZE) * CELLS + Math.floor((x * CELLS) / SIZE)) * TURNS + turn] += strength;
    }
  }

  const mean = sum / count;
  const perField = count / (GRID * GRID);
  const strongest = Math.max(...edges, 1e-6);
  const numbers = [
    ...COLOURS.map((name) => shares[name] / count),
    mean,
    Math.sqrt(Math.max(0, squares / count - mean * mean)) * 2,
    (chromas / count) * 4,
    vivid / count,
    busy / (SIZE - 2) ** 2,
    ...[...fields].map((v, i) => (i % 3 ? v / perField / 0.6 + 0.5 : v / perField)),
    ...[...edges].map((v) => v / strongest),
  ];
  if (numbers.length !== LENGTH) throw new Error("look.js and look.mjs do not match");
  return Buffer.from(numbers.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255))).toString("base64");
}
