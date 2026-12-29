import { Repo } from "./extension/github.js?v=325d831a";
import { decode, distance, measures } from "./look.js?v=ba9daec4";
import { holdMenu } from "./touch.js?v=bb3cb820";

const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
// The feed lives on its own branch, so it can be replaced without filling the history.
const RAW = "https://raw.githubusercontent.com/SaschaUlreich/dredged/";
const FEED = LOCAL ? "out/" : `${RAW}feed/`;
const MAIN = LOCAL ? "" : `${RAW}main/`; // always current, GitHub Pages lags behind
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

const store = {
  get: (name) => { try { return localStorage.getItem(name); } catch { return null; } },
  set: (name, value) => { try { localStorage.setItem(name, value); } catch { /* private mode */ } },
  drop: (name) => { try { localStorage.removeItem(name); } catch { /* private mode */ } },
};

// With a token this device may save. It never leaves the browser except towards GitHub.
const connect = (token) => new Repo({ token, repo: "SaschaUlreich/dredged", branch: "main", api: (LOCAL && store.get("dredged:api")) || "https://api.github.com" });
let repo = store.get("dredged:token") ? connect(store.get("dredged:token")) : null;
const readHauls = () => (repo ? repo.read("data/hauls.json").catch(() => get(`${MAIN}data/hauls.json`)) : get(`${MAIN}data/hauls.json`));

const [feed, firstHauls, config, { kinds }, { looks }] = await Promise.all([
  get(`${FEED}feed.json`).catch(() => ({ items: [], sources: {}, missing: true })),
  readHauls().catch(() => ({ hauls: [], items: [] })),
  get(`${MAIN}data/sources.json`).catch(() => ({ packages: [] })),
  get(`${MAIN}data/kinds.json`).catch(() => ({ kinds: [] })),
  get(`${MAIN}data/looks.json`).catch(() => ({ looks: [] })),
]);

const packages = new Map(config.packages.map((p) => [p.id, p]));
const sources = new Map(config.packages.flatMap((p) => p.sources.map((s) => [s.id, { ...s, package: p }])));
const kindById = new Map(kinds.map((kind) => [kind.id, kind]));
let haulFilter = "";

const key = (url) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/[/#]+$/, "");
let saved = { hauls: [], items: [] };
const savedByUrl = new Map();
const haulNames = new Map();
const savedAs = (item) => savedByUrl.get(key(item.url));

function setSaved(data) {
  saved = {
    hauls: data.hauls,
    items: data.items.map((item) => ({ ...item, image: /^https?:/.test(item.image) ? item.image : `${MAIN}${item.image}` })),
  };
  savedByUrl.clear();
  for (const item of saved.items) savedByUrl.set(key(item.url), item);
  haulNames.clear();
  for (const haul of saved.hauls) haulNames.set(haul.id, haul.name);
}
setSaved(firstHauls);

// What was found since the last visit comes first. Nothing counts as new on the first visit.
const lastSeen = store.get("dredged:seen");
const newestFind = feed.items.reduce((max, item) => (item.foundAt > max ? item.foundAt : max), "");
if (newestFind) store.set("dredged:seen", newestFind);

// How often a card was really on screen. Unseen things come first, so a refresh brings something new.
const seenCount = JSON.parse(store.get("dredged:views") ?? "{}");
const timesSeen = (url) => seenCount[key(url)] ?? 0;
const pending = new Map();
let writing = 0;
const watcher = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    clearTimeout(pending.get(target));
    if (!isIntersecting) continue;
    pending.set(target, setTimeout(() => {
      watcher.unobserve(target);
      const item = cards.get(target)?.item;
      if (!item) return;
      const id = key(item.url);
      const count = (seenCount[id] ?? 0) + 1;
      delete seenCount[id]; // newest entries at the end, the oldest are dropped
      seenCount[id] = count;
      clearTimeout(writing);
      writing = setTimeout(() => store.set("dredged:views", JSON.stringify(Object.fromEntries(Object.entries(seenCount).slice(-3000)))), 400);
    }, 900));
  }
}, { threshold: 0.6 });
const cards = new Map(); // every visible card with its item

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
  .sort((a, b) => Math.min(timesSeen(a.url), 4) - Math.min(timesSeen(b.url), 4) || b.draw - a.draw);
