// What an image looks like, in 121 numbers: colours, brightness, where they sit and
// which way the edges run. The dredger measures it, the page compares it. No AI.
export const COLOURS = ["black", "dark-grey", "grey", "white", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "brown", "beige"];
export const STATS = ["light", "contrast", "chroma", "vivid", "busy"];
export const GRID = 4; // colour of 4 × 4 fields
export const CELLS = 3; // edges of 3 × 3 fields
export const TURNS = 6; // in 6 directions
const A = COLOURS.length;
const B = A + STATS.length;
const C = B + GRID * GRID * 3;
export const LENGTH = C + CELLS * CELLS * TURNS;

const cache = new Map();
export function decode(text) {
  if (!text) return null;
  if (!cache.has(text)) {
    const look = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    cache.set(text, look.length === LENGTH ? look : null);
  }
  return cache.get(text);
}

// Every number between 0 and 1, by name. data/looks.json describes its words with them.
export function measures(look) {
  const all = Object.fromEntries([...COLOURS, ...STATS].map((name, index) => [name, look[index] / 255]));
  all.warm = all.red + all.orange + all.yellow + all.pink * 0.5 + all.brown + all.beige * 0.5;
  all.cool = all.teal + all.blue + all.purple * 0.5 + all.green * 0.5;
  all.neutral = all.black + all["dark-grey"] + all.grey + all.white;
  return all;
}

// 0 is the same picture, 1 has nothing in common.
export function distance(a, b) {
  let colour = 0;
  for (let i = 0; i < A; i++) colour += Math.abs(a[i] - b[i]);
  let place = 0;
  for (let i = B; i < C; i++) place += (a[i] - b[i]) ** 2;
  let dot = 0, na = 0, nb = 0;
  for (let i = C; i < LENGTH; i++) {
    dot += a[i] * b[i];
    na += a[i] ** 2;
    nb += b[i] ** 2;
  }
  const form = na && nb ? 1 - dot / Math.sqrt(na * nb) : na || nb ? 1 : 0;
  const busy = Math.abs(a[A + 4] - b[A + 4]) / 255;
  return 0.38 * (colour / 510) + 0.27 * Math.min(1, (Math.sqrt(place / (C - B)) / 255) * 2.5) + 0.25 * Math.min(1, form * 1.6) + 0.1 * busy;
}
