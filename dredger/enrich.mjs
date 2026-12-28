// Completes an entry with title, short text, date and a cover image.
import * as cheerio from "cheerio";
import sharp from "sharp";
import "../extension/links.js";
import { getImage, getText } from "./net.mjs";
import { screenshot } from "./browser.mjs";

const { normalize } = globalThis.DredgedLinks;
const TEXT_LIMIT = 280;
const NOT_A_COVER = /logo|icon|avatar|badge|sprite|placeholder|pixel|spinner|author|portrait|\/team\//i;
const siteImages = new Map();

export function shorten(text, limit = TEXT_LIMIT) {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const sentence = cut.search(/[.!?](?=[^.!?]*$)/);
  return sentence > limit * 0.5 ? cut.slice(0, sentence + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

const sameImage = (url) => url.split("?")[0];

const metaImage = ($, base) => {
  const src = $('meta[property="og:image"],meta[property="og:image:url"],meta[name="og:image"],meta[name="twitter:image"]').first().attr("content");
  return src ? normalize(src, base)?.href ?? null : null;
};

// The share image of the homepage: pages that repeat it have no image of their own.
async function siteImage(url) {
  const { origin } = new URL(url);
  if (!siteImages.has(origin)) {
    siteImages.set(origin, getText(origin).then((home) => metaImage(cheerio.load(home.text), home.url)).catch(() => null));
  }
  return siteImages.get(origin);
}

function bodyImages($, base) {
  $("header,footer,nav,aside,noscript").remove();
  const root = $("article").length === 1 ? $("article") : $("main").length ? $("main").first() : $("body");
  const urls = [];
  root.find("img,source").each((_, el) => {
    const node = $(el);
    if (el.tagName === "source" && !node.parent("picture").length) return;
    const srcset = node.attr("srcset") || node.attr("data-srcset");
    const largest = srcset
      ?.split(/,\s+/)
      .map((part) => part.trim().split(/\s+/))
      .sort((a, b) => parseFloat(b[1] || 0) - parseFloat(a[1] || 0))[0]?.[0];
    const src = largest || node.attr("data-src") || node.attr("src");
    if (!src || src.startsWith("data:")) return;
    const hints = `${src} ${node.attr("alt") || ""} ${node.attr("class") || ""}`;
    if (NOT_A_COVER.test(hints) || /\.svg(\?|$)/i.test(src)) return;
    const url = normalize(src, base)?.href;
    if (url) urls.push(url);
  });
  return urls;
}

// Loads the image and accepts it only if it is big enough and not a strip.
async function probe(url, minWidth) {
  const { width, height, pages, pageHeight, format } = await sharp(await getImage(url)).metadata();
  const h = pages > 1 ? pageHeight ?? height : height;
  const ratio = width / h;
  if (format === "svg" || width < minWidth || ratio > 3 || ratio < 1 / 3) return null;
  return { image: url, width, height: h };
}

// taken: images that other entries of the source already use, such as the photo of an author.
async function pickCover(preferred, others, taken) {
  const tried = new Set([...taken].map(sameImage));
  let budget = 8;
  for (const [urls, minWidth] of [[preferred, 400], [others, 600]]) {
    for (const url of urls) {
      if (!url || tried.has(sameImage(url)) || budget-- <= 0) continue;
      tried.add(sameImage(url));
      const cover = await probe(url, minWidth).catch(() => null);
      if (cover) return cover;
    }
  }
  return null;
}

function cleanTitle(title, siteName, domain) {
  let clean = (title || "").replace(/\s+/g, " ").replace(/^\s*(work|projects?|cases?|projekte?):\s+/i, "").trim();
  const tail = clean.lastIndexOf(" - ");
  if (tail > 0 && clean.slice(tail).toLowerCase().includes(domain)) clean = clean.slice(0, tail);
  const parts = clean.split(/\s+[|–—·]\s+/);
  if (parts.length < 2) return clean;
  const isSite = (part) => siteName && part.toLowerCase().includes(siteName.toLowerCase());
  const kept = parts.filter((part) => !isSite(part));
  return kept.length && kept.length < parts.length ? kept.join(" – ") : parts.length === 2 ? parts[0] : clean;
}

function publishedAt($) {
  const value =
    $('meta[property="article:published_time"]').attr("content") ||
    $("script[type='application/ld+json']").text().match(/"datePublished"\s*:\s*"([^"]+)"/)?.[1] ||
    $("time[datetime]").first().attr("datetime");
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

export async function enrich(entry, taken = new Set()) {
  const done = { title: entry.title, text: entry.text, date: entry.date ?? null };
  let cover = entry.image ? await pickCover([entry.image], [], taken) : null;
  // Some sites turn servers away but show the image from their feed to every visitor.
  if (!cover && entry.image && entry.title && !taken.has(entry.image)) {
    const blocked = await getImage(entry.image).then(() => false, (error) => error.unreachable || /HTTP (401|403|429)/.test(error.message));
    if (blocked) cover = { image: entry.image, width: 4, height: 3 };
  }

  let pageError = null;
  if (!cover || !done.title || !done.text) {
    try {
      const page = await getText(entry.url);
      const $ = cheerio.load(page.text);
      const domain = new URL(page.url).hostname.replace(/^www\./, "").split(".")[0];
      const siteName = $('meta[property="og:site_name"]').attr("content") || domain;
      const pageTitle = cleanTitle($('meta[property="og:title"]').attr("content") || $("title").text() || $("h1").first().text(), siteName, domain);
      if (!entry.date) done.title = pageTitle || done.title;
      done.title ||= pageTitle;
      done.text ||= $('meta[property="og:description"]').attr("content") || $('meta[name="description"]').attr("content") || "";
      done.date ??= publishedAt($);
      if (!cover) {
        const own = metaImage($, page.url);
        const generic = own ? await siteImage(page.url) : null;
        const preferred = own && (!generic || sameImage(own) !== sameImage(generic)) ? [own] : [];
        cover = await pickCover(preferred, bodyImages($, page.url), taken);
      }
      if (!done.text) {
        done.text = $("main p,article p,p").toArray().map((p) => $(p).text().replace(/\s+/g, " ").trim()).find((t) => t.length > 60) || "";
      }
    } catch (error) {
      pageError = error;
    }
  }

  if (!cover) {
    const shot = await screenshot(entry.url).catch((error) => {
      throw Object.assign(new Error(`no image: ${pageError?.message ?? error.message}`), { unreachable: Boolean(pageError?.unreachable) });
    });
    cover = { shot: shot.data, width: shot.width, height: shot.height };
  }
  if (!done.title) throw new Error("no title");
  return { ...done, title: shorten(done.title, 140), text: shorten(done.text), ...cover };
}