const pinned = drawn.filter((item) => item.pin);
const feedItems = [
  ...pinned,
  ...spread(drawn.filter((item) => !item.pin && item.isNew)),
  ...spread(drawn.filter((item) => !item.pin && !item.isNew)),
];

// Single images out of the projects: a business card, a poster, a hero section.
const address = (path) => (/^https?:/.test(path) ? path : `${FEED}${path}`);
const kindNames = (ids) => (ids ?? []).map((id) => kindById.get(id)?.name).filter(Boolean).join(", ");
const parts = drawn
  .flatMap((item) => [...(item.parts ?? []), ...(item.hero?.image ? [item.hero] : [])].map((part, index) => ({
    ...part,
    url: `${item.url.split("#")[0]}#${part.image.split("?")[0].split("/").pop().replace(/[^\w.-]/g, "").slice(-60)}`,
    project: item.title,
    title: part.kinds[0] === "hero" ? item.title : `${kindNames([part.kinds[0]])}: ${item.title}`,
    text: part.label || item.text,
    image: address(part.image),
    from: item.from,
    sources: item.sources,
    date: item.date,
    dateKind: item.dateKind,
    part: true,
    draw: draw(item) / (1 + index / 4),
  })))
  .sort((a, b) => Math.min(timesSeen(a.url), 4) - Math.min(timesSeen(b.url), 4) || b.draw - a.draw);

// Every fourth place goes to a single image, so the feed is not only covers.
function mix(list, extra) {
  const rest = spread(extra.slice(0, Math.floor(list.length / 3)));
  return list.flatMap((item, index) => (index > 2 && index % 3 === 0 && rest.length ? [rest.shift(), item] : [item]));
}

// ---------- Search ----------

