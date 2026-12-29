// Finds the single images of a project and names what they show, without AI:
// from caption, alt text, file name and the heading above, matched with data/kinds.json.
import { readFileSync } from "node:fs";
import * as cheerio from "cheerio";
import sharp from "sharp";
import "../extension/links.js";
import { getImageHead } from "./net.mjs";

const { normalize } = globalThis.DredgedLinks;
const { kinds } = JSON.parse(readFileSync(new URL("../data/kinds.json", import.meta.url), "utf8"));
const MAX_PARTS = 14;
const JUNK = /favicon|avatar|author|sprite|placeholder|pixel|spinner|gravatar|google|facebook|whatsapp|paypal|\/team\/|\/flags?\//i;

const fold = (text) => (text ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").toLowerCase();
const words = (text) => fold(text).split(/[^a-z0-9]+/).filter((w) => w && !/^\d+$/.test(w));

// "07_WilliElbe-businessCards-1024x683.jpg" -> will i elbe business cards
function fileWords(url) {
  let name = url.split(/[?#]/)[0].split("/").pop() ?? "";
  try {
    name = decodeURIComponent(name);
  } catch { /* keep it encoded */ }
  // "Mobile" and "desktop" in a file name are crops, a "poster image" is the still of a video.
  if (/poster[\W_]*(image|frame)|\d[\W_]\d+[\W_]*poster|video|thumb/i.test(name)) return [];
  return words(
    name
      .replace(/mobile|desktop|tablet|hero/gi, " ") // "hero" is just the first image of an article
      .replace(/\.[a-z0-9]{2,5}$/i, "")
      .replace(/-?\d+x\d+/g, " ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/(\d)([a-zA-Z])/g, "$1 $2")
      .replace(/([a-zA-Z])(\d)/g, "$1 $2"),
  );
}

export const imageKey = (url) => (/[?&]url=/.test(url) ? url : url.split("?")[0]).replace(/-\d+x\d+(?=\.\w+$)/, "").replace(/-scaled(?=\.\w+$)/, "");

// The biggest version an <img> or <source> offers.
export function bestSource(node, base) {
  const srcset = node.attr("srcset") || node.attr("data-srcset") || node.attr("data-lazy-srcset");
  const largest = srcset
    ?.split(/,\s+/)
    .map((part) => part.trim().split(/\s+/))
    .sort((a, b) => parseFloat(b[1] || 0) - parseFloat(a[1] || 0))[0]?.[0];
  const src = [largest, node.attr("data-src"), node.attr("data-lazy-src"), node.attr("src")].find((s) => s && !s.startsWith("data:"));
  return src ? normalize(src, base)?.href ?? null : null;
}

// Many sites offer smaller versions of their images. The feed shows those, they load much faster.
const CARD = 640;
export function smallVersions($, base) {
  const small = new Map();
  $("img,source").each((_, el) => {
    const node = $(el);
    const offers = (node.attr("srcset") || node.attr("data-srcset") || node.attr("data-lazy-srcset") || "")
      .split(/,\s+/)
      .map((part) => part.trim().split(/\s+/))
      .filter(([src, size]) => src && !src.startsWith("data:") && /^\d+w$/.test(size ?? ""))
      .map(([src, size]) => ({ src, width: parseInt(size, 10) }))
      .sort((a, b) => a.width - b.width);
    if (offers.length < 2) return;
    const pick = offers.find((offer) => offer.width >= CARD) ?? offers.at(-1);
    const url = normalize(pick.src, base)?.href;
    const big = normalize(offers.at(-1).src, base)?.href;
    if (url && big && !small.has(imageKey(big))) small.set(imageKey(big), url);
  });
  return small;
}

export function kindsIn(list) {
  const text = ` ${list.join(" ")} `;
  const found = kinds.filter((kind) => kind.words.some((word) => text.includes(` ${word} `)));
  const strong = found.filter((kind) => !kind.weak);
  if (!strong.length && list.length > 8) return kindsIn(list.slice(0, 8)); // only what the sentence starts with
  // "Logo on a business card" is a business card.
  return (strong.length ? strong : found).slice(0, 2).map((kind) => kind.id);
}

function headingAbove($, node) {
  let current = node;
  for (let level = 0; level < 4; level++) {
    const heading = current.prevAll("h2,h3,h4").first();
    if (heading.length) {
      const text = heading.text().replace(/\s+/g, " ").trim();
      return text.length <= 90 ? text : "";
    }
    current = current.parent();
    if (!current.length || current.is("main,article,body")) break;
  }
  return "";
}

// Words that nearly every image of the page carries describe the project, not the image.
function withoutCommon(images, field) {
  if (images.length < 4) return;
  const count = new Map();
  for (const image of images) for (const word of new Set(image[field])) count.set(word, (count.get(word) ?? 0) + 1);
  for (const image of images) image[field] = image[field].filter((word) => count.get(word) < images.length * 0.6);
}

export function findParts(html, base) {
  const $ = cheerio.load(html);
  $("header,footer,nav,aside,[class*='related' i],[class*='next-project' i],[class*='recommend' i]").remove();
  const root = $("article").length === 1 ? $("article") : $("main").length ? $("main").first() : $("body");
  const images = new Map();

  root.find("img").each((_, el) => {
    const node = $(el);
    const picture = node.parent("picture").find("source").first();
    const src = bestSource(node, base) || (picture.length ? bestSource(picture, base) : null);
    if (!src || /\.svg(\?|$)/i.test(src) || JUNK.test(src)) return;
    // An image that leads to another page is a teaser for that page.
    const target = normalize(node.closest("a[href]").attr("href") ?? "", base);
    if (target && node.closest("a[href]").length && !/\.(jpe?g|png|webp|avif|gif)$/i.test(target.pathname) && target.pathname !== new URL(base).pathname) return;
    const id = imageKey(src);
    if (images.has(id)) return;
    const caption = node.closest("figure").find("figcaption").first().text().replace(/\s+/g, " ").trim();
    const alt = (node.attr("alt") || node.attr("title") || "").replace(/\s+/g, " ").trim();
    images.set(id, { src, label: caption || alt, above: headingAbove($, node), caption: words(caption), alt: words(alt), file: fileWords(src), heading: words(headingAbove($, node)) });
  });

  // Galleries built with JavaScript keep their addresses in the page as JSON.
  if (images.size < 3) {
    const host = [...html.matchAll(/https?:(?:\\?\/){2}[^"'\s<>\\]+(?:\\?\/[^"'\s<>\\]+)+?\.(?:jpe?g|png|webp|avif)/gi)];
    for (const [raw] of host.slice(0, 400)) {
      const src = normalize(raw.replace(/\\\//g, "/"), base)?.href;
      if (!src || JUNK.test(src) || images.has(imageKey(src))) continue;
      images.set(imageKey(src), { src, label: "", caption: [], alt: [], file: fileWords(src), heading: [] });
    }
  }

  const all = [...images.values()];
  for (const field of ["alt", "file", "caption"]) withoutCommon(all, field);
  return all.flatMap(({ src, label, above, caption, alt, file, heading }, at) => {
    // The first place that names a kind wins; a heading is the weakest hint.
    for (const list of [caption, file, alt, heading]) {
      const ids = kindsIn(list);
      if (ids.length) return [{ at, image: src, kinds: ids, label: (label || above || "").slice(0, 160) }];
    }
    return [{ at, image: src, kinds: [], label: (label || above || "").slice(0, 160) }];
  }).sort((a, b) => (b.kinds.length > 0) - (a.kinds.length > 0)); // named ones first, if a page has too many
}

// The name of any other element of a page, such as a video.
export function nameOf($, node, file) {
  const caption = node.closest("figure").find("figcaption").first().text().replace(/\s+/g, " ").trim();
  const above = headingAbove($, node);
  for (const list of [words(caption), fileWords(file), words(above)]) {
    const kinds = kindsIn(list);
    if (kinds.length) return { kinds, label: (caption || above).slice(0, 160) };
  }
  return { kinds: [], label: (caption || above).slice(0, 160) };
}

// Moving GIF, WebP and AVIF files say so at their beginning.
export function isAnimated(head) {
  const start = head.toString("latin1", 0, 32);
  if (start.startsWith("GIF")) return head.includes("NETSCAPE2.0");
  if (start.startsWith("RIFF") && start.slice(8, 16) === "WEBPVP8X") return Boolean(head[20] & 2);
  return start.slice(4, 12) === "ftypavis";
}

export async function measureParts(parts, cover, limit = MAX_PARTS) {
  // The cover is already in the feed, it only comes again if its name is known.
  const wanted = parts.filter((part) => part.kinds.length || !cover || imageKey(cover) !== imageKey(part.image));
  const good = [];
  for (let at = 0; at < wanted.length && good.length < limit; at += 4) {
    const batch = await Promise.all(wanted.slice(at, at + 4).map(async (part) => {
      try {
        const head = await getImageHead(part.image);
        const { width, height } = await sharp(head).metadata();
        const ratio = width / height;
        return width >= (part.kinds.length || isAnimated(head) ? 480 : 700) && ratio < 3 && ratio > 1 / 3 ? { ...part, width, height, ...(isAnimated(head) && { motion: true }) } : null;
      } catch {
        return null; // not reachable or not an image
      }
    }));
    good.push(...batch.filter(Boolean));
  }
  // Back into the order of the page.
  return good.slice(0, limit).sort((a, b) => a.at - b.at).map(({ at, ...part }) => part);
}
