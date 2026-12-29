// Finds the entries of a source: RSS/Atom, sitemap or the links on a page.
import * as cheerio from "cheerio";
import { XMLParser } from "fast-xml-parser";
import "../extension/links.js";
import { getText, robotsFor } from "./net.mjs";
import { renderHtml } from "./browser.mjs";
import { bestSource } from "./parts.mjs";

const { groupLinks, normalize } = globalThis.DredgedLinks;
const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  textNodeName: "#",
  cdataPropName: false,
  processEntities: { maxTotalExpansions: 1_000_000, maxExpandedLength: 50_000_000 },
  htmlEntities: true,
});

const list = (value) => (value == null ? [] : Array.isArray(value) ? value : [value]);
const str = (value) => (value == null ? "" : typeof value === "object" ? String(value["#"] ?? "") : String(value));

export function plain(html) {
  const $ = cheerio.load(`<div id="x">${html}</div>`);
  $("script,style,figure,figcaption").remove();
  return $("#x").text().replace(/\s+/g, " ").trim();
}

export function iso(value) {
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function imageInHtml(html, base) {
  if (!html) return null;
  const src = cheerio.load(html)("img[src]").first().attr("src");
  return src ? normalize(src, base)?.href ?? null : null;
}

export const looksLikeFeed = (text) => /<(rss|feed|rdf:RDF)[\s>]/i.test(text.slice(0, 2000));

export function parseFeed(text, feedUrl) {
  const doc = xml.parse(text);
  const items = list(doc.rss?.channel?.item ?? doc["rdf:RDF"]?.item ?? doc.feed?.entry);
  return items.flatMap((item) => {
    const link = doc.feed
      ? list(item.link).find((l) => !l["@rel"] || l["@rel"] === "alternate")?.["@href"]
      : str(item.link) || str(item.guid);
    const url = link && normalize(link.trim(), feedUrl);
    if (!url) return [];

    const summary = str(item.description) || str(item.summary);
    const full = str(item["content:encoded"]) || str(item.content);
    const media = [...list(item["media:content"]), ...list(item["media:group"]?.["media:content"]), ...list(item["media:thumbnail"])];
    const image =
      list(item.enclosure).find((e) => /^image/.test(e["@type"] || ""))?.["@url"] ||
      media.find((m) => m["@url"] && !/video|audio/.test(m["@type"] || m["@medium"] || ""))?.["@url"] ||
      imageInHtml(summary, url.href) ||
      imageInHtml(full, url.href);

    return [{
      url: url.href,
      title: plain(str(item.title)),
      text: plain(summary),
      image: image || null,
      date: iso(str(item.pubDate) || str(item.published) || str(item.updated) || str(item["dc:date"])),
    }];
  });
}

function linksIn(html, url, match, kind) {
  const $ = cheerio.load(html);
  const links = $("a[href]").toArray().map((a) => ({
    href: $(a).attr("href"),
    text: $(a).text() || $(a).attr("aria-label") || $(a).find("img[alt]").attr("alt") || "",
  }));
  const groups = groupLinks(links, url);
  const group = match ? groups.find((g) => g.prefix === match) : groups[0];
  const entries = (group?.links ?? []).map(({ url: href, text }) => ({ url: href, title: text }));
  if (!kind) return entries;

  // A collection of business cards shows the business card itself in the list.
  const images = new Map();
  $("a[href]").each((_, a) => {
    const href = normalize($(a).attr("href"), url);
    if (!href) return;
    href.search = "";
    if (images.has(href.href)) return;
    const img = $(a).find("img").first().length ? $(a).find("img").first() : $(a).closest("article,li,figure").find("img").first();
    const src = img.length ? bestSource(img, url) : null;
    if (src) images.set(href.href, { image: src, title: img.attr("alt") });
  });
  return entries
    .filter((entry) => images.has(entry.url))
    .map((entry) => ({ ...entry, ...images.get(entry.url), url: `${entry.url}#${kind}`, listed: true }));
}

async function fromPage(source, page) {
  const found = page ? linksIn(page.text, page.url, source.match, source.kind) : [];
  if (found.length >= 3) return { method: "links", entries: found };
  // Many studio sites build their lists with JavaScript.
  const rendered = linksIn(await renderHtml(source.url), source.url, source.match, source.kind);
  return rendered.length > found.length
    ? { method: "links (rendered)", entries: rendered }
    : { method: "links", entries: found };
}

async function readSitemap(address, depth = 0) {
  const doc = xml.parse((await getText(address)).text);
  const children = list(doc.sitemapindex?.sitemap).map((s) => str(s.loc));
  if (children.length) {
    if (depth > 1) return [];
    const parts = await Promise.all(children.slice(0, 12).map((c) => readSitemap(c, depth + 1).catch(() => [])));
    return parts.flat();
  }
  return list(doc.urlset?.url).map((u) => ({ href: str(u.loc), date: iso(str(u.lastmod)) }));
}

// Last change of every page the sitemaps of a site list. Sitemaps that carry the
// same time everywhere only tell when they were built, so they are ignored.
const changes = new Map();
export function sitemapDates(url) {
  const { origin } = new URL(url);
  if (!changes.has(origin)) {
    changes.set(origin, (async () => {
      const listed = (await robotsFor(url)).getSitemaps();
      const parts = await Promise.all((listed.length ? listed : [`${origin}/sitemap.xml`]).slice(0, 5).map((s) => readSitemap(s).catch(() => [])));
      const pages = parts.flat().filter((p) => p.date);
      const distinct = new Set(pages.map((p) => p.date)).size;
      return new Map(distinct > 1 || pages.length < 3 ? pages.map((p) => [normalize(p.href, origin)?.href.replace(/\/$/, ""), p.date]) : []);
    })().catch(() => new Map()));
  }
  return changes.get(origin);
}

async function fromSitemap(source) {
  const origin = new URL(source.url).origin;
  const listed = (await robotsFor(source.url)).getSitemaps();
  for (const address of listed.length ? listed : [`${origin}/sitemap.xml`]) {
    const pages = await readSitemap(address).catch(() => []);
    if (!pages.length) continue;
    const dates = new Map(pages.map((p) => [normalize(p.href, origin)?.href, p.date]));
    const groups = groupLinks(pages, origin).filter((g) => g.prefix !== "/" && g.count >= 3);
    const isTranslation = (g) => /^\/[a-z]{2}(-[a-z]{2})?\//i.test(g.prefix) && groups.some((o) => o.prefix === g.prefix.slice(g.prefix.indexOf("/", 1)));
    const entries = groups
      .filter((g) => !isTranslation(g))
      .flatMap((g) => g.links)
      .map(({ url }) => ({ url, title: "", modified: dates.get(url) ?? null }))
      .sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? ""));
    if (entries.length) return { method: "sitemap", entries };
  }
  return null;
}

