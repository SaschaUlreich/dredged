const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
// The feed lives on its own branch, so it can be replaced without filling the history.
const FEED = LOCAL ? "out/" : "https://raw.githubusercontent.com/SaschaUlreich/dredged/feed/";
const DAY = 86_400_000;

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
};
const web = (url) => (/^https?:\/\//i.test(url ?? "") ? url : "#");
const get = async (url) => {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

const [feed, saved, config] = await Promise.all([
  get(`${FEED}feed.json`).catch(() => ({ items: [], sources: {}, missing: true })),
  get("data/hauls.json").catch(() => ({ hauls: [], items: [] })),
  get("data/sources.json").catch(() => ({ packages: [] })),
]);

const packages = new Map(config.packages.map((p) => [p.id, p]));
const sources = new Map(config.packages.flatMap((p) => p.sources.map((s) => [s.id, { ...s, package: p }])));
const filter = { feed: "", hauls: "" };

const key = (url) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/[/#]+$/, "");
const savedUrls = new Set(saved.items.map((i) => key(i.url)));

const store = {
  get: (name) => { try { return localStorage.getItem(name); } catch { return null; } },
  set: (name, value) => { try { localStorage.setItem(name, value); } catch { /* private mode */ } },
};

// What was found since the last visit comes first. Nothing counts as new on the first visit.
const lastSeen = store.get("dredged:seen");
const newestFind = feed.items.reduce((max, item) => (item.foundAt > max ? item.foundAt : max), "");
if (newestFind) store.set("dredged:seen", newestFind);

// Every visit draws a new order. Heavier sources and fresher items tend to come up higher.
const draw = (item) => {
  const weights = item.sources.map((id) => sources.get(id)).filter(Boolean).map((s) => s.weight ?? s.package.weight ?? 3);
  const age = Math.max(0, Date.now() - Date.parse(item.time)) / DAY;
  return Math.random() ** (1 / (Math.max(...weights, 1) * (1 + 2 / (1 + age / 3))));
};

// Keeps two items of the same source from sitting next to each other.
function spread(list) {
  const rest = [...list];
  const result = [];
  while (rest.length) {
    const recent = result.slice(-2).map((item) => item.from);
    const index = Math.max(0, rest.findIndex((item) => !recent.includes(item.from)));
    result.push(...rest.splice(index, 1));
  }
  return result;
}
const drawn = feed.items
  .filter((item) => item.sources.some((id) => sources.has(id)))
  .map((item) => ({
    ...item,
    image: /^https?:/.test(item.image) ? item.image : `${FEED}${item.image}`,
    from: sources.get(item.sources.find((id) => sources.has(id))),
    isNew: Boolean(lastSeen) && !item.older && item.foundAt > lastSeen,
    draw: draw(item),
  }))
  .sort((a, b) => b.draw - a.draw);
const pinned = drawn.filter((item) => item.pin);
const feedItems = [
  ...pinned,
  ...spread(drawn.filter((item) => !item.pin && item.isNew)),
  ...spread(drawn.filter((item) => !item.pin && !item.isNew)),
];

// ---------- Search ----------

const fold = (text) => (text ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").toLowerCase();
const haulNames = new Map(saved.hauls.map((h) => [h.id, h.name]));
let query = "";

// Every word has to appear somewhere; hits in the title come first.
function search(list) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  const inTitle = (item) => words.every((word) => fold(item.title).includes(word));
  return list
    .filter((item) => {
      const names = [item.site, ...(item.hauls ?? []).map((id) => haulNames.get(id)), ...(item.sources ?? []).flatMap((id) => [sources.get(id)?.name, sources.get(id)?.package.name])];
      const text = fold([item.title, item.text, item.url, ...names].join(" "));
      return words.every((word) => text.includes(word));
    })
    .sort((a, b) => inTitle(b) - inTitle(a));
}


function sinks(item) {
  if (!item.sinksAt) return "";
  const days = Math.max(1, Math.ceil((Date.parse(item.sinksAt) - Date.now()) / DAY));
  return days <= 3 ? `sinks in ${days} ${days === 1 ? "day" : "days"}` : "";
}

// The date of the page itself, never of the pull. Unknown dates stay empty.
const VERBS = { published: "Published", updated: "Last updated" };
function stamp(item) {
  const date = new Date(item.date ?? NaN);
  if (Number.isNaN(date.getTime())) return null;
  const verb = VERBS[item.dateKind] ?? "Published";
  const hours = Math.max(0, (Date.now() - date) / 3_600_000);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  const text =
    hours < 1 ? `${Math.max(1, Math.round(hours * 60))} min`
    : hours < 24 ? `${Math.floor(hours)} h`
    : hours < 24 * 7 ? `${Math.floor(hours / 24)} d`
    : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
  return el("time", { dateTime: date.toISOString(), title: `${verb} ${date.toLocaleString("de-AT", { dateStyle: "medium", timeStyle: "short" })}`, textContent: text });
}

const describe = (item) =>
  [item.isNew && "New", item.from ? item.from.name : item.site, item.from && savedUrls.has(key(item.url)) ? "salvaged" : item.from && sinks(item)].filter(Boolean).join(" · ");

function open(item) {
  $("detail-image").src = item.image;
  $("detail-title").textContent = item.title;
  $("detail-text").textContent = item.text;
  $("detail-meta").replaceChildren(el("span", { textContent: describe(item) }), stamp(item) ?? "");
  $("detail-link").href = web(item.url);
  // The plugin announces itself on the page.
  $("detail-salvage").hidden = !item.from || !document.documentElement.dataset.dredged;
  $("detail-salvage").onclick = () => {
    $("detail").close();
    const detail = { url: item.url, title: item.title, text: item.text, date: item.date, dateKind: item.dateKind, image: new URL(item.image, location.href).href };
    document.dispatchEvent(new CustomEvent("dredged:salvage", { detail: JSON.stringify(detail) }));
  };
  $("detail").showModal();
}
$("detail").querySelector(".close").onclick = () => $("detail").close();
$("detail").addEventListener("click", (event) => event.target === $("detail") && $("detail").close());

const shape = (item) => Math.min(1.5, Math.max(0.5, item.height / item.width || 0.66));

function card(item) {
  const image = el("img", { alt: "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer" });
  const frame = el("span", { className: "frame" }, image, item.pin && el("span", { className: "pin", textContent: item.pin }));
  frame.style.aspectRatio = `1 / ${shape(item)}`;
  const node = el("button", { type: "button", className: "card", onclick: () => open(item) },
    frame,
    el("span", { className: "title", textContent: item.title }),
    el("span", { className: "meta" }, el("span", { textContent: describe(item) }), stamp(item)),
  );
  image.onerror = () => {
    items = items.filter((i) => i !== item);
    node.remove();
  };
  image.src = item.image;
  return node;
}

let items = [];
let columns = 0;
const wanted = () => Math.max(2, Math.min(5, Math.floor(document.documentElement.clientWidth / 300)));

function grid() {
  columns = wanted();
  const stacks = Array.from({ length: columns }, () => ({ node: el("div", { className: "column" }), height: 0 }));
  for (const item of items) {
    const stack = stacks.reduce((a, b) => (b.height < a.height - 0.01 ? b : a));
    stack.node.append(card(item));
    stack.height += shape(item) + 0.35;
  }
  $("view").replaceChildren(el("div", { className: "grid" }, ...stacks.map((s) => s.node)));
}

const empty = (text, hint) => $("view").replaceChildren(el("p", { className: "empty" }, text, el("small", { textContent: hint })));

const nothing = () => empty(`Nothing found for “${query}”.`, "Search covers titles, descriptions, sources and hauls.");

function filters(view, options) {
  $("filters").replaceChildren(
    ...(options.length ? [{ id: "", name: "All" }, ...options] : []).map(({ id, name }) => {
      const button = el("button", { type: "button", textContent: name, onclick: () => ((filter[view] = id), render()) });
      button.setAttribute("aria-pressed", filter[view] === id);
      return button;
    }),
  );
}

const views = {
  feed() {
    filters("feed", [...packages.values()].filter((p) => feedItems.some((i) => i.sources.some((id) => sources.get(id)?.package === p))));
    items = feedItems.filter((i) => !filter.feed || i.sources.some((id) => sources.get(id)?.package.id === filter.feed));
    if (query) {
      // Finds that already sank out of the feed are still in the hauls.
      const inFeed = new Set(feedItems.map((i) => key(i.url)));
      items = search([...items, ...(filter.feed ? [] : saved.items.filter((i) => !inFeed.has(key(i.url))))]);
    }
    if (items.length) return grid();
    if (query) return nothing();
    empty("Nothing dredged up yet.", feed.missing ? "The first run has not finished. Try again in a few minutes." : "Add sources with the plugin.");
  },
  hauls() {
    filters("hauls", saved.hauls);
    items = search(saved.items.filter((i) => !filter.hauls || i.hauls.includes(filter.hauls)));
    if (items.length) return grid();
    if (query) return nothing();
    empty("No hauls yet.", "Open any page and salvage it with the Dredged plugin.");
  },
  sources() {
    filters("sources", []);
    const status = (source) => {
      const report = feed.sources[source.id];
      if (!report) return el("span", { textContent: "Waiting for the next run" });
      if (!report.ok) return el("span", { className: "failed", textContent: `Failed: ${report.error}` });
      const failed = report.failures?.length ? `, ${report.failures.length} failed` : "";
      const held = feedItems.filter((i) => i.sources.includes(source.id)).length;
      return el("span", { textContent: `${held} in the feed, ${report.found} listed on the site (${report.method})${failed}` });
    };
    $("view").replaceChildren(
      el("div", { className: "sources" }, ...config.packages.flatMap((pack) => [
        el("h2", { textContent: pack.name }),
        el("ul", {}, ...pack.sources.map((source) =>
          el("li", {}, el("a", { href: web(source.url), target: "_blank", rel: "noopener noreferrer", textContent: source.name }), status(source)))),
      ])),
    );
  },
  log() {
    filters("log", []);
    if (!feed.log?.length) return empty("No runs logged yet.", "The dredger pulls every three hours.");
    const reasons = { schedule: "Scheduled", change: "After a change", manual: "Started by hand" };
    $("view").replaceChildren(
      el("ol", { className: "log" }, ...feed.log.map((run) => {
        const total = run.added.reduce((sum, s) => sum + s.titles.length, 0);
        const lines = [
          total ? el("p", { textContent: `${total} new ${total === 1 ? "find" : "finds"}` }) : el("p", { className: "quiet", textContent: "Nothing new" }),
          ...run.added.map((s) => el("p", { className: "quiet", textContent: `${s.name}: ${s.titles.join(", ")}` })),
          ...run.failed.map((s) => el("p", { className: "failed", textContent: `${s.name}: ${s.error}` })),
          run.sunk && el("p", { className: "quiet", textContent: `${run.sunk} sunk` }),
        ];
        const at = new Date(run.at);
        const time = el("time", { dateTime: run.at }, at.toLocaleString("de-AT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }),
          el("small", { textContent: `${reasons[run.trigger] ?? run.trigger}, ${run.sources} sources` }));
        return el("li", {}, time, el("div", {}, ...lines.filter(Boolean)));
      })),
    );
  },
};

const currentView = () => (views[location.hash.slice(1)] ? location.hash.slice(1) : "feed");
function render() {
  const view = currentView();
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === `#${view}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  views[view]();
}

function ago(date) {
  const minutes = Math.floor((Date.now() - Date.parse(date)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} days ago`;
}
const showPulled = () => ($("pulled").textContent = feed.generatedAt ? `Last pulled ${ago(feed.generatedAt)}` : "");
showPulled();
setInterval(showPulled, 60_000);

let typing;
$("search").addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => {
    query = $("search").value.trim();
    if (["feed", "hauls"].includes(currentView())) render();
    else if (query) location.hash = "#feed";
  }, 120);
});
$("search").form.addEventListener("submit", (event) => {
  event.preventDefault();
  $("search").blur();
});
addEventListener("keydown", (event) => {
  if (event.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName) && !$("detail").open) {
    event.preventDefault();
    $("search").focus();
  }
});

addEventListener("hashchange", () => {
  render();
  scrollTo(0, 0);
});
addEventListener("resize", () => ["feed", "hauls"].includes(currentView()) && items.length && wanted() !== columns && grid());
render();
