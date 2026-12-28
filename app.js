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

// A weight step above or below 3 moves an item by one day.
const rank = (item) => {
  const weights = item.sources.map((id) => sources.get(id)).filter(Boolean).map((s) => s.weight ?? s.package.weight ?? 3);
  return Date.parse(item.time) + (Math.max(...weights, 1) - 3) * DAY;
};
const feedItems = feed.items
  .filter((item) => item.sources.some((id) => sources.has(id)))
  .map((item) => ({
    ...item,
    image: /^https?:/.test(item.image) ? item.image : `${FEED}${item.image}`,
    from: sources.get(item.sources.find((id) => sources.has(id))),
    rank: rank(item),
  }))
  .sort((a, b) => Boolean(b.pin) - Boolean(a.pin) || b.rank - a.rank);

function sinks(item) {
  if (!item.sinksAt) return "";
  const days = Math.max(1, Math.ceil((Date.parse(item.sinksAt) - Date.now()) / DAY));
  return days <= 3 ? `sinks in ${days} ${days === 1 ? "day" : "days"}` : "";
}

const describe = (item) =>
  [item.from ? item.from.name : item.site, item.from && savedUrls.has(key(item.url)) ? "salvaged" : item.from && sinks(item)].filter(Boolean).join(" · ");

function open(item) {
  $("detail-image").src = item.image;
  $("detail-title").textContent = item.title;
  $("detail-text").textContent = item.text;
  $("detail-meta").textContent = describe(item);
  $("detail-link").href = web(item.url);
  // The plugin announces itself on the page.
  $("detail-salvage").hidden = !item.from || !document.documentElement.dataset.dredged;
  $("detail-salvage").onclick = () => {
    $("detail").close();
    const detail = { url: item.url, title: item.title, text: item.text, image: new URL(item.image, location.href).href };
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
    el("span", { className: "meta", textContent: describe(item) }),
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
    if (items.length) return grid();
    empty("Nothing dredged up yet.", feed.missing ? "The first run has not finished. Try again in a few minutes." : "Add sources with the plugin.");
  },
  hauls() {
    filters("hauls", saved.hauls);
    items = saved.items.filter((i) => !filter.hauls || i.hauls.includes(filter.hauls));
    if (items.length) return grid();
    empty("No hauls yet.", "Open any page and salvage it with the Dredged plugin.");
  },
  sources() {
    filters("sources", []);
    const status = (source) => {
      const report = feed.sources[source.id];
      if (!report) return el("span", { textContent: "Waiting for the next run" });
      if (!report.ok) return el("span", { className: "failed", textContent: `Failed: ${report.error}` });
      const failed = report.failures?.length ? `, ${report.failures.length} failed` : "";
      return el("span", { textContent: `${report.found} entries via ${report.method}, ${report.added} new${failed}` });
    };
    $("view").replaceChildren(
      el("div", { className: "sources" }, ...config.packages.flatMap((pack) => [
        el("h2", { textContent: pack.name }),
        el("ul", {}, ...pack.sources.map((source) =>
          el("li", {}, el("a", { href: web(source.url), target: "_blank", rel: "noopener noreferrer", textContent: source.name }), status(source)))),
      ]), feed.generatedAt && el("p", { className: "meta", textContent: `Last run: ${new Date(feed.generatedAt).toLocaleString("de-AT")}` })),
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

addEventListener("hashchange", () => {
  render();
  scrollTo(0, 0);
});
addEventListener("resize", () => currentView() !== "sources" && items.length && wanted() !== columns && grid());
render();