export async function findEntries(source) {
  if (source.type === "feed") {
    const { text, url } = await getText(source.url);
    if (!looksLikeFeed(text)) throw new Error("not a feed");
    // Everything in the feed of an icon gallery is an icon.
    return { method: "feed", entries: parseFeed(text, url).map((entry) => (source.kind ? { ...entry, listed: true } : entry)) };
  }

  let problem = null;
  const page = await getText(source.url).catch((error) => {
    if (/robots/.test(error.message)) throw error;
    problem = error;
    return null;
  });
  if (page && looksLikeFeed(page.text)) return { method: "feed", entries: parseFeed(page.text, page.url) };

  if (source.type === "site") {
    if (page) {
      const $ = cheerio.load(page.text);
      const feeds = $('link[rel~="alternate"][type*="rss"],link[rel~="alternate"][type*="atom"]').toArray()
        .filter((l) => !/comments/i.test(`${$(l).attr("title")} ${$(l).attr("href")}`));
      for (const link of feeds) {
        const address = normalize($(link).attr("href"), page.url)?.href;
        const feed = address && (await getText(address).catch(() => null));
        const entries = feed && looksLikeFeed(feed.text) ? parseFeed(feed.text, feed.url) : [];
        if (entries.length) return { method: "feed", entries };
      }
    }
    const sitemap = await fromSitemap(source);
    if (sitemap) return sitemap;
  }

  const result = await fromPage(source, page);
  if (!result.entries.length && problem) throw problem; // say why, not only that nothing was found
  return result;
}
