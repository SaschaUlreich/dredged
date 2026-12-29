// Shared by the extension and the dredger: finds the groups of links on a page
// that look like entries (projects, articles), e.g. everything under /work/.
(() => {
  const SKIP_SEGMENT = /^(tags?|types?|styles?|templates?|categor(y|ies)|authors?|page|search|login|signin|signup|register|account|cart|privacy.*|data-privacy|datenschutz|imprint|impressum|agb|terms.*|legal|cookies?.*|contact|kontakt|jobs?|careers?|karriere)$/i;
  const SKIP_FILE = /\.(pdf|zip|jpe?g|png|gif|webp|avif|svg|mp4|webm|css|js|xml|json|ico)$/i;

  const bareHost = (host) => host.replace(/^www\./, "");

  function normalize(href, base) {
    let url;
    try {
      url = new URL(href, base);
    } catch {
      return null;
    }
    if (!/^https?:$/.test(url.protocol)) return null;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|ref$|mc_)/i.test(key)) url.searchParams.delete(key);
    }
    return url;
  }

  // Overviews such as /type/music/ are not entries.
  const isOverview = (href) => new URL(href).pathname.split("/").filter(Boolean).slice(0, -1).some((s) => SKIP_SEGMENT.test(s));

  // links: [{ href, text }] in page order
  function groupLinks(links, baseUrl) {
    const base = new URL(baseUrl);
    const basePath = base.pathname.replace(/\/$/, "");
    const groups = new Map();

    for (const { href, text } of links) {
      const url = normalize(href, baseUrl);
      if (!url || bareHost(url.hostname) !== bareHost(base.hostname)) continue;
      url.search = "";
      const path = url.pathname.replace(/\/$/, "");
      if (!path || path === basePath || SKIP_FILE.test(path)) continue;
      const segments = path.split("/").filter(Boolean);
      if (segments.some((s) => SKIP_SEGMENT.test(s))) continue;

      // Numbers become *, so that /2026/12/17/title and /2026/11/02/title are one group.
      const folder = segments.slice(0, -1).map((s) => (/^\d+$/.test(s) ? "*" : s));
      const prefix = folder.length ? `/${folder.join("/")}/` : "/";
      if (!groups.has(prefix)) groups.set(prefix, new Map());
      const entries = groups.get(prefix);
      const label = (text || "").replace(/\s+/g, " ").trim();
      if (!entries.get(url.href)) entries.set(url.href, label);
    }

    return [...groups]
      .map(([prefix, entries]) => {
        const related = basePath && prefix.startsWith(`${basePath}/`) ? 3 : 1;
        const top = prefix === "/" ? 0.3 : 1;
        return {
          prefix,
          count: entries.size,
          score: entries.size * related * top,
          links: [...entries].map(([url, text]) => ({ url, text })),
        };
      })
      .sort((a, b) => b.score - a.score);
  }

  globalThis.DredgedLinks = { groupLinks, isOverview, normalize };
})();
