// Runs inside the page and returns what the dialogs need.
(() => {
  const NOT_A_COVER = /logo|icon|avatar|badge|sprite|placeholder|pixel|spinner/i;
  const meta = (...names) => {
    for (const name of names) {
      const value = document.querySelector(`meta[property="${name}"],meta[name="${name}"]`)?.content?.trim();
      if (value) return value;
    }
    return "";
  };
  const absolute = (src) => {
    try {
      const url = new URL(src, document.baseURI);
      return /^https?:$/.test(url.protocol) ? url.href : null;
    } catch {
      return null;
    }
  };

  const shared = absolute(meta("og:image", "og:image:url", "twitter:image") || "x:");
  const found = [];
  for (const img of document.images) {
    const src = absolute(img.currentSrc || img.src);
    if (!src || /\.svg(\?|$)/i.test(src) || img.closest("header,footer,nav,aside,#dredged-overlay")) continue;
    const { naturalWidth: w, naturalHeight: h } = img;
    if (w < 400 || w / h > 3 || w / h < 1 / 3 || NOT_A_COVER.test(`${src} ${img.alt} ${img.className}`)) continue;
    const box = img.getBoundingClientRect();
    found.push({ src, area: box.width * box.height || 1 });
  }
  for (const video of document.querySelectorAll("video[poster]")) {
    const src = absolute(video.poster);
    if (src) found.push({ src, area: video.clientWidth * video.clientHeight });
  }
  found.sort((a, b) => b.area - a.area);
  const seen = new Set();
  const images = [shared, ...found.map((f) => f.src)].filter((src) => {
    const id = src?.split("?")[0];
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  const paragraph = [...document.querySelectorAll("main p,article p,p")]
    .map((p) => p.textContent.replace(/\s+/g, " ").trim())
    .find((text) => text.length > 60);

  const links = [...document.links].map((a) => ({
    href: a.href,
    text: a.textContent.trim() || a.getAttribute("aria-label") || a.querySelector("img[alt]")?.alt || "",
  }));
  const groups = globalThis.DredgedLinks.groupLinks(links, location.href)
    .filter((g) => g.count >= 2)
    .slice(0, 8)
    .map((g) => ({ prefix: g.prefix, count: g.count, samples: g.links.slice(0, 3).map((l) => l.text || l.url) }));

  const data = [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.textContent).join("\n");
  const inData = (name) => data.match(new RegExp(`"${name}"\\s*:\\s*"([^"]+)"`))?.[1];
  const valid = (value) => (value && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
  const published = valid(meta("article:published_time", "date") || inData("datePublished") || document.querySelector("time[datetime]")?.dateTime);
  // Without an answer from the server, lastModified is simply the current time.
  const served = Date.now() - Date.parse(document.lastModified) > 86_400_000 ? document.lastModified : null;
  const updated = valid(meta("article:modified_time", "og:updated_time") || inData("dateModified") || served);

  return {
    date: published ?? updated,
    dateKind: published ? "published" : updated ? "updated" : null,
    url: absolute(document.querySelector('link[rel="canonical"]')?.href || "x:") || location.href,
    pageUrl: location.href.split("#")[0],
    title: (meta("og:title") || document.title).replace(/\s+/g, " ").trim(),
    text: (meta("og:description", "description") || paragraph || "").replace(/\s+/g, " ").trim(),
    site: meta("og:site_name") || location.hostname.replace(/^www\./, ""),
    images: images.slice(0, 12),
    feeds: [...document.querySelectorAll('link[rel~="alternate"][type*="rss"],link[rel~="alternate"][type*="atom"]')].map((l) => l.href),
    groups,
  };
})();
