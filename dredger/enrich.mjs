// Completes an entry with title, short text, date and a cover image.
import * as cheerio from "cheerio";
import sharp from "sharp";
import "../extension/links.js";
import { iso, sitemapDates } from "./find.mjs";
import { getImage, getPage, getText } from "./net.mjs";
import { findParts, imageKey, isAnimated, measureParts, smallVersions } from "./parts.mjs";
import { findVideos, readVideos } from "./video.mjs";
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

const sameImage = (url) => (/[?&]url=/.test(url) ? url : url.split("?")[0]); // some image servers carry the file in ?url=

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

// How many words there are to read: running text only, no menus, captions or lists of teasers.
const BLOCKS = "p,li,blockquote,h2,h3,div";
export function wordsIn($) {
  const root = ($("article").length === 1 ? $("article") : $("main").length ? $("main").first() : $("body")).clone();
  root.find("header,footer,nav,aside,form,figure,figcaption,script,style,noscript,template,svg").remove();
  let words = 0;
  root.find(BLOCKS).each((_, node) => {
    const block = $(node);
    if (block.find(BLOCKS).length || block.closest("a").length) return;
    const text = block.text().replace(/\s+/g, " ").trim();
    // Text that is mostly a link leads somewhere else.
    if (text.length < 60 || block.find("a").text().length > text.length * 0.6) return;
    words += text.split(" ").length;
  });
  return words;
}

// Loads the image and accepts it only if it is big enough and not a strip.
async function probe(url, minWidth) {
  const data = await getImage(url);
  const { width, height, pages, pageHeight, format } = await sharp(data).metadata();
  const h = pages > 1 ? pageHeight ?? height : height;
  const ratio = width / h;
  if (format === "svg" || width < minWidth || ratio > 3 || ratio < 1 / 3) return null;
  return { image: url, width, height: h, ...(isAnimated(data) && { motion: true }) };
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

// Looks for the date of a page, from the most to the least certain place.
async function pageDate($, page) {
  const meta = (...names) => names.map((n) => $(`meta[property="${n}"],meta[name="${n}"],meta[itemprop="${n}"]`).first().attr("content")).find(Boolean);
  const data = $("script[type='application/ld+json']").text();
  const inData = (name) => data.match(new RegExp(`"${name}"\\s*:\\s*"([^"]+)"`))?.[1];
  const award = /(^|\.)awwwards\.com$/.test(new URL(page.url).hostname) &&
    $("body").text().match(/Site of the Day\s*[-–]\s*([A-Z][a-z]+ \d{1,2}, \d{4})/)?.[1];

  // Many sites ship their content as JSON inside the page. Only a date that is
  // the same everywhere certainly belongs to this page and not to a related one.
  const embedded = (names) => {
    const found = [...page.text.matchAll(new RegExp(`\\\\*"(?:${names})\\\\*"\\s*:\\s*\\\\*"(\\d{4}-\\d\\d-\\d\\d[^"\\\\]*)`, "g"))].map((m) => m[1]);
    return new Set(found).size === 1 ? found[0] : null;
  };

  const published = [award && `${award} UTC`, meta("article:published_time", "datePublished", "date", "dcterms.created"), inData("datePublished"), $("time[datetime]").first().attr("datetime"), embedded("postDate|publishDate|publishedAt|published_at|firstPublishedAt|publishedDate|date_published")];
  const updated = [
    meta("article:modified_time", "og:updated_time", "dateModified", "last-modified", "dcterms.modified"),
    inData("dateModified"),
    embedded("dateUpdated|updatedAt|updated_at|modifiedAt|_updatedAt"),
    (await sitemapDates(page.url)).get(page.url.split(/[?#]/)[0].replace(/\/$/, "")),
    // Pages built on request always claim to be brand new.
    Date.now() - Date.parse(page.modified) > 86_400_000 && page.modified,
  ];
  for (const [kind, values] of [["published", published], ["updated", updated]]) {
    const date = values.map((v) => v && iso(v)).find((d) => d && Date.parse(d) <= Date.now() + 86_400_000);
    if (date) return { date, dateKind: kind };
  }
  return null;
}

export async function enrich(entry, taken = new Set()) {
  const done = { title: entry.title, text: entry.text, date: entry.date ?? null, dateKind: entry.date ? "published" : null };
  let cover = entry.image ? await pickCover([entry.image], [], taken) : null;
  // Some sites turn servers away but show the image from their feed to every visitor.
  if (!cover && entry.image && entry.title && !taken.has(entry.image)) {
    const blocked = await getImage(entry.image).then(() => false, (error) => error.unreachable || /HTTP (401|403|429)/.test(error.message));
    if (blocked) cover = { image: entry.image, width: 4, height: 3 };
  }

  let pageError = null;
  let parts = [];
  let videos = [];
  let small = new Map();
  let visit = null;
  let words = entry.words ?? 0;
  {
    try {
      const page = await getPage(entry.url);
      const $ = cheerio.load(page.text);
      const domain = new URL(page.url).hostname.replace(/^www\./, "").split(".")[0];
      const siteName = $('meta[property="og:site_name"]').attr("content") || domain;
      const pageTitle = cleanTitle($('meta[property="og:title"]').attr("content") || $("title").text() || $("h1").first().text(), siteName, domain);
      if (!entry.date && !entry.listed) done.title = pageTitle || done.title;
      done.title ||= pageTitle;
      done.text ||= $('meta[property="og:description"]').attr("content") || $('meta[name="description"]').attr("content") || "";
      if (!done.date) Object.assign(done, await pageDate($, page));
      if (!entry.onlyCover) {
        parts = findParts(page.text, page.url);
        videos = findVideos(page.text, page.url);
      }
      small = smallVersions($, page.url);
      if (entry.countWords) words = Math.max(words, wordsIn($));
      // Galleries of websites link to the real thing in their headline, or with its bare domain as text.
      const saysDomain = (a) => $(a).text().trim().toLowerCase().replace(/^www\.|\/$/g, "") === normalize($(a).attr("href"), page.url)?.hostname.replace(/^www\./, "");
      const outside = $("h1 a[href^='http']").toArray().concat($("a[href^='http']").toArray().filter((a) => /^\W*(visit|launch|view|open|go to)\b.{0,20}$/i.test($(a).text().trim()) || saysDomain(a)));
      const link = outside.map((a) => normalize($(a).attr("href"), page.url)).find((u) => u && u.hostname !== new URL(page.url).hostname);
      visit = link?.href ?? null;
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
    // Only pages that may be read are photographed.
    if (pageError) throw Object.assign(new Error(`no image: ${pageError.message}`), { unreachable: Boolean(pageError.unreachable) });
    const shot = await screenshot(entry.url).catch((error) => {
      throw new Error(`no image: ${error.message}`);
    });
    cover = { shot: shot.data, width: shot.width, height: shot.height };
  }
  if (!done.title) throw new Error("no title");
  const light = (it) => {
    const version = it.image && !it.motion && small.get(imageKey(it.image));
    return version ? { ...it, small: version } : it;
  };
  const images = await measureParts(parts, cover.image, entry.roundup ? 30 : undefined);
  return {
    ...done,
    title: shorten(done.title, 140),
    text: shorten(done.text),
    small: undefined,
    motion: undefined,
    video: undefined,
    ...light(cover),
    parts: [...(await readVideos(videos, entry.videos)), ...images.map(light)],
    visit,
    ...(entry.countWords && { words }),
    incomplete: Boolean(pageError),
  };
}