const fold = (text) => (text ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").toLowerCase();
let query = "";

const kindsByWord = new Map();
for (const kind of kinds) for (const word of [fold(kind.name), ...kind.words]) kindsByWord.set(word, [...(kindsByWord.get(word) ?? []), kind.id]);
const looksByWord = new Map(looks.flatMap((look) => look.words.map((word) => [word, look])));
const FILLERS = new Set(["and", "with", "in", "on", "the", "a", "for", "und", "mit", "auf", "im", "der", "die", "das", "fur"]);
const flat = (text) => ` ${fold(text).replace(/[^a-z0-9]+/g, " ").trim()} `;

// "dark business cards" becomes "dark" and "business cards": the longest known words first.
function tokens(text) {
  const words = flat(text).split(" ").filter(Boolean);
  const result = [];
  for (let at = 0; at < words.length; ) {
    let size = Math.min(3, words.length - at);
    let word = "";
    for (; size > 0; size--) {
      word = words.slice(at, at + size).join(" ");
      if (kindsByWord.has(word) || looksByWord.has(word)) break;
    }
    at += Math.max(size, 1);
    if (!FILLERS.has(word)) result.push({ word, kinds: kindsByWord.get(word), look: looksByWord.get(word) });
  }
  return result;
}

const texts = new WeakMap();
function textsOf(item) {
  if (!texts.has(item)) {
    const names = [item.site, ...(item.sources ?? []).flatMap((id) => [sources.get(id)?.name, sources.get(id)?.package.name])];
    texts.set(item, {
      title: flat(item.title),
      label: flat(item.label),
      kind: flat((item.kinds ?? []).flatMap((id) => [kindById.get(id)?.name, ...(kindById.get(id)?.words ?? [])]).join(" ")),
      all: flat([item.title, item.text, item.url.split("#")[0], ...names].join(" ")),
    });
  }
  return texts.get(item);
}

function lookScore(item, rule) {
  const look = decode(item.look);
  if (!look) return 0;
  const seen = measures(look);
  if (!Object.entries(rule.is).every(([name, [min, max]]) => seen[name] >= min && seen[name] <= max)) return 0;
  const more = Object.entries(rule.more);
  const strength = more.reduce((sum, [name, weight]) => sum + (weight > 0 ? seen[name] : 1 - seen[name]) * Math.abs(weight), 0);
  return 1 + strength / more.reduce((sum, [, weight]) => sum + Math.abs(weight), 0);
}

// How well one word fits: what the image shows, then how it looks, then what is written.
function fits(item, { word, kinds: ids, look }) {
  const text = textsOf(item);
  let own = 0;
  if (ids?.some((id) => item.kinds?.includes(id))) own = 4;
  if (look) own = Math.max(own, lookScore(item, look) * 1.5);
  if (own) return { own, score: own };
  const known = ids || look;
  // Known words have to stand alone ("icon", not "iconic"), others may still be half typed.
  const forms = known ? [` ${word} `, ` ${word}s `] : [word, word.length > 5 ? word.replace(/(en|es|e|n|s)$/, "") : word].map((w) => (w.length > 4 ? w : ` ${w}`));
  const has = (where) => forms.some((form) => where.includes(form));
  if (!known && has(text.kind)) return { own: 3, score: 3 };
  if (has(text.label)) return { own: 2, score: 2 };
  if (has(text.title)) return { own: 0, score: 1.5 };
  const hauls = flat((item.hauls ?? []).map((id) => haulNames.get(id)).join(" "));
  return { own: 0, score: has(text.all) || has(hauls) ? 0.5 : 0 };
}

// Every word has to fit. The order of the feed decides between equally good hits.
function search(list) {
  const words = tokens(query);
  if (!words.length) return list;
  return list
    .flatMap((item) => {
      const hits = words.map((word) => fits(item, word));
      if (hits.some((hit) => !hit.score)) return [];
      // Single images need a word about themselves, otherwise a project would flood the results.
      if (item.part && !hits.some((hit) => hit.own)) return [];
      return [{ item, score: Math.round(hits.reduce((sum, hit) => sum + hit.score, 0) * 5) }];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 400)
    .map(({ item }) => item);
}

// ---------- Similar ----------

const project = (item) => key(item.url.split("#")[0]);
const picture = (item) => (/[?&]url=/.test(item.image) ? item.image : item.image.split("?")[0]);
// Websites belong together, just like business cards.
const family = (item) => item.kinds?.[0] ?? (item.from?.hero ? "hero" : null);
const everything = () => {
  const inFeed = new Set([...feedItems, ...parts].map((item) => key(item.url)));
  return [...feedItems, ...parts, ...saved.items.filter((item) => !inFeed.has(key(item.url)))];
};

function similar(item) {
  const look = decode(item.look);
  const mine = family(item);
  const closest = new Map(); // the best image of every project
  for (const other of everything()) {
    if (project(other) === project(item) || picture(other) === picture(item)) continue;
    const theirs = decode(other.look);
    if (look && !theirs) continue;
    const far = (look ? distance(look, theirs) : 0.5 + Math.random() / 10) - (mine && mine === family(other) ? 0.12 : 0);
    if (!(closest.get(project(other))?.far <= far)) closest.set(project(other), { item: other, far });
  }
  const pictures = new Set();
  return [...closest.values()]
    .sort((a, b) => a.far - b.far)
    .filter(({ item: other }) => !pictures.has(picture(other)) && pictures.add(picture(other)))
    .slice(0, 60)
    .map(({ item: other }) => other);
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
  [item.isNew && "New", item.kinds?.length && !item.part && kindNames(item.kinds), item.from ? item.from.name : item.site, item.from && savedAs(item) ? "salvaged" : item.from && sinks(item)].filter(Boolean).join(" · ");

let detailPaint = null;
const pathOf = (item) => `#item/${encodeURIComponent(key(item.url))}`;

// Remembers the place in the feed, so going back does not start at the top.
const rememberPlace = () => history.replaceState({ ...history.state, y: scrollY }, "");
function open(item) {
  rememberPlace();
  location.hash = pathOf(item);
}

function focus(item) {
  const button = (className, textContent, onclick) => el("button", { type: "button", className, textContent, onclick });
  const image = el("img", { alt: "", referrerPolicy: "no-referrer", width: item.width || 4, height: item.height || 3 });
  image.onerror = () => { image.onerror = null; if (item.original) image.src = item.original; };
  image.src = item.image;
  const meta = el("p", { className: "meta" });
  const save = button("button", "", () => salvage(item));
  detailPaint = () => {
    meta.replaceChildren(el("span", { textContent: describe(item) }), stamp(item) ?? "");
    save.textContent = savedAs(item) ? "Salvaged" : "Salvage";
    save.classList.toggle("on", Boolean(savedAs(item)));
  };
  detailPaint();
  const back = button("back", "", () => (history.state?.inside ? history.back() : (location.hash = "#feed")));
  back.setAttribute("aria-label", "Back");
  back.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M7 3L2.5 8 7 13M2.5 8h11" /></svg>';
  return el("section", { className: "focus" },
    el("a", { className: "focus-image", href: web(item.url), target: "_blank", rel: "noopener noreferrer", title: "Open original" }, image),
    el("div", { className: "focus-body" },
      back,
      meta,
      el("h2", { textContent: item.title }),
      item.text && el("p", { textContent: item.text }),
      el("div", { className: "actions" },
        el("a", { className: "button primary", href: web(item.url), target: "_blank", rel: "noopener noreferrer", textContent: "Open original" }),
        save,
        button("button", "Choose haul", () => chooseHaul(item)),
      ),
    ),
  );
}

const shape = (item) => Math.min(1.5, Math.max(0.5, item.height / item.width || 0.66));

function card(item) {
  const image = el("img", { alt: "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer", draggable: false });
  const frame = el("span", { className: "frame" }, image, item.pin && el("span", { className: "pin", textContent: item.pin }));
  frame.style.aspectRatio = `1 / ${shape(item)}`;
  const from = el("span");
  const save = el("button", { type: "button", className: "save", onclick: () => salvage(item) });
  const choose = el("button", { type: "button", className: "choose", title: "Choose haul", onclick: () => chooseHaul(item) });
  choose.setAttribute("aria-label", "Choose haul");
  choose.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6.5l4 4 4-4" /></svg>';
  const node = el("article", { className: "card" },
    el("button", { type: "button", className: "open", onclick: () => open(item) },
      frame,
      el("span", { className: "title", textContent: item.title }),
      el("span", { className: "meta" }, from, stamp(item)),
    ),
    el("div", { className: "tools" }, choose, save),
  );
  const paint = () => {
    from.textContent = describe(item);
    save.textContent = savedAs(item) ? "Salvaged" : "Salvage";
    save.classList.toggle("on", Boolean(savedAs(item)));
  };
  paint();
  cards.set(node, { item, paint });
  watcher.observe(node);

  const sources = [item.image, item.original].filter(Boolean);
  image.onerror = () => {
    sources.shift();
    if (sources.length) return void (image.src = sources[0]);
    items = items.filter((i) => i !== item);
    cards.delete(node);
    node.remove();
  };
  image.src = sources[0];
  return node;
}

let items = [];
let head = null; // stands above the grid
let columns = 0;
const wanted = () => Math.max(2, Math.min(5, Math.floor(document.documentElement.clientWidth / 300)));

function grid() {
  cards.clear();
  watcher.disconnect();
  columns = wanted();
  const stacks = Array.from({ length: columns }, () => ({ node: el("div", { className: "column" }), height: 0 }));
  for (const item of items) {
    const stack = stacks.reduce((a, b) => (b.height < a.height - 0.01 ? b : a));
    stack.node.append(card(item));
    stack.height += shape(item) + 0.35;
  }
  $("view").replaceChildren(...[head, el("div", { className: "grid" }, ...stacks.map((s) => s.node))].filter(Boolean));
}

const empty = (text, hint) => $("view").replaceChildren(el("p", { className: "empty" }, text, el("small", { textContent: hint })));

const nothing = () => empty(`Nothing found for “${query}”.`, "Try what it is (icons, posters, business cards), how it looks (dark, friendly, minimal, red) or a name.");

function chips(options) {
  $("filters").hidden = !options.length;
  $("filters").replaceChildren(...(options.length ? [{ id: "", name: "All" }, ...options] : []).map(({ id, name }) => {
    const button = el("button", { type: "button", textContent: name, onclick: () => ((haulFilter = id), render()) });
    button.setAttribute("aria-pressed", haulFilter === id);
    return button;
  }));
}

const QUIET = /unreachable|asked for a break|no entries found/; // passes by itself

const views = {
  feed() {
    // Finds that already sank out of the feed are still in the hauls.
    items = query ? search(everything()) : mix(feedItems, parts);
    if (items.length) return grid();
    if (query) return nothing();
    empty("Nothing dredged up yet.", feed.missing ? "The first run has not finished. Try again in a few minutes." : "Add sources with the plugin.");
  },
  item() {
    const id = decodeURIComponent(location.hash.slice("#item/".length));
    const item = everything().find((i) => key(i.url) === id);
    if (!item) return empty("This one already sank.", "Only salvaged things stay forever.");
    items = similar(item);
    head = el("div", {}, focus(item), items.length ? el("h2", { className: "similar", textContent: "Similar" }) : null);
    grid();
  },
  hauls() {
    if (haulFilter && !haulNames.has(haulFilter)) haulFilter = "";
    chips(saved.hauls);
    items = search(saved.items.filter((i) => !haulFilter || i.hauls.includes(haulFilter)));
    if (items.length) return grid();
    if (query) return nothing();
    empty("No hauls yet.", "Salvage something from the feed, or any page with the plugin.");
  },
  sources() {
    const status = (source) => {
      const report = feed.sources[source.id];
      if (!report) return el("span", { textContent: "Waiting for the next run" });
      const failed = report.failures?.length ? `, ${report.failures.length} failed` : "";
      const held = feedItems.filter((i) => i.sources.includes(source.id)).length;
      if (!report.ok && held && QUIET.test(report.error)) return el("span", { textContent: `${held} in the feed. Nothing new last time, the site did not answer. The next pull tries again` });
      if (!report.ok) return el("span", { className: "failed", textContent: `Failed: ${report.error}` });
      return el("span", { textContent: `${held} in the feed, ${report.found} listed on the site (${report.method})${failed}` });
    };
    $("view").replaceChildren(
      el("div", { className: "sources" }, ...config.packages.flatMap((pack) => [
        el("h2", { textContent: pack.name }),
        el("ul", {}, ...pack.sources.map((source) =>
          el("li", {}, el("a", { href: web(source.url), target: "_blank", rel: "noopener noreferrer", textContent: source.name }), status(source)))),
      ]), el("p", { className: "device" },
        repo ? "This device can save. " : "This device cannot save yet. ",
        el("button", {
          type: "button",
          textContent: repo ? "Disconnect" : "Connect",
          onclick: () => {
            if (!repo) return askToken(render);
            store.drop("dredged:token");
            repo = null;
            render();
          },
        }))),
    );
  },
  log() {
    if (!feed.log?.length) return empty("No runs logged yet.", "The dredger pulls every three hours.");
    const reasons = { schedule: "Scheduled", change: "After a change", manual: "Started by hand" };
    $("view").replaceChildren(
      el("p", { className: "pulled", textContent: feed.generatedAt ? `Last pulled ${ago(feed.generatedAt)}` : "" }),
      el("ol", { className: "log" }, ...feed.log.map((run) => {
        const total = run.added.reduce((sum, s) => sum + s.titles.length, 0);
        const lines = [
          total ? el("p", { textContent: `${total} new ${total === 1 ? "find" : "finds"}` }) : el("p", { className: "quiet", textContent: "Nothing new" }),
          ...run.added.map((s) => el("p", { className: "quiet", textContent: `${s.name}: ${s.titles.join(", ")}` })),
          ...run.failed.map((s) => (QUIET.test(s.error) ? el("p", { className: "quiet", textContent: `${s.name}: did not answer, tried again at the next pull` }) : el("p", { className: "failed", textContent: `${s.name}: ${s.error}` }))),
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

const currentView = () => { const name = location.hash.slice(1).split("/")[0]; return views[name] ? name : "feed"; };
function render() {
  const view = currentView();
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === `#${view}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  chips([]);
  head = null;
  detailPaint = null;
  views[view]();
}

function ago(date) {
  const minutes = Math.floor((Date.now() - Date.parse(date)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} days ago`;
}

// ---------- Saving ----------

const slug = (text) => fold(text).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "x";
const unique = (id, taken) => {
  let result = id;
  for (let n = 2; taken.includes(result); n++) result = `${id}-${n}`;
  return result;
};
const short = (text, limit) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text);

let toastTimer;
function toast(text, action, run) {
  $("toast").replaceChildren(el("span", { textContent: text }), action ? el("button", { type: "button", textContent: action, onclick: () => ($("toast").hidden = true, run()) }) : "");
  $("toast").hidden = false;
  // Open dialogs cover the page, so the message has to move into them.
  (document.querySelector("dialog[open]") ?? document.body).append($("toast"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 5000);
}

function repaint() {
  for (const { paint } of cards.values()) paint();
  detailPaint?.();
}

// Changes the hauls of one item. wanted: [{ id }] or [{ name }] for a new haul; empty throws it back.
function applyHauls(data, item, wanted) {
  const ids = wanted.map(({ id, name }) => {
    const haul = data.hauls.find((h) => (id ? h.id === id : h.name.toLowerCase() === name.toLowerCase()));
    if (haul) return haul.id;
    if (!name) return null;
    const created = { id: unique(slug(name), data.hauls.map((h) => h.id)), name };
    data.hauls.push(created);
    return created.id;
  }).filter(Boolean);

  const old = data.items.find((i) => key(i.url) === key(item.url));
  if (!ids.length) {
    data.items = data.items.filter((i) => i !== old);
  } else if (old) {
    old.hauls = [...new Set(ids)];
  } else {
    const image = new URL(item.image, location.href).href;
    data.items.unshift({
      id: unique(slug(item.title), data.items.map((i) => i.id)),
      url: item.url,
      title: item.title,
      text: item.text,
      site: new URL(item.url).hostname.replace(/^www\./, ""),
      image, // replaced by a small copy within a minute or two
      original: image,
      width: item.width,
      height: item.height,
      hauls: [...new Set(ids)],
      date: item.date ?? null,
      dateKind: item.dateKind ?? null,
      kinds: item.kinds ?? [],
      look: item.look ?? null,
      savedAt: new Date().toISOString(),
    });
  }
  return ids;
}

let queue = Promise.resolve();
let waiting = 0;

function keep(item, wanted) {
  // Shown at once, written in the background, one after the other.
  const local = structuredClone(saved);
  const ids = applyHauls(local, item, wanted);
  if (ids.length) store.set("dredged:haul", ids.at(-1));
  setSaved(local);
  const names = ids.map((id) => haulNames.get(id));
  repaint();
  if (currentView() === "hauls") render();

  waiting++;
  queue = queue.then(async () => {
    let written;
    await repo.commit(async (read) => {
      written = await read("data/hauls.json");
      applyHauls(written, item, wanted);
      return {
        message: ids.length
          ? `Salvaged: ${short(item.title, 68)}\n\nSource: ${item.url};\nHauls: ${names.join(", ")};`
          : `Thrown back: ${short(item.title, 65)}\n\nRemoved from all hauls: ${item.url};`,
        files: [{ path: "data/hauls.json", json: written }],
      };
    });
    if (waiting === 1) setSaved(written);
  }).catch(async (error) => {
    const current = await readHauls().catch(() => null);
    if (current) setSaved(current);
    repaint();
    if (currentView() === "hauls") render();
    toast(`Not saved. ${error.message}`, "Try again", () => keep(item, wanted));
  }).finally(() => waiting--);

  toast(names.length ? `Salvaged in ${names.join(", ")}` : "Thrown back", names.length ? "Change" : "", () => chooseHaul(item));
}

// Without a token the plugin can take over on the desktop.
function ready(item, then) {
  if (repo) return then();
  if (document.documentElement.dataset.dredged) {
    const detail = { url: item.url, title: item.title, text: item.text, date: item.date, dateKind: item.dateKind, image: new URL(item.image, location.href).href };
    return document.dispatchEvent(new CustomEvent("dredged:salvage", { detail: JSON.stringify(detail) }));
  }
  askToken(then);
}

const salvage = (item) => ready(item, () => {
  // The last used haul, on a new device the one of the newest find.
  const last = [store.get("dredged:haul"), saved.items[0]?.hauls.at(-1), saved.hauls[0]?.id].find((id) => haulNames.has(id));
  // Already saved, or no haul to put it into yet: let the person choose.
  if (savedAs(item) || !last) return chooseHaul(item);
  keep(item, [{ id: last }]);
});

const chooseHaul = (item) => ready(item, () => {
  const dialog = $("picker");
  const show = () => {
    const mine = savedAs(item)?.hauls ?? [];
    $("picker-title").textContent = mine.length ? "Salvaged in" : "Salvage in";
    $("picker-list").replaceChildren(...saved.hauls.map((haul) => {
      const on = mine.includes(haul.id);
      const row = el("button", { type: "button", textContent: haul.name });
      row.setAttribute("aria-pressed", on);
      row.onclick = () => {
        const next = on ? mine.filter((id) => id !== haul.id) : [...mine, haul.id];
        keep(item, next.map((id) => ({ id })));
        if (mine.length) show(); // several hauls can be switched one after the other
        else dialog.close();
      };
      return el("li", {}, row);
    }));
    $("picker-remove").hidden = !mine.length;
  };
  $("picker-new").value = "";
  $("picker-form").onsubmit = (event) => {
    event.preventDefault();
    const name = $("picker-new").value.trim();
    if (!name) return;
    keep(item, [...(savedAs(item)?.hauls ?? []).map((id) => ({ id })), { name }]);
    dialog.close();
  };
  $("picker-remove").onclick = () => {
    keep(item, []);
    dialog.close();
  };
  show();
  dialog.showModal();
});

function askToken(then) {
  const dialog = $("connect");
  const status = $("connect-status");
  status.textContent = "";
  $("token").value = "";
  $("connect-form").onsubmit = async (event) => {
    event.preventDefault();
    const token = $("token").value.trim();
    const candidate = connect(token);
    status.textContent = "Checking …";
    try {
      await candidate.test();
      store.set("dredged:token", token);
      repo = candidate;
      setSaved(await readHauls());
      dialog.close();
      repaint();
      then?.();
    } catch (error) {
      status.textContent = error.message;
    }
  };
  dialog.showModal();
}

for (const id of ["picker", "connect"]) {
  $(id).querySelector(".close").onclick = () => $(id).close();
  $(id).addEventListener("click", (event) => event.target === $(id) && $(id).close());
}

// Laptops with a touch screen have both, so the last used pointer decides.
addEventListener("pointermove", (event) => document.documentElement.classList.toggle("mouse", event.pointerType === "mouse"), { passive: true });

holdMenu($("view"), {
  find: (node) => cards.get(node)?.item,
  run: (action, item) => (action === "save" ? salvage(item) : chooseHaul(item)),
});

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
  if (event.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName) && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    $("search").focus();
  }
});

// The logo and "Feed" lead back to the whole feed.
for (const link of document.querySelectorAll('.top a[href="#feed"]')) {
  link.addEventListener("click", () => {
    if (!query) return;
    query = $("search").value = "";
    if (currentView() === "feed") render();
  });
}

history.scrollRestoration = "manual";
let placing;
addEventListener("scroll", () => {
  clearTimeout(placing);
  placing = setTimeout(() => history.replaceState({ ...history.state, y: scrollY }, ""), 150);
}, { passive: true });
addEventListener("hashchange", () => {
  clearTimeout(placing);
  const y = history.state?.y ?? 0; // only known when going back
  history.replaceState({ ...history.state, inside: true, y }, "");
  render();
  scrollTo(0, y);
});
addEventListener("resize", () => ["feed", "hauls", "item"].includes(currentView()) && items.length && wanted() !== columns && grid());
render();
