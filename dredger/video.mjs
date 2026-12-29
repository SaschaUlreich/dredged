// Finds the videos of a case study. They are only linked; a small still shows them until they play.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import * as cheerio from "cheerio";
import sharp from "sharp";
import "../extension/links.js";
import { getImage, getSize, mayAsk, USER_AGENT } from "./net.mjs";
import { nameOf } from "./parts.mjs";

const { normalize } = globalThis.DredgedLinks;
const run = promisify(execFile);
const LIMIT = 4; // per page
const HEAVIEST = 25 * 1024 * 1024;
const STILL = 640;

export function findVideos(html, base) {
  const $ = cheerio.load(html);
  $("footer,nav,aside,[class*='related' i],[class*='next-project' i],[class*='recommend' i]").remove();
  const videos = new Map();
  const add = (address, node, poster) => {
    const url = normalize(address, base);
    if (!url || !/\.(mp4|webm|m4v)$/i.test(url.pathname)) return;
    url.searchParams.delete("_"); // WordPress numbers its players
    if (videos.has(url.href)) return;
    const { kinds, label } = nameOf($, node, url.href);
    videos.set(url.href, { video: url.href, poster: poster ? normalize(poster, base)?.href : null, kinds, label });
  };
  $("video").each((_, el) => {
    const node = $(el);
    // A video that leads to another page is a teaser for that page.
    const link = normalize(node.closest("a[href]").attr("href") ?? "", base);
    if (node.closest("a[href]").length && link && link.pathname !== new URL(base).pathname) return;
    const files = [node, ...node.find("source").toArray().map((s) => $(s))]
      .map((n) => n.attr("src") || n.attr("data-src") || n.attr("data-lazy-src"))
      .filter(Boolean);
    const file = files.find((f) => /\.mp4/i.test(f)) ?? files[0];
    if (file) add(file, node, node.attr("poster"));
  });
  // Pages built with JavaScript keep the addresses as data.
  if (!videos.size) {
    for (const [raw] of [...html.matchAll(/https?:(?:\\?\/){2}[^"'\s<>\\]+(?:\\?\/[^"'\s<>\\]+)+?\.(?:mp4|webm)/gi)].slice(0, 12)) add(raw.replace(/\\\//g, "/"), $("body"));
  }
  return [...videos.values()];
}

async function stillOf(address) {
  const folder = await mkdtemp(join(tmpdir(), "still-"));
  const file = join(folder, "still.png");
  // The first moment is often black or empty.
  const grab = (second) => run("ffmpeg", ["-v", "error", "-user_agent", USER_AGENT, "-rw_timeout", "15000000", "-ss", String(second), "-i", address, "-frames:v", "1", "-an", "-y", file], { timeout: 40_000 }).then(() => readFile(file));
  try {
    return await grab(1.5).catch(() => grab(0));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

// known: videos of earlier runs by address, so nothing is loaded twice.
export async function readVideos(list, known = new Map()) {
  const good = [];
  for (const { poster, ...entry } of list.slice(0, LIMIT * 2)) {
    if (good.length >= LIMIT) break;
    const old = known.get(entry.video);
    if (old) {
      good.push({ ...entry, image: old.image, width: old.width, height: old.height, bytes: old.bytes });
      continue;
    }
    try {
      mayAsk(entry.video);
      const bytes = await getSize(entry.video);
      if (bytes > HEAVIEST) continue;
      const picture = sharp((poster && (await getImage(poster).catch(() => null))) || (await stillOf(entry.video)));
      const { width, height } = await picture.metadata();
      const ratio = width / height;
      if (ratio > 3 || ratio < 1 / 3) continue;
      const still = await picture.resize({ width: STILL, withoutEnlargement: true }).webp({ quality: 58 }).toBuffer();
      good.push({ ...entry, image: `shots/v-${createHash("sha1").update(entry.video).digest("hex").slice(0, 12)}.webp`, still, width, height, bytes });
    } catch (error) {
      console.log(`      - video ${entry.video}: ${error.message.split("\n")[0].slice(0, 140)}`);
    }
  }
  return good;
}
