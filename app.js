import { Repo } from "./extension/github.js?v=325d831a";
import { decode, distance, measures } from "./look.js?v=f1fe0f61";
import { headline, line } from "./headline.js?v=b44efd96";
import { hold } from "./touch.js?v=15d2f82b";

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

const storage = (name) => ({
  get: (key) => { try { return window[name].getItem(key); } catch { return null; } },
  set: (key, value) => { try { window[name].setItem(key, value); } catch { /* private mode */ } },
  drop: (key) => { try { window[name].removeItem(key); } catch { /* private mode */ } },
});
const store = storage("localStorage");
const session = storage("sessionStorage"); // only for this tab
let step = history.state?.id ?? crypto.randomUUID(); // where we are in the history

// With a token this device may save. It never leaves the browser except towards GitHub.
const connect = (token) => new Repo({ token, repo: "SaschaUlreich/dredged", branch: "main", api: (LOCAL && store.get("dredged:api")) || "https://api.github.com" });
let repo = store.get("dredged:token") ? connect(store.get("dredged:token")) : null;
const readSources = () => (repo ? repo.read("data/sources.json").catch(() => get(`${MAIN}data/sources.json`)) : get(`${MAIN}data/sources.json`));
const readSaved = () => (repo ? repo.read("data/hauls.json").catch(() => get(`${MAIN}data/hauls.json`)) : get(`${MAIN}data/hauls.json`));

const [feed, firstSaved, config, { kinds }, { looks }, { categories }] = await Promise.all([
  get(`${FEED}feed.json`).catch(() => ({ items: [], sources: {}, missing: true })),
  readSaved().catch(() => ({ items: [] })),
  readSources().catch(() => ({ packages: [] })),
  get(`${MAIN}data/kinds.json`).catch(() => ({ kinds: [] })),
  get(`${MAIN}data/looks.json`).catch(() => ({ looks: [] })),
  get(`${MAIN}data/categories.json`).catch(() => ({ categories: [] })),
]);

const packages = new Map(config.packages.map((p) => [p.id, p]));
const sources = new Map(config.packages.flatMap((p) => p.sources.filter((s) => !s.paused).map((s) => [s.id, { ...s, package: p }])));
const kindById = new Map(kinds.map((kind) => [kind.id, kind]));
const categoryById = new Map(categories.map((category) => [category.id, category]));
const categoryOf = (item, from) => (/^(the )?(top \d+|\d+ best|best )/i.test(item.title) ? "list" : from?.category ?? from?.package.category ?? null);
const moving = (item) => Boolean(item.video || item.motion);
const withMotion = (item) => (moving(item) && !item.kinds?.includes("motion") ? [...(item.kinds ?? []), "motion"] : item.kinds ?? []);
// The feed shows the smallest version that is sharp enough, the opened image the full one.
const lightOf = (item) => (item.small ? item.small : item.preview ? address(item.preview) : null);

const key = (url) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/[/#]+$/, "");
let saved = { items: [] };
const savedByUrl = new Map();
// A case study counts as one find: saving one of its images marks all of them. Only pages that
// collect the work of many keep their images apart.
const manyInOne = new Set(config.packages.flatMap((p) => p.sources).filter((s) => s.roundup).map((s) => key(s.url).split("/")[0]));
const unit = (url) => (manyInOne.has(key(url).split("/")[0]) ? key(url) : key(url.split("#")[0]));
const savedAs = (item) => savedByUrl.get(unit(item.url));

// Older finds were saved with their kind in front: "Icons: …".
const PREFIX = new RegExp(`^(${kinds.map((kind) => kind.name).join("|") || "-"}): `);
function setSaved(data) {
  saved = {
    items: data.items.map((item) => {
      const title = item.title.replace(PREFIX, "");
      return { ...item, title, image: /^https?:/.test(item.image) ? item.image : `${MAIN}${item.image}`, head: headline({ ...item, title }, item.maker) };
    }),
  };
  savedByUrl.clear();
  for (const item of saved.items) savedByUrl.set(unit(item.url), item);
}
setSaved(firstSaved);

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
      const entry = cards.get(target);
      const item = entry?.item;
      if (!item) return;
      const id = key(item.url);
      entry.seen = true;
      const count = (seenCount[id] ?? 0) + 1;
      delete seenCount[id]; // newest entries at the end, the oldest are dropped
      seenCount[id] = count;
      clearTimeout(writing);
      writing = setTimeout(() => store.set("dredged:views", JSON.stringify(Object.fromEntries(Object.entries(seenCount).slice(-3000)))), 400);
    }, 900));
  }
}, { threshold: 0.6 });
let cards = new Map(); // every visible card with its item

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
const address = (path) => (/^https?:/.test(path) ? path : `${FEED}${path}`);
const drawn = feed.items
  .filter((item) => item.sources.some((id) => sources.has(id)))
  .map((item) => ({
    ...item,
    image: /^https?:/.test(item.image) ? item.image : `${FEED}${item.image}`,
    from: sources.get(item.sources.find((id) => sources.has(id))),
    kinds: withMotion(item),
    light: lightOf(item),
    category: categoryOf(item, sources.get(item.sources.find((id) => sources.has(id)))),
    isNew: Boolean(lastSeen) && !item.older && item.foundAt > lastSeen,
    draw: draw(item),
  }))
  .map((item) => ({ ...item, head: headline(item, item.from.maker) }))
  .sort((a, b) => Math.min(timesSeen(a.url), 4) - Math.min(timesSeen(b.url), 4) || b.draw - a.draw);
// Articles are for reading, not for looking at. Case studies with a lot of text are both.
const LONG = 500; // words
const isArticle = (item) => item.category === "article";
const toRead = (item) => (isArticle(item) ? !(item.words < 120) : item.words >= LONG && item.category !== "website");
const visual = drawn.filter((item) => !isArticle(item) || !toRead(item));
const pinned = visual.filter((item) => item.pin);
const feedItems = [
  ...pinned,
  ...spread(visual.filter((item) => !item.pin && item.isNew)),
  ...spread(visual.filter((item) => !item.pin && !item.isNew)),
];
const written = (item) => item.date ?? item.time;
const reads = spread(drawn.filter(toRead).sort((a, b) => written(b).localeCompare(written(a))));

// Single images out of the projects: a business card, a poster, a hero section.
const fileOf = (part) => (part.video ?? part.image).split("?")[0].split("/").pop().replace(/[^\w.-]/g, "").slice(-60);
const kindNames = (ids) => (ids ?? []).map((id) => kindById.get(id)?.name).filter(Boolean).join(", ");
// Collections write "Icon set by Vlad Lypo" below their images.
const credited = (label) => {
  const [, name, maker] = label.match(/^(.{3,}?) by (.{2,40})$/i) ?? [null, label, null];
  return { name, what: null, maker };
};
const parts = drawn
  .flatMap((item) => [...(item.parts ?? []), ...(item.hero?.image ? [item.hero] : [])].map((part, index) => ({
    ...part,
    kinds: withMotion(part),
    light: lightOf(part),
    category: item.category,
    url: `${item.url.split("#")[0]}#${fileOf(part)}`,
    project: item.title,
    title: item.from.roundup && part.label ? part.label : item.title,
    head: item.from.roundup && part.label ? credited(part.label) : headline({ ...item, kinds: withMotion(part) }, item.from.maker),
    text: item.from.roundup ? item.title : part.label || item.text,
    image: address(part.image),
    from: item.from,
    sources: item.sources,
    date: item.date,
    dateKind: item.dateKind,
    part: true,
    draw: draw(item) / (1 + index / 4),
  })))
  .sort((a, b) => Math.min(timesSeen(a.url), 4) - Math.min(timesSeen(b.url), 4) || b.draw - a.draw);

// Pictures of an article only stand alone when they show something known, such as a poster.
const seenParts = parts.filter((part) => part.category !== "article" || part.kinds.some((id) => id !== "motion"));

// Projects and single images take turns; what is left of the images follows.
// Every few places something moves, as long as there is something.
function mix(list, extra) {
  const clips = spread(extra.filter(moving));
  const rest = spread(extra.filter((item) => !moving(item)));
  const top = list.filter((item) => item.pin).length;
  const result = list.flatMap((item, index) => {
    const single = index % 4 === 1 && clips.length ? clips.shift() : rest.shift() ?? clips.shift();
    return index >= top && single ? [item, single] : [item];
  });
  return [...result, ...spread([...rest, ...clips].sort((a, b) => b.draw - a.draw))];
}

// All images of a case study in the order of the page: the slides.
const pageOf = (item) => key(item.url.split("#")[0]);
const slidesByPage = new Map();
for (const item of drawn) if (item.parts?.length || item.hero?.image) slidesByPage.set(pageOf(item), [item]);
{
  const byUrl = new Map(parts.map((part) => [key(part.url), part]));
  for (const item of drawn) {
    const slides = slidesByPage.get(pageOf(item));
    if (!slides || slides[0] !== item) continue;
    for (const part of [...(item.hero?.image ? [item.hero] : []), ...(item.parts ?? [])]) {
      const found = byUrl.get(key(`${item.url.split("#")[0]}#${fileOf(part)}`));
      if (found && !slides.includes(found)) slides.push(found);
    }
  }
}
const slidesOf = (item) => {
  const slides = slidesByPage.get(pageOf(item)) ?? [];
  if (slides.includes(item)) return slides;
  // Collections show an image that may be part of the case study, too.
  const same = slides.findIndex((slide) => picture(slide) === picture(item));
  if (same >= 0) return slides.with(same, item);
  return [item, ...slides.slice(slides[0]?.part ? 0 : 1)];
};

// ---------- Search ----------

const fold = (text) => (text ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").toLowerCase();
let query = "";

const kindsByWord = new Map();
for (const kind of kinds) for (const word of [fold(kind.name), ...kind.words]) kindsByWord.set(word, [...(kindsByWord.get(word) ?? []), kind.id]);
const categoriesByWord = new Map(categories.flatMap((category) => category.words.map((word) => [word, category.id])));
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
      if (kindsByWord.has(word) || looksByWord.has(word) || categoriesByWord.has(word)) break;
    }
    at += Math.max(size, 1);
    if (!FILLERS.has(word)) result.push({ word, kinds: kindsByWord.get(word), look: looksByWord.get(word), category: categoriesByWord.get(word) });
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
      all: flat([item.title, item.text, item.head?.maker, item.url.split("#")[0], ...names].join(" ")),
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
function fits(item, { word, kinds: ids, look, category }) {
  const text = textsOf(item);
  let own = 0;
  if (ids?.some((id) => item.kinds?.includes(id))) own = 4;
  if (look) own = Math.max(own, lookScore(item, look) * 1.5);
  // "Case studies" means the projects, not each of their images.
  if (category && item.category === category) own = Math.max(own, item.part ? 0 : 4);
  if (own) return { own, score: own };
  if (category && item.category === category) return { own: 0, score: 0.5 };
  const known = ids || look || category;
  // Known words have to stand alone ("icon", not "iconic"), others may still be half typed.
  const forms = known ? [` ${word} `, ` ${word}s `] : [word, word.length > 5 ? word.replace(/(en|es|e|n|s)$/, "") : word].map((w) => (w.length > 4 ? w : ` ${w}`));
  const has = (where) => forms.some((form) => where.includes(form));
  if (!known && has(text.kind)) return { own: 3, score: 3 };
  if (has(text.label)) return { own: 2, score: 2 };
  if (has(text.title)) return { own: 0, score: 1.5 };
  return { own: 0, score: has(text.all) ? 0.5 : 0 };
}

// Every word has to fit. The order of the feed decides between equally good hits.
function search(list) {
  const words = tokens(query);
  if (!words.length) return list;
  const found = list
    .flatMap((item) => {
      const hits = words.map((word) => fits(item, word));
      if (hits.some((hit) => !hit.score)) return [];
      // Single images need a word about themselves, otherwise a project would flood the results.
      if (item.part && !hits.some((hit) => hit.own)) return [];
      return [{ item, score: Math.round(hits.reduce((sum, hit) => sum + hit.score, 0)) }];
    });
  // The best hits first, and among them every source takes its turn.
  const steps = Map.groupBy(found, ({ score }) => score);
  return [...steps.keys()].sort((a, b) => b - a).flatMap((score) => takeTurns(steps.get(score).map(({ item }) => item))).slice(0, 400);
}

const groupOf = (item) => item.from?.group ?? item.from?.id ?? item.site;
function takeTurns(list) {
  const rows = [...Map.groupBy(list, groupOf).values()];
  const result = [];
  for (let turn = 0; result.length < list.length; turn++) for (const row of rows) if (turn < row.length) result.push(row[turn]);
  return result;
}

// ---------- Similar ----------

const project = (item) => key(item.from?.roundup ? item.url : item.url.split("#")[0]);
const picture = (item) => (/[?&]url=/.test(item.image) ? item.image : item.image.split("?")[0]);
// Websites belong together, just like business cards.
const family = (item) => item.kinds?.[0] ?? (item.from?.hero ? "hero" : "project");
const everything = () => {
  const texts = reads.filter(isArticle);
  const inFeed = new Set([...feedItems, ...texts, ...parts].map((item) => key(item.url)));
  return [...feedItems, ...texts, ...parts, ...saved.items.filter((item) => !inFeed.has(key(item.url)))];
};

// What a project is about, from its title and text. Rare words say more than common ones.
let subjects = null;
function subjectOf(item) {
  if (!subjects) {
    const words = (it) => new Set(flat(`${it.project ?? it.title} ${it.text}`).split(" ").filter((w) => w.length > 3).map((w) => w.replace(/s$/, "")));
    const all = everything().map((it) => [it, words(it)]);
    const count = new Map();
    for (const [, set] of all) for (const word of set) count.set(word, (count.get(word) ?? 0) + 1);
    subjects = new Map(all.map(([it, set]) => {
      const weights = new Map([...set].filter((w) => count.get(w) > 1 && count.get(w) < all.length / 12).map((w) => [w, Math.log(all.length / count.get(w))]));
      const size = Math.hypot(...weights.values()) || 1;
      for (const [word, weight] of weights) weights.set(word, weight / size);
      return [key(it.url), weights];
    }));
  }
  return subjects.get(key(item.url)) ?? new Map();
}
const sameSubject = (a, b) => {
  let sum = 0;
  for (const [word, weight] of a) sum += weight * (b.get(word) ?? 0);
  return sum;
};

// Three views of "similar" take turns: the same kind of thing, the same subject, the same look.
function similar(item) {
  const look = decode(item.look);
  const mine = family(item);
  const about = subjectOf(item);
  const others = everything()
    .filter((other) => project(other) !== project(item) && picture(other) !== picture(item))
    .map((other) => {
      const theirs = decode(other.look);
      return { other, far: look && theirs ? distance(look, theirs) : 0.6, subject: sameSubject(about, subjectOf(other)), kin: family(other) === mine };
    });
  const lanes = {
    kin: others.filter((o) => o.kin).sort((a, b) => a.far - 0.35 * a.subject - (b.far - 0.35 * b.subject)),
    subject: others.filter((o) => o.subject > 0.12).sort((a, b) => b.subject - 0.5 * b.far - (a.subject - 0.5 * a.far)),
    look: others.filter((o) => o.far < 0.45).sort((a, b) => a.far - b.far),
  };
  const result = [];
  const projects = new Set();
  const pictures = new Set();
  const perGroup = new Map();
  const next = (lane) => {
    const recent = result.slice(-2).map(groupOf);
    const free = (o) => !projects.has(project(o.other)) && !pictures.has(picture(o.other)) && (perGroup.get(groupOf(o.other)) ?? 0) < 9;
    lanes[lane] = lanes[lane].filter(free);
    // Among the closest ones, a source that was not just shown goes first.
    const index = Math.max(0, lanes[lane].slice(0, 6).findIndex((o) => !recent.includes(groupOf(o.other))));
    const [pick] = lanes[lane].splice(index, 1);
    if (!pick) return;
    result.push(pick.other);
    projects.add(project(pick.other));
    pictures.add(picture(pick.other));
    perGroup.set(groupOf(pick.other), (perGroup.get(groupOf(pick.other)) ?? 0) + 1);
  };
  const order = ["kin", "look", "kin", "subject"];
  for (let turn = 0; turn < 60; turn++) next(order[turn % order.length]);
  return result;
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

// The page of a source, or of a studio wherever its work turned up.
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
const nameKey = (name) => fold(name).replace(/[^\p{L}\p{N}]/gu, "");
const byLink = (maker) => `#by/${encodeURIComponent(maker)}`;
const fromLink = (source) => (source.maker ? byLink(source.maker) : `#from/${encodeURIComponent(source.id)}`);
// Finds that sank out of the feed only know their site.
const sourceOf = (item) => item.from ?? [...sources.values()].find((source) => hostOf(source.url) === item.site);
const link = (href, textContent, className = "") => el("a", { href, textContent, className, draggable: false });
function origin(item) {
  const source = sourceOf(item);
  const maker = item.head?.maker;
  const known = [
    item.isNew && "New",
    item.kinds?.length && kindNames(item.kinds),
    maker && nameKey(maker) !== nameKey(source?.maker ?? source?.name ?? "") && link(byLink(maker), maker),
    source ? link(fromLink(source), source.name) : item.site,
    item.from && (savedAs(item) ? "saved" : sinks(item)),
  ].filter(Boolean);
  return el("span", {}, ...known.flatMap((part, index) => (index ? [" · ", part] : [part])));
}

let detailPaint = null;
const pathOf = (item) => `#item/${encodeURIComponent(key(item.url))}`;

// Remembers the place in the feed, so going back does not start at the top.
// Kept outside of the history: browsers draw the name of the tab again with every change there.
const places = JSON.parse(session.get("dredged:places") ?? "{}");
function rememberPlace(y = scrollY) {
  delete places[step];
  places[step] = { y, q: shownQuery }; // newest at the end
  session.set("dredged:places", JSON.stringify(Object.fromEntries(Object.entries(places).slice(-40))));
}
function open(item) {
  rememberPlace();
  location.hash = pathOf(item);
}

// What is known about an image, as tags that search for more of it.
function tagsOf(item) {
  const look = decode(item.look);
  const seen = look && measures(look);
  const fitting = seen ? looks.filter((rule) => Object.entries(rule.is).every(([name, [min, max]]) => seen[name] >= min && seen[name] <= max)) : [];
  const names = [categoryById.get(item.category)?.name, ...(item.kinds ?? []).map((id) => kindById.get(id)?.name), ...fitting.slice(0, 5).map((rule) => rule.words[0])].filter(Boolean);
  return [...new Set(names.map((name) => name.toLowerCase()))];
}
function searchFor(text) {
  query = $("search").value = text;
  rememberPlace();
  location.hash = "#feed";
}

// A clip without buttons on the picture: it plays by itself, a tap pauses it and shows the bar.
function player(slide, node) {
  const video = el("video", { muted: true, loop: true, playsInline: true, autoplay: !still.matches, src: slide.video, poster: slide.image, disablePictureInPicture: true });
  video.setAttribute("muted", "");
  const done = el("span");
  const bar = el("div", { className: "bar", role: "slider", tabIndex: 0 }, el("div", { className: "line" }, done));
  bar.setAttribute("aria-label", "Position in the clip");
  const sound = el("button", { type: "button", className: "sound" });
  const controls = el("div", { className: "controls" }, bar, sound);
  const paintSound = () => {
    sound.setAttribute("aria-label", video.muted ? "Sound on" : "Sound off");
    sound.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6v4H5l3.5 3V3L5 6z" />${video.muted ? '<path d="M11 6.2l3.4 3.6M14.4 6.2L11 9.8" />' : '<path d="M11 5.8a3 3 0 0 1 0 4.4M12.9 4a5.6 5.6 0 0 1 0 8" />'}</svg>`;
  };
  paintSound();
  let hiding = 0;
  let ticking = false;
  const reveal = () => {
    node.classList.add("in-use");
    if (!ticking) tick();
    clearTimeout(hiding);
    hiding = setTimeout(() => !video.paused && node.classList.remove("in-use"), 1800);
  };
  const toggle = () => {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
    reveal();
  };
  video.onclick = toggle;
  video.onpointermove = (event) => event.pointerType === "mouse" && reveal();
  video.onerror = () => { video.remove(); controls.remove(); };
  sound.onclick = () => { video.muted = !video.muted; paintSound(); reveal(); };
  const tick = () => {
    ticking = video.isConnected && node.classList.contains("in-use");
    if (!ticking) return;
    done.style.scale = `${video.duration ? video.currentTime / video.duration : 0} 1`;
    requestAnimationFrame(tick);
  };
  const seek = (event) => {
    const { left, width } = bar.getBoundingClientRect();
    if (video.duration) video.currentTime = Math.min(0.999, Math.max(0, (event.clientX - left) / width)) * video.duration;
    reveal();
  };
  bar.onpointerdown = (event) => { bar.setPointerCapture(event.pointerId); seek(event); };
  bar.onpointermove = (event) => bar.hasPointerCapture(event.pointerId) && seek(event);
  bar.onkeydown = (event) => {
    if (!/^Arrow(Left|Right)$/.test(event.key)) return;
    event.stopPropagation();
    video.currentTime = Math.max(0, video.currentTime + (event.key === "ArrowLeft" ? -1 : 1));
    reveal();
  };
  return [video, controls];
}

// One button: a click saves, another one takes it back.
const DISK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.8 2.8h8.4l2 2v8.4H2.8z" /><path d="M5.2 2.8v3.4h5V2.8M4.8 13.2V9h6.4v4.2" /></svg>';
function saver(itemNow) {
  const name = el("span");
  const node = el("button", { type: "button", className: "saver", onclick: () => salvage(itemNow()) }, name);
  node.insertAdjacentHTML("afterbegin", DISK);
  const paint = () => {
    const on = Boolean(savedAs(itemNow()));
    name.textContent = on ? "Saved" : "Save";
    node.setAttribute("aria-pressed", on);
  };
  return { node, paint };
}

// Touch and trackpad scroll a strip by themselves. The mouse gets to pull it, with a run-out.
// Returns a function that tells when it was last moved by hand.
function glide(strip) {
  let moved = -Infinity;
  let grip = null;
  let frame = 0;
  let pulledAlong = false;
  const byHand = () => (moved = performance.now());
  strip.addEventListener("wheel", (event) => { cancelAnimationFrame(frame); if (event.deltaX) byHand(); }, { passive: true });
  strip.addEventListener("touchmove", byHand, { passive: true });
  strip.addEventListener("pointerdown", (event) => {
    cancelAnimationFrame(frame);
    pulledAlong = false;
    if (event.pointerType === "mouse" && !event.button) grip = { x: event.clientX, from: strip.scrollLeft, on: false, trail: [] };
  });
  strip.addEventListener("pointermove", (event) => {
    if (!grip) return;
    if (!event.buttons) return void (grip = null); // let go outside the window
    const way = event.clientX - grip.x;
    if (!grip.on && Math.abs(way) < 5) return;
    if (!grip.on) strip.setPointerCapture(event.pointerId);
    grip.on = pulledAlong = true;
    grip.trail = [...grip.trail.filter(([time]) => event.timeStamp - time < 80), [event.timeStamp, event.clientX]];
    strip.scrollTo({ left: grip.from - way, behavior: "instant" });
    byHand();
  });
  const drop = (event) => {
    const trail = grip?.on ? grip.trail.filter(([time]) => event.timeStamp - time < 80) : [];
    grip = null;
    if (trail.length < 2 || still.matches) return;
    let speed = (trail[0][1] - trail.at(-1)[1]) / Math.max(1, trail.at(-1)[0] - trail[0][0]); // px per ms
    let left = strip.scrollLeft;
    let last = performance.now();
    const roll = (time) => {
      const step = Math.min(40, Math.max(0, time - last));
      last = time;
      left += speed * step;
      speed *= Math.exp(-step / 325);
      strip.scrollTo({ left, behavior: "instant" });
      byHand();
      if (Math.abs(speed) > 0.02 && left > 0 && left < strip.scrollWidth - strip.clientWidth) frame = requestAnimationFrame(roll);
    };
    frame = requestAnimationFrame(roll);
  };
  strip.addEventListener("pointerup", drop);
  strip.addEventListener("pointercancel", drop);
  // Letting go after pulling is no click on a thumbnail.
  strip.addEventListener("click", (event) => { if (pulledAlong && event.detail) { event.preventDefault(); event.stopPropagation(); } }, { capture: true });
  return () => moved;
}

const BACK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M7 3L2.5 8 7 13M2.5 8h11" /></svg>';
function focus(item) {
  const button = (className, textContent, onclick) => el("button", { type: "button", className, textContent, onclick });
  const slides = slidesOf(item);
  let current = Math.max(0, slides.indexOf(item));
  const now = () => slides[current];

  // Every slide starts with the light image, which the feed has loaded already. The full one
  // takes its place once it is unpacked, and only while nothing moves.
  const track = el("div", { className: "track" }, ...slides.map((slide) => {
    const image = el("img", { alt: "", referrerPolicy: "no-referrer", draggable: false, decoding: "async" });
    if (slide.light) image.src = slide.light;
    return el("div", { className: "slide" }, image);
  }));
  const loaded = new Set();
  const waiting = new Map();
  const swap = () => {
    for (const [index, full] of waiting) track.children[index].querySelector("img").replaceWith(full);
    waiting.clear();
  };
  const load = async (index) => {
    const slide = slides[index];
    if (!slide || loaded.has(index)) return;
    loaded.add(index);
    for (const src of [slide.image, slide.original].filter(Boolean)) {
      const full = el("img", { alt: "", referrerPolicy: "no-referrer", draggable: false, src });
      try {
        await full.decode();
      } catch {
        continue; // not there or broken, the light one stays
      }
      waiting.set(index, full);
      if (!moving && !drag) swap();
      return;
    }
  };
  const count = el("span", { className: "badge" });
  const arrow = (step, label, path) => {
    const node = button(`arrow ${step < 0 ? "previous" : "next"}`, "", () => slideBy(step));
    node.setAttribute("aria-label", label);
    node.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}" /></svg>`;
    return node;
  };
  const arrows = slides.length > 1 ? [arrow(-1, "Previous image", "M10 3L5 8l5 5"), arrow(1, "Next image", "M6 3l5 5-5 5")] : [];
  const slider = el("div", { className: "slider" }, track, ...arrows, slides.length > 1 && count);
  const thumbs = slides.map((slide, index) => {
    const image = el("img", { alt: slide.title, loading: "lazy", decoding: "async", draggable: false, referrerPolicy: "no-referrer", src: slide.light ?? slide.image });
    return el("button", { type: "button", title: slide.title, onclick: () => go(index) }, image);
  });

  const meta = el("p", { className: "meta" });
  const title = el("h2");
  const text = el("p");
  const tags = el("div", { className: "tags" });
  const original = el("a", { className: "button", target: "_blank", rel: "noopener noreferrer", textContent: "Open original" });
  const save = saver(now);
  const back = button("back", "", () => (history.state?.inside ? history.back() : (location.hash = "#feed")));
  back.setAttribute("aria-label", "Back");
  back.innerHTML = BACK;

  detailPaint = () => {
    meta.replaceChildren(origin(now()), stamp(now()) ?? "");
    save.paint();
  };
  // One height for the whole case study, so nothing on the page jumps from slide to slide.
  // It follows the usual shape of the images; the few others are shown whole inside it.
  const shapes = slides.map((slide) => (slide.height || 3) / (slide.width || 4)).sort((a, b) => a - b);
  const stage = slides.length > 1 ? Math.min(1.2, Math.max(0.56, shapes[Math.floor(shapes.length / 2)])) : shapes[0];
  const fit = () => {
    slider.style.height = `${Math.round(Math.min(slider.clientWidth * stage, innerHeight * 0.76))}px`;
  };
  const strip = el("div", { className: "siblings" }, ...thumbs);
  const stripMoved = glide(strip);
  const mark = (index) => thumbs.forEach((thumb, i) => thumb.setAttribute("aria-current", i === index));
  // The strip follows the slider, but only to a thumbnail that is out of sight, and never
  // while someone is moving the strip themselves.
  const follow = (behavior = still.matches ? "auto" : "smooth") => {
    const { offsetLeft, offsetWidth } = thumbs[current];
    const left = offsetLeft - strip.offsetLeft;
    const seen = left >= strip.scrollLeft && left + offsetWidth <= strip.scrollLeft + strip.clientWidth;
    if (seen || performance.now() - stripMoved() < 1200) return;
    strip.scrollTo({ left: left - (strip.clientWidth - offsetWidth) / 2, behavior });
  };
  const body = el("div", { className: "focus-body" });
  const show = () => {
    const slide = now();
    title.textContent = slide.title;
    text.textContent = slide.text ?? "";
    text.hidden = !slide.text;
    original.href = web(slide.url);
    count.textContent = `${current + 1}/${slides.length}`;
    tags.replaceChildren(...tagsOf(slide).map((name) => button("", name, () => searchFor(name))));
    mark(current);
    for (const [index, arrowNode] of arrows.entries()) arrowNode.disabled = index ? current === slides.length - 1 : current === 0;
    // Only the slide in view plays.
    [...track.children].forEach((node, index) => {
      const film = node.querySelector("video");
      if (index !== current) return void node.querySelectorAll("video,.controls").forEach((part) => part.remove());
      if (!slides[index].video || film) return;
      node.append(...player(slides[index], node));
    });
    detailPaint();
    // The text below never gets shorter, otherwise everything under it would move.
    if (body.isConnected) body.style.minHeight = `${body.offsetHeight}px`;
    if (strip.isConnected) follow();
    for (const index of [current, current + 1, current - 1, current + 2]) load(index);
  };

  let aim = current; // where it is heading, so fast swipes and clicks add up
  let moving = false;
  let timer = 0;
  const put = (index, offset = 0, ms = 0) => {
    track.style.transition = ms ? `transform ${ms}ms cubic-bezier(0.2, 0.75, 0.25, 1)` : "none";
    track.style.transform = `translate3d(calc(${-100 * index}% + ${offset}px), 0, 0)`;
  };
  const start = () => {
    if (!moving) hush(true); // everything else on the page holds still
    moving = true;
  };
  const settled = () => {
    if (drag) return; // a finger is down: changing what lies under it would end its swipe
    moving = false;
    hush(false);
    swap();
    if (aim === current) return;
    current = aim;
    show();
  };
  let drag = null;
  const go = (index, ms = 340) => {
    aim = Math.min(slides.length - 1, Math.max(0, index));
    start();
    count.textContent = `${aim + 1}/${slides.length}`;
    mark(aim);
    put(aim, 0, still.matches ? 0 : ms);
    clearTimeout(timer);
    timer = setTimeout(settled, still.matches ? 0 : ms + 20);
  };
  slideBy = (by) => go(aim + by);

  // Finger or mouse: the image follows, on letting go it moves on by exactly one or returns.
  // Whether a finger scrolls the page instead is up to the browser, it then cancels the pointer.
  let dragged = false;
  track.addEventListener("pointerdown", (event) => {
    if (slides.length < 2 || event.button || event.target.closest(".controls")) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, on: false, way: 0, trail: [[event.timeStamp, event.clientX]] };
  });
  track.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    if (event.pointerType === "mouse" && !event.buttons) return release(event); // let go outside the window
    const way = event.clientX - drag.x;
    if (!drag.on) {
      if (Math.abs(way) < 5 || Math.abs(way) < Math.abs(event.clientY - drag.y) * 0.6) return;
      // Caught in flight: it goes on from where it is right now.
      const width = track.clientWidth;
      clearTimeout(timer);
      Object.assign(drag, { on: true, width, skip: way, from: new DOMMatrixReadOnly(getComputedStyle(track).transform).m41 + aim * width });
      track.setPointerCapture(event.pointerId);
      start();
    }
    const shift = drag.from + way - drag.skip;
    const edge = (aim === 0 && shift > 0) || (aim === slides.length - 1 && shift < 0);
    drag.way = way;
    drag.trail = [...drag.trail.filter(([time]) => event.timeStamp - time < 100), [event.timeStamp, event.clientX]];
    put(aim, edge ? shift * 0.3 : shift);
  });
  const release = (event) => {
    if (drag?.id !== event.pointerId) return;
    const { x, on, trail } = drag;
    let { way, width } = drag;
    drag = null;
    // A flick can be so short that the browser reports no way at all before the end.
    if (event.type === "pointerup") {
      way = event.clientX - x;
      trail.push([event.timeStamp, event.clientX]);
    }
    if (!on && Math.abs(way) < 12) {
      if (aim !== current || waiting.size) { clearTimeout(timer); timer = setTimeout(settled, 60); }
      return;
    }
    width ??= track.clientWidth;
    dragged = true;
    setTimeout(() => (dragged = false));
    const recent = trail.filter(([time]) => event.timeStamp - time < 120);
    const [[t0, x0], [t1, x1]] = [recent[0] ?? trail.at(-1), trail.at(-1)];
    const speed = t1 > t0 ? (x1 - x0) / (t1 - t0) : 0;
    const back = speed && Math.sign(speed) !== Math.sign(way) && Math.abs(speed) > 0.15;
    const flick = !back && Math.abs(speed) > 0.12 && Math.abs(way) > 10;
    const by = flick || (!back && Math.abs(way) > Math.min(70, width * 0.15)) ? -Math.sign(way) : 0;
    go(aim + by, flick ? Math.max(200, Math.min(340, (width - Math.abs(way)) / Math.abs(speed))) : 300);
  };
  track.addEventListener("pointerup", release);
  track.addEventListener("pointercancel", release);
  track.addEventListener("click", (event) => { if (dragged) { event.preventDefault(); event.stopPropagation(); } }, { capture: true });

  // Trackpad: one swipe is one image, however long it rolls on. Rolling only gets weaker, so
  // when it picks up again or turns around, that is the next swipe.
  const wheel = { at: 0, low: Infinity, rising: 0, last: 0, sum: 0, fired: 0, done: false };
  slider.addEventListener("wheel", (event) => {
    const size = Math.abs(event.deltaX);
    if (slides.length < 2 || size <= Math.abs(event.deltaY)) return;
    event.preventDefault();
    const time = event.timeStamp;
    const way = Math.sign(event.deltaX);
    wheel.rising = size > wheel.last && size > wheel.low * 1.3 + 3 ? wheel.rising + 1 : size < wheel.last ? 0 : wheel.rising;
    const again = wheel.done && time - wheel.fired > 180 && (wheel.rising >= 2 || way !== wheel.way);
    if (time - wheel.at > 120 || again) Object.assign(wheel, { sum: 0, done: false, rising: 0, low: Infinity });
    if (wheel.done && time - wheel.fired > 120) wheel.low = Math.min(wheel.low, size);
    Object.assign(wheel, { at: time, last: size });
    if (wheel.done) return;
    wheel.sum += event.deltaX;
    if (Math.abs(wheel.sum) < 16) return;
    Object.assign(wheel, { done: true, fired: time, way });
    go(aim + Math.sign(wheel.sum));
  }, { passive: false });

  let width = 0;
  settle = (again = false) => {
    if (slider.clientWidth === width && !again) return; // only the address bar moved
    width = slider.clientWidth;
    fit();
    if (strip.isConnected) follow("instant");
    put(current);
    track.children[current].querySelector("video")?.play().catch(() => {});
  };
  body.append(meta, title, text, tags, el("div", { className: "actions" }, back, save.node, original));
  show();
  return el("section", { className: "focus" }, slider, slides.length > 1 && strip, body);
}
// Set by the opened page.
let slideBy = () => {};
let settle = () => {};

const shape = (item) => Math.min(1.5, Math.max(0.5, item.height / item.width || 0.66));

// Clips play while they are well in view, only a few at once and never on saved data.
const still = matchMedia("(prefers-reduced-motion: reduce)");
const sparing = () => still.matches || navigator.connection?.saveData;
const AT_ONCE = matchMedia("(max-width: 560px)").matches ? 2 : 4;
const inView = new Set();
const stop = (frame) => {
  frame.querySelector("video")?.remove();
  frame.playing = false;
};
function play(frame) {
  if (frame.playing) return;
  frame.playing = true;
  const video = el("video", { muted: true, loop: true, playsInline: true, src: frame.clip.video, disablePictureInPicture: true });
  video.setAttribute("muted", "");
  video.oncanplay = () => video.classList.add("ready");
  video.onerror = () => video.remove();
  frame.append(video);
  video.play().catch(() => {});
}
function conduct() {
  let free = AT_ONCE;
  for (const frame of inView) {
    if (!frame.isConnected) inView.delete(frame);
    else if (free > 0 && (frame.clip.bytes || 0) < 15e6) free--, play(frame);
    else stop(frame);
  }
}
const hush = (quiet) => {
  for (const frame of inView) {
    const video = frame.querySelector("video");
    if (quiet) video?.pause();
    else video?.play().catch(() => {});
  }
};
const clips = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting && !sparing()) inView.add(target);
    else inView.delete(target), stop(target);
  }
  conduct();
}, { threshold: 0.6 });

function card(item) {
  const image = el("img", { alt: "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer", draggable: false });
  const frame = el("span", { className: "frame" }, image, item.pin && el("span", { className: "pin", textContent: item.pin }));
  frame.style.aspectRatio = `1 / ${shape(item)}`;
  if (moving(item)) {
    const badge = el("span", { className: "badge" });
    badge.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.5v9l7-4.5z" /></svg>';
    frame.append(badge);
  }
  if (item.video) clips.observe(Object.assign(frame, { clip: item }));
  const save = saver(() => item);
  const opener = el("button", { type: "button", className: "open", onclick: () => open(item) }, frame);
  opener.setAttribute("aria-label", line(item.head));
  const node = el("article", { className: "card" },
    opener,
    el("div", { className: "caption" },
      el("span", { className: "title", textContent: line({ ...item.head, maker: null }), title: item.title, onclick: () => open(item) }),
      item.head.maker && link(byLink(item.head.maker), item.head.maker, "by")),
    el("div", { className: "tools" }, save.node),
  );
  save.paint();
  cards.set(node, { item, paint: save.paint });
  watcher.observe(node);

  const sources = [item.light, item.image, item.original].filter(Boolean);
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
let head = null; // the opened image, if there is one
let columns = 0;
const wanted = () => Math.max(2, Math.min(5, Math.floor(document.documentElement.clientWidth / 300)));

const holdable = hold({ find: (node) => cards.get(node)?.item, run: (item) => salvage(item) });

let filler = new IntersectionObserver(() => {});
let addMore = () => {};
const IOS = "standalone" in navigator && navigator.maxTouchPoints > 0;
// Started from the home screen, without a browser around it.
const asApp = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
document.documentElement.classList.toggle("app", Boolean(asApp));
document.documentElement.classList.toggle("ios", IOS);
// The wordmark stands on the lower edge of the hero, as wide as the page. Scrolling carries it
// up; once it touches the top, the images press it together until only "D." is left in its box.
// Measured in the font, as parts of its size:
const RISE = 0.72; // from the baseline to the top of the d
const DROP = 0.232; // from the baseline to the bottom of the g
const LINE = 0.95; // from the top of the text box to the baseline
const INSET = 0.051; // empty space left of the D
const INK = 3.641; // width of the whole word
const REST = 3.049; // width of "redged"
const SMALL = 22;
const BOX = 38;
const AIR = 14; // between the word and the images
let big = 0; // its largest size, measured when the window changes
let hero = 0;
let measured = "";
let pulled = () => 0;
const coarse = matchMedia("(pointer: coarse)");
function wordmark() {
  const [word, rest, dot] = [".word", ".rest", ".dot"].map((name) => $("brand").querySelector(name));
  const page = document.documentElement.clientWidth;
  // On phones the height changes with every address bar and keyboard, only the width counts.
  const now = coarse.matches ? `${page}` : `${page} ${innerHeight}`;
  const { offsetTop: top, offsetLeft: left } = $("brand");
  if (measured !== now) {
    measured = now;
    hero = Math.round(innerHeight * 0.66);
    big = Math.min((page - 2 * left) / INK, (hero - AIR - top) / (RISE + DROP));
    word.style.fontSize = `${big}px`;
    document.documentElement.style.setProperty("--hero", `${hero}px`);
  }
  const start = document.body.classList.contains("start");
  const floor = start ? hero - AIR - Math.max(0, scrollY) - top : 0; // where the images begin
  const size = start ? Math.min(big, Math.max(SMALL, floor / (RISE + DROP))) : SMALL;
  const p = (big - size) / (big - SMALL);
  const mix = (a, b) => a + (b - a) * p;
  const pull = pulled();
  const stretch = 1 + (pull / (big * (RISE + DROP))) * (1 - p); // pulling draws the word out
  // In the box the letter sits in the middle, a little lower than the squeeze would leave it.
  const base = Math.max(floor, (RISE + DROP) * size) + pull - DROP * size * stretch + p * ((BOX + 0.7 * SMALL) / 2 - RISE * SMALL);
  const x = mix(-INSET * size, (BOX - 0.782 * SMALL) / 2 - INSET * SMALL);
  word.style.transform = `translate(${x}px, ${base - LINE * size * stretch}px) scale(${size / big}, ${(size / big) * stretch})`;
  // The dot eats the letters from the right.
  const t = Math.min(1, Math.max(0, (p - 0.2) / 0.75));
  const eaten = t * t * (3 - 2 * t);
  rest.style.clipPath = `inset(-20% ${eaten * 100}% -30% -5%)`;
  dot.style.transform = `translateX(${(1 - eaten) * REST}em) scale(${Math.min(1, eaten * 14)})`;
  $("brand").style.translate = p === 1 && pull ? `0 ${pull * -0.5}px` : "";
  if (asApp) $("view").style.translate = pull ? `0 ${pull}px` : "";
  $("brand").classList.toggle("boxed", p > 0.985);
  document.body.classList.toggle("scrolled", scrollY > 8 && p > 0.6);
}
addEventListener("scroll", wordmark, { passive: true });
addEventListener("resize", wordmark);

// The rim of the glass as a map: every pixel says how far to look inwards for what it shows.
const BENDS = "chrome" in window && CSS.supports("backdrop-filter", "url(#x)");
function lens(node, rim, strength) {
  const { offsetWidth: w, offsetHeight: h } = node;
  const id = `lens-${w}-${h}`;
  if (!w || node.lens === id) return;
  node.lens = id;
  const r = Math.min(parseFloat(getComputedStyle(node).borderTopLeftRadius), w / 2, h / 2);
  const canvas = el("canvas", { width: w, height: h });
  const pen = canvas.getContext("2d");
  const map = pen.createImageData(w, h);
  for (let y = 0, at = 0; y < h; y++) {
    for (let x = 0; x < w; x++, at += 4) {
      const [px, py] = [x + 0.5 - w / 2, y + 0.5 - h / 2];
      const [qx, qy] = [Math.abs(px) - w / 2 + r, Math.abs(py) - h / 2 + r];
      const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
      const depth = r - out - Math.min(Math.max(qx, qy), 0);
      const t = Math.min(1, Math.max(0, 1 - depth / rim));
      const bend = 1 - Math.sqrt(1 - t * t); // the curve of a rounded edge
      const [nx, ny] = out > 0 ? [Math.max(qx, 0) / out, Math.max(qy, 0) / out] : qx > qy ? [1, 0] : [0, 1];
      map.data[at] = 127.5 - 127.5 * bend * nx * Math.sign(px);
      map.data[at + 1] = 127.5 - 127.5 * bend * ny * Math.sign(py);
      map.data[at + 2] = 127;
      map.data[at + 3] = 255;
    }
  }
  pen.putImageData(map, 0, 0);
  document.getElementById(node.id ? `${node.id}-lens` : "brand-lens")?.remove();
  document.body.insertAdjacentHTML("beforeend", `<svg id="${node.id || "brand"}-lens" width="0" height="0" style="position:absolute" aria-hidden="true"><filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
    <feGaussianBlur in="SourceGraphic" stdDeviation="1.6" result="soft" /><feImage href="${canvas.toDataURL()}" x="0" y="0" width="${w}" height="${h}" result="map" /><feDisplacementMap in="soft" in2="map" scale="${strength * 2}" xChannelSelector="R" yChannelSelector="G" /></filter></svg>`);
  node.style.setProperty("--lens", `url(#${id})`);
}
if (BENDS) {
  document.documentElement.classList.add("bends");
  const glass = new ResizeObserver(() => {
    lens($("dock"), 24, 52);
    lens($("brand").querySelector("a"), 15, 24);
  });
  glass.observe($("dock"));
}

// Something to read: headline first, the picture small. It opens the original right away.
const minutes = (item) => (item.words ? `${Math.max(1, Math.round(item.words / 220))} min read` : "");
function reading(item) {
  const save = saver(() => item);
  const frame = el("span", { className: "frame" }, el("img", { src: item.light ?? item.image, alt: "", loading: "lazy", decoding: "async", draggable: false }));
  frame.firstChild.onerror = () => frame.remove();
  const meta = el("div", { className: "meta" },
    el("span", {}, item.isNew ? "New · " : "", link(fromLink(item.from), item.from.name), minutes(item) && ` · ${minutes(item)}`), stamp(item));
  const outside = { href: web(item.url), target: "_blank", rel: "noopener noreferrer", draggable: false };
  const node = el("article", { className: "card read" },
    el("div", { className: "words" }, meta,
      el("a", { className: "open", ...outside }, el("strong", { textContent: item.title }), el("span", { className: "teaser", textContent: item.text }))),
    el("a", { ...outside, tabIndex: -1, ariaHidden: "true" }, frame),
    el("div", { className: "tools" }, save.node));
  save.paint();
  cards.set(node, { item, paint: save.paint });
  watcher.observe(node);
  return node;
}
function list() {
  cards = new Map();
  rest();
  columns = 1;
  const board = el("div", { className: "reads" }, ...items.map(reading));
  holdable(board);
  $("view").replaceChildren(board, el("div", { className: "more" }));
}

// ---------- Pages of sources and studios ----------

let banner = null; // stands above the grid
const some = (count, name) => count && `${count} ${name}${count === 1 ? "" : "s"}`;

// Collections of one site lead to each other: BP&O Logotypes, BP&O Posters, …
function relatives(source) {
  const start = source.id.split("-")[0];
  const near = (other) => hostOf(other.url) === hostOf(source.url) || [other, source].some(({ url }) => hostOf(url) === "feeds.feedburner.com");
  const list = [...sources.values()].filter((other) => other.id.split("-")[0] === start && near(other));
  if (list.length < 2) return null;
  const root = list.find((other) => list.every(({ name }) => name.startsWith(other.name)))?.name;
  const strip = el("nav", { className: "relatives" }, ...list.map((other) => {
    const node = link(fromLink(other), root && other.name !== root ? other.name.slice(root.length).trim() : other.name);
    if (other === source) node.setAttribute("aria-current", "page");
    return node;
  }));
  strip.setAttribute("aria-label", "More from this site");
  glide(strip);
  return strip;
}

function profile(name, belongs, source) {
  const inFeed = new Set(drawn.map((item) => key(item.url)));
  const projects = [...drawn, ...saved.items.filter((item) => !inFeed.has(key(item.url)))].filter(belongs)
    .sort((a, b) => (written(b) ?? "").localeCompare(written(a) ?? ""));
  const shown = new Set(projects.map(picture));
  // The images follow their projects, each one only once.
  const order = new Map(projects.map((item, index) => [pageOf(item), index]));
  const images = parts.filter(belongs)
    .sort((a, b) => (order.get(pageOf(a)) ?? 1e4) - (order.get(pageOf(b)) ?? 1e4))
    .filter((item) => !source?.kind || item.kinds?.includes(source.kind)) // a collection of logos shows logos only
    .filter((item) => !shown.has(picture(item)) && shown.add(picture(item)));
  if (!projects.length && !images.length) return empty("Nothing here at the moment.", "The finds of this source have sunk, or it has not been pulled yet.");

  const back = el("button", { type: "button", className: "back", onclick: () => (history.state?.inside ? history.back() : (location.hash = "#feed")) });
  back.setAttribute("aria-label", "Back");
  back.innerHTML = BACK;
  const texts = projects.filter(isArticle).length;
  // A feed has an address of its own, its first entry knows the real one.
  const site = source && (hostOf(source.url) === "feeds.feedburner.com" ? null : source.url);
  const place = site && (source.kind ? site : new URL(site).origin);
  banner = el("header", { className: currentView() === "by" ? "profile own" : "profile" },
    el("h2", { textContent: name }),
    el("p", { textContent: [some(projects.length - texts, "project"), some(texts, "article"), some(images.length, projects.length ? "more image" : "image")].filter(Boolean).join(" · ") }),
    el("div", { className: "actions" }, back, place && el("a", { className: "button", href: place, target: "_blank", rel: "noopener noreferrer", textContent: hostOf(place) })),
    source && !source.maker && relatives(source));
  items = search([...projects, ...images]);
  grid();
  const current = banner.querySelector("[aria-current]");
  if (current) current.parentNode.scrollLeft = current.offsetLeft - current.parentNode.offsetLeft - 40;
  if (!items.length) $("view").append(el("p", { className: "empty" }, `Nothing here fits "${query}".`));
}

let shownQuery = "";
let place = 0; // where the page will be scrolled to

function grid() {
  cards = new Map();
  rest();
  columns = wanted();
  const width = $("view").clientWidth / columns;
  const stacks = Array.from({ length: columns }, () => ({ node: el("div", { className: "column" }), height: 0 }));
  const nodes = stacks.map((stack) => stack.node);
  nodes.forEach(holdable);
  let board = null;
  if (head) {
    // The opened image takes two columns, similar ones start right beside it.
    const { item } = head;
    const height = Math.min((2 * width * item.height) / item.width || width, innerHeight * 0.76);
    stacks[0].height = stacks[1].height = (height + 330) / width;
    const left = el("div", { className: "opened" }, focus(item), el("div", { className: "grid" }, ...nodes.slice(0, 2)));
    board = el("div", { className: "grid" }, left, ...nodes.slice(2));
  } else {
    board = el("div", { className: "grid" }, ...nodes);
  }

  // The feed is long: cards are added while scrolling.
  const list = items;
  const more = el("div", { className: "more" });
  let shown = 0;
  const fill = (until) => {
    while (shown < list.length && Math.min(...stacks.map((stack) => stack.height)) * width < until) {
      const item = list[shown++];
      const stack = stacks.reduce((a, b) => (b.height < a.height - 0.01 ? b : a));
      stack.node.append(card(item));
      stack.height += shape(item) + 34 / width; // the title and the gap
    }
  };
  fill(place + innerHeight * 3);
  $("view").replaceChildren(board, more);
  if (banner) $("view").prepend(banner);
  if (head) settle();
  addMore = () => fill(scrollY + innerHeight * 5);
  watch(more);
}
// Everything that observes the page, off and on again.
function rest() {
  watcher.disconnect();
  clips.disconnect();
  inView.forEach(stop);
  inView.clear();
  filler.disconnect();
}
function watch(more) {
  filler = new IntersectionObserver(([entry]) => entry.isIntersecting && addMore(), { rootMargin: "200% 0px" });
  filler.observe(more);
}
addEventListener("scroll", () => addMore(), { passive: true });

const empty = (text, hint) => $("view").replaceChildren(el("p", { className: "empty" }, text, el("small", { textContent: hint })));

const nothing = () => empty(`Nothing found for “${query}”.`, "Try what it is (icons, posters, case studies, animations), how it looks (dark, friendly, minimal, red) or a name.");

// Changes to the sources are collected here until they are saved.
const copyOf = (data) => structuredClone({ ...data, settings: { keep: 20, sinkAfterDays: 10, ...data.settings } });
let draft = copyOf(config);
let dirty = false;
const changed = () => {
  dirty = true;
  if ($("savebar")) $("savebar").hidden = false;
};

const listOf = (data) => new Map(data.packages.flatMap((p) => p.sources.map((s) => [s.id, { name: s.name, state: JSON.stringify([p.id, s]) }])));
async function saveSources() {
  const old = listOf(config);
  try {
    let written;
    await repo.commit(async (read) => {
      const now = await read("data/sources.json");
      const next = structuredClone(draft);
      // Sources the plugin added in the meantime are kept.
      for (const pack of now.packages) {
        const fresh = pack.sources.filter((s) => !old.has(s.id) && !listOf(next).has(s.id));
        if (fresh.length) (next.packages.find((p) => p.id === pack.id) ?? next.packages[next.packages.push({ ...pack, sources: [] }) - 1]).sources.push(...fresh);
      }
      const neu = listOf(next);
      const lines = [
        ...[...neu].filter(([id]) => !old.has(id)).map(([, s]) => `Added: ${s.name};`),
        ...[...old].filter(([id]) => !neu.has(id)).map(([, s]) => `Removed: ${s.name};`),
        ...[...neu].filter(([id, s]) => old.has(id) && old.get(id).state !== s.state).map(([, s]) => `Changed: ${s.name};`),
      ];
      if (JSON.stringify(copyOf(config).settings) !== JSON.stringify(next.settings)) lines.push(`Items per source: ${next.settings.keep}, days until finds sink: ${next.settings.sinkAfterDays};`);
      written = next;
      return { message: `Sources adjusted: ${lines.length} ${lines.length === 1 ? "change" : "changes"}\n\n${lines.join("\n")}`, files: [{ path: "data/sources.json", json: next }] };
    });
    Object.assign(config, written);
    draft = copyOf(config);
    dirty = false;
    if (currentView() === "sources") render();
    toast("Saved. A pull starts now, the feed follows in a few minutes.");
  } catch (error) {
    toast(`Not saved. ${error.message}`, "Try again", saveSources);
  }
}

const QUIET = /unreachable|asked for a break|no entries found/; // passes by itself

// A page below the settings: its name and the way back.
function pageHead(name) {
  const back = el("button", { type: "button", className: "back", onclick: () => (history.state?.from === "settings" ? history.back() : (location.hash = "#settings")) });
  back.setAttribute("aria-label", "Back to settings");
  back.innerHTML = BACK;
  return el("div", { className: "page" }, back, el("h2", { textContent: name }));
}

const themeNow = () => store.get("dredged:theme") ?? "light";
const night = matchMedia("(prefers-color-scheme: dark)");
function paintTheme() {
  const theme = themeNow() === "auto" ? (night.matches ? "dark" : "light") : themeNow();
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === "dark" ? "#0d1719" : "#ffffff";
}
night.addEventListener("change", paintTheme);
paintTheme();

const argument = () => decodeURIComponent(location.hash.split("/").slice(1).join("/"));
const views = {
  from() {
    const source = sources.get(argument());
    if (!source) return empty("This source is gone.", "It was paused or removed.");
    profile(source.name, (item) => (item.sources ?? []).includes(source.id), source);
  },
  by() {
    const wantedName = nameKey(argument());
    const makes = (item) => item.head?.maker && nameKey(item.head.maker) === wantedName;
    const source = [...sources.values()].find((s) => s.maker && nameKey(s.maker) === wantedName);
    const name = source?.maker ?? drawn.find(makes)?.head.maker ?? argument();
    profile(name, makes, source);
  },
  feed() {
    // Finds that already sank out of the feed are still in the haul.
    items = query ? search(everything()) : mix(feedItems, seenParts);
    if (items.length) return grid();
    if (query) return nothing();
    empty("Nothing dredged up yet.", feed.missing ? "The first run has not finished. Try again in a few minutes." : "Add sources with the plugin.");
  },
  item() {
    const id = decodeURIComponent(location.hash.slice("#item/".length));
    const item = everything().find((i) => key(i.url) === id);
    if (!item) return empty("This one already sank.", "Only salvaged things stay forever.");
    items = similar(item);
    head = { item };
    grid();
  },
  hauls() {
    items = search(saved.items);
    if (items.length) return grid();
    if (query) return nothing();
    empty("Nothing saved yet.", "Save something from the feed, or any page with the plugin.");
  },
  reads() {
    items = search(reads);
    if (items.length) return list();
    if (query) return nothing();
    empty("Nothing to read yet.", "Articles and long case studies show up here after the next pull.");
  },
  settings() {
    const all = draft.packages.flatMap((p) => p.sources);
    const paused = all.filter((source) => source.paused).length;
    const line = (hash, name, hint) => {
      const row = el("a", { href: hash }, el("span", {}, el("strong", { textContent: name }), el("small", { textContent: hint })));
      row.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" /></svg>');
      return el("li", {}, row);
    };
    const themes = el("div", { className: "themes", role: "group" }, ...["Light", "Dark", "Auto"].map((name) => {
      const button = el("button", { type: "button", textContent: name, onclick: () => { store.set("dredged:theme", name.toLowerCase()); paintTheme(); render(); } });
      button.setAttribute("aria-pressed", themeNow() === name.toLowerCase());
      return button;
    }));
    themes.setAttribute("aria-label", "Appearance");
    $("view").replaceChildren(el("div", { className: "settings" },
      el("div", { className: "page" }, el("h2", { textContent: "Settings" })),
      el("ul", {},
        line("#sources", "Sources", `${all.length - paused} active${paused ? `, ${paused} paused` : ""}${dirty ? ", unsaved changes" : ""}`),
        line("#log", "Log", feed.generatedAt ? `Last pulled ${ago(feed.generatedAt)}` : "No runs yet"),
        el("li", {}, el("div", {}, el("span", {}, el("strong", { textContent: "Appearance" }), el("small", { textContent: "Auto follows this device" })), themes)))));
  },
  sources() {
    const status = (source) => {
      const report = feed.sources[source.id];
      if (!report) return el("span", { textContent: "Waiting for the next run" });
      const failed = report.failures?.length ? `, ${report.failures.length} failed` : "";
      const held = drawn.filter((i) => i.sources.includes(source.id)).length;
      if (!report.ok && held && QUIET.test(report.error)) return el("span", { textContent: `${held} in the feed. Nothing new last time, the site did not answer. The next pull tries again` });
      if (!report.ok) return el("span", { className: "failed", textContent: `Failed: ${report.error}` });
      return el("span", { textContent: `${held} in the feed, ${report.found} listed on the site (${report.method})${failed}` });
    };
    const field = (label, input) => el("label", {}, el("span", { textContent: label }), input);
    const number = (value, min, max, change) => el("input", { type: "number", value, min, max, onchange: (event) => {
      const next = Math.round(Math.min(max, Math.max(min, Number(event.target.value) || min)));
      event.target.value = next;
      change(next);
      changed();
    } });
    const act = (textContent, run) => el("button", { type: "button", className: "text-link", textContent, onclick: () => { run(); changed(); render(); } });
    const packs = (selected) => draft.packages.map((p) => el("option", { value: p.id, textContent: p.name, selected: p === selected }));
    const take = (source, pack) => pack.sources.splice(pack.sources.indexOf(source), 1);

    const row = (source, pack) => {
      const weight = source.weight ?? pack.weight ?? 3;
      return el("li", { className: source.paused ? "paused" : "" },
        el("div", {},
          el("a", { href: web(source.url), target: "_blank", rel: "noopener noreferrer", textContent: source.name }),
          source.paused ? el("span", { textContent: "Paused, not in the feed" }) : status(source)),
        el("div", { className: "fields" },
          field("Weight", el("select", { onchange: (event) => { source.weight = Number(event.target.value); changed(); } },
            ...[1, 2, 3, 4, 5].map((n) => el("option", { value: n, textContent: n, selected: n === weight })))),
          field("Items", number(source.keep ?? pack.keep ?? draft.settings.keep, 1, 100, (value) => (source.keep = value))),
          field("Category", el("select", { onchange: (event) => { source.category = event.target.value; changed(); } },
            ...categories.map((c) => el("option", { value: c.id, textContent: c.name, selected: c.id === (source.category ?? pack.category) })))),
          field("Package", el("select", { onchange: (event) => {
            take(source, pack);
            draft.packages.find((p) => p.id === event.target.value).sources.push(source);
            changed();
            render();
          } }, ...packs(pack))),
          act(source.paused ? "Resume" : "Pause", () => (source.paused ? delete source.paused : (source.paused = true))),
          act("Remove", () => take(source, pack))));
    };

    const url = el("input", { type: "url", required: true, placeholder: "https://" });
    const name = el("input", { placeholder: "Optional", maxLength: 60 });
    const pack = el("select", {}, ...packs());
    const add = el("form", { className: "add", onsubmit: (event) => {
      event.preventDefault();
      const address = new URL(url.value.trim());
      const label = name.value.trim() || address.hostname.replace(/^www\./, "");
      const ids = draft.packages.flatMap((p) => p.sources.map((s) => s.id));
      draft.packages.find((p) => p.id === pack.value).sources.push({ id: unique(slug(label), ids), name: label, url: address.href, type: address.pathname.length > 1 ? "page" : "site" });
      changed();
      render();
    } }, field("Address", url), field("Name", name), field("Package", pack), el("button", { className: "button", textContent: "Add source" }));

    $("view").replaceChildren(
      pageHead("Sources"),
      el("div", { className: "sources" },
        el("div", { className: "fields general" },
          field("Items per source", number(draft.settings.keep, 1, 100, (value) => (draft.settings.keep = value))),
          field("Days until old finds sink", number(draft.settings.sinkAfterDays, 1, 90, (value) => (draft.settings.sinkAfterDays = value)))),
        el("p", { className: "hint", textContent: "Weight 1 shows a source rarely, 5 often. Items is how many of its newest entries stay in the feed." }),
        ...draft.packages.filter((p) => p.sources.length).flatMap((p) => [el("h2", { textContent: p.name }), el("ul", {}, ...p.sources.map((source) => row(source, p)))]),
        el("h2", { textContent: "Add a source" }), add,
        el("p", { className: "device" },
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
      el("div", { className: "savebar", id: "savebar", hidden: !dirty },
        el("span", { textContent: "Unsaved changes" }),
        el("button", { type: "button", className: "button", textContent: "Discard", onclick: () => { draft = copyOf(config); dirty = false; render(); } }),
        el("button", { type: "button", className: "button primary", textContent: "Save", onclick: () => (repo ? saveSources() : askToken(saveSources)) })),
    );
  },
  log() {
    if (!feed.log?.length) return $("view").replaceChildren(pageHead("Log"), el("p", { className: "empty" }, "No runs logged yet.", el("small", { textContent: "The dredger pulls every three hours." })));
    const reasons = { schedule: "Scheduled", change: "After a change", manual: "Started by hand" };
    $("view").replaceChildren(
      pageHead("Log"),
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
function render(fill = null) {
  const view = currentView();
  for (const link of document.querySelectorAll(".dock a")) {
    if (link.hash === `#${{ item: "feed", from: "feed", by: "feed", sources: "settings", log: "settings" }[view] ?? view}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  rest();
  shownQuery = query;
  document.body.classList.toggle("start", view === "feed" && !query); // with the big wordmark
  wordmark();
  slideBy = () => {};
  head = banner = null;
  detailPaint = null;
  addMore = () => {};
  if (fill) fill();
  else views[view]();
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

let revision = 0; // counts the changes of the haul
function repaint() {
  revision++;
  for (const { paint } of cards.values()) paint();
  detailPaint?.();
}

// Puts an item into the haul or takes it out, with everything else saved from the same case
// study. In the haul itself only the one card goes. Returns what was taken out, for undoing.
function applySave(data, item, { on, single, back }) {
  delete data.hauls; // there were several boards once
  for (const it of data.items) delete it.hauls;
  if (back) {
    const here = new Set(data.items.map((i) => key(i.url)));
    data.items.unshift(...back.filter((i) => !here.has(key(i.url))).map((i) => ({ ...i, image: i.original ?? i.image })));
    return [];
  }
  const same = single ? (i) => key(i.url) === key(item.url) : (i) => unit(i.url) === unit(item.url);
  if (!on) {
    const gone = data.items.filter(same);
    data.items = data.items.filter((i) => !same(i));
    return gone;
  }
  if (data.items.some(same)) return [];
  const image = new URL(item.original && /^https?:/.test(item.original) ? item.original : item.image, location.href).href;
  data.items.unshift({
    id: unique(slug(item.title), data.items.map((i) => i.id)),
    url: item.url,
    title: item.title,
    text: item.text,
    maker: item.head?.maker ?? null,
    site: new URL(item.url).hostname.replace(/^www\./, ""),
    image, // replaced by a small copy within a minute or two
    original: image,
    width: item.width,
    height: item.height,
    date: item.date ?? null,
    dateKind: item.dateKind ?? null,
    kinds: item.kinds ?? [],
    look: item.look ?? null,
    category: item.category ?? null,
    ...(item.video && { video: item.video, bytes: item.bytes }),
    savedAt: new Date().toISOString(),
  });
  return [];
}

let queue = Promise.resolve();
let waiting = 0;

function keep(item, on, { single = !on && currentView() === "hauls", undo = null } = {}) {
  // Shown at once, written in the background, one after the other.
  const local = structuredClone(saved);
  const gone = { shown: applySave(local, item, { on, single, back: undo?.shown }), written: [] };
  setSaved(local);
  repaint();
  if (currentView() === "hauls") render();

  waiting++;
  queue = queue.then(async () => {
    let written;
    await repo.commit(async (read) => {
      written = await read("data/hauls.json");
      gone.written = applySave(written, item, { on, single, back: undo?.written });
      return {
        message: on ? `Salvaged: ${short(item.title, 68)}\n\nSource: ${item.url};` : `Thrown back: ${short(item.title, 65)}\n\nRemoved from the haul: ${item.url};`,
        files: [{ path: "data/hauls.json", json: written }],
      };
    });
    if (waiting === 1) setSaved(written);
  }).catch(async (error) => {
    const current = await readSaved().catch(() => null);
    if (current) setSaved(current);
    repaint();
    if (currentView() === "hauls") render();
    toast(`Not saved. ${error.message}`, "Try again", () => keep(item, on, { single, undo }));
  }).finally(() => waiting--);

  toast(on ? "Saved" : "Removed", "Undo", () => keep(item, !on, on ? { single: true } : { undo: gone }));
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

const salvage = (item) => ready(item, () => keep(item, !savedAs(item)));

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
      setSaved(await readSaved());
      dialog.close();
      repaint();
      then?.();
    } catch (error) {
      status.textContent = error.message;
    }
  };
  dialog.showModal();
}

for (const id of ["connect"]) {
  $(id).querySelector(".close").onclick = () => $(id).close();
  $(id).addEventListener("click", (event) => event.target === $(id) && $(id).close());
}

// Laptops with a touch screen have both, so the last used pointer decides.
addEventListener("pointermove", (event) => document.documentElement.classList.toggle("mouse", event.pointerType === "mouse"), { passive: true });


let typing;
$("search").addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => {
    query = $("search").value.trim();
    if (["feed", "reads", "hauls", "from", "by"].includes(currentView())) {
      render();
      scrollTo(0, 0);
    } else if (query) location.hash = "#feed";
  }, 120);
});
$("search").form.addEventListener("submit", (event) => {
  event.preventDefault();
  $("search").blur();
});
addEventListener("keydown", (event) => {
  if (/^Arrow(Left|Right)$/.test(event.key) && !/INPUT|TEXTAREA|SELECT|VIDEO/.test(document.activeElement.tagName) && !document.querySelector("dialog[open]")) slideBy(event.key === "ArrowLeft" ? -1 : 1);
  if (event.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName) && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    $("search").focus();
  }
});

if ("serviceWorker" in navigator && !LOCAL) navigator.serviceWorker.register("sw.js").catch(() => {});

const refresh = () => {
  document.body.classList.add("refreshing");
  location.reload(); // newest finds in a new order
};

// "Home" leads back to the feed as it was left, the wordmark to its beginning. Once there,
// "Home" first shows everything again after a search, then loads the feed anew.
for (const link of document.querySelectorAll('.brand a, .dock a[href="#feed"]')) {
  const logo = Boolean(link.closest(".brand"));
  link.addEventListener("click", () => {
    if (currentView() !== "feed") {
      resumeFeed = !logo;
      if (logo) query = $("search").value = "";
      return;
    }
    if (!query) return logo && scrollY > 0 ? scrollTo({ top: 0, behavior: "smooth" }) : refresh();
    query = $("search").value = "";
    render();
    scrollTo(0, 0);
  });
}

// The tab of the view one is in leads back to its top.
for (const link of document.querySelectorAll('.dock a:not([href="#feed"])')) {
  link.addEventListener("click", () => location.hash === link.hash && scrollTo({ top: 0, behavior: still.matches ? "auto" : "smooth" }));
}

// Pulling down at the very top loads anew as well. The browser has this built in, the app does not.
if (asApp) {
  const FAR = 90;
  let from = null;
  let pull = 0;
  const draw = (value) => {
    pull = value;
    wordmark();
    document.body.classList.toggle("armed", pull >= FAR);
  };
  addEventListener("touchstart", (event) => {
    from = scrollY <= 0 && event.touches.length === 1 && !event.target.closest(".slider,.siblings,.relatives,.dock,dialog") ? event.touches[0].clientY : null;
  }, { passive: true });
  addEventListener("touchmove", (event) => {
    if (from === null) return;
    if (scrollY > 0 || document.querySelector(".held")) return void (from = null, draw(0));
    draw(Math.max(0, event.touches[0].clientY - from) * 0.6);
  }, { passive: true });
  for (const end of ["touchend", "touchcancel"]) {
    addEventListener(end, () => {
      if (from === null) return;
      from = null;
      if (end === "touchend" && pull >= FAR) return refresh();
      draw(0);
    }, { passive: true });
  }
  pulled = () => pull;
}

// Phones enlarge pages with two fingers whatever the page says; this keeps it in place.
for (const name of ["gesturestart", "gesturechange"]) document.addEventListener(name, (event) => event.preventDefault(), { passive: false });
// The keyboard of iPhones covers what sticks to the bottom: the dock moves above it.
visualViewport?.addEventListener("resize", () => {
  const covered = Math.max(0, innerHeight - visualViewport.height - visualViewport.offsetTop);
  $("dock").style.translate = covered > 80 ? `0 ${-covered}px` : "";
});

// Every step of the history keeps its view as it was left: the same cards in the same order,
// images already loaded, at the same place. Going back only puts it on the page again.
history.scrollRestoration = "manual";
const KEPT = 10;
const kept = new Map();
history.replaceState({ ...history.state, id: step }, "");
let resumeFeed = false;

function keepView(id, view) {
  kept.delete(id);
  if (!["feed", "reads", "hauls", "item", "from", "by"].includes(view) || !cards.size && view !== "item") return;
  rest();
  kept.set(id, { view, nodes: [...$("view").childNodes], cards, items, head, banner, columns, addMore, detailPaint, slideBy, settle, revision, query: shownQuery, width: innerWidth, y: leftAt });
  while (kept.size > KEPT) kept.delete(kept.keys().next().value);
}
function bringBack(old) {
  render(() => {
    ({ cards, items, head, banner, columns, addMore, detailPaint, slideBy, settle } = old);
    $("view").replaceChildren(...old.nodes);
  });
  shownQuery = query = $("search").value = old.query;
  for (const [node, entry] of cards) {
    if (!entry.seen) watcher.observe(node);
    const frame = node.querySelector(".frame");
    if (frame?.clip) clips.observe(frame);
  }
  watch($("view").querySelector(".more"));
  if (old.revision !== revision) for (const { paint } of cards.values()) paint();
  detailPaint?.();
  if (old.view === "item") settle(true);
  scrollTo(0, old.y);
}

let leftAt = scrollY;
let shownView = currentView();
addEventListener("scroll", () => (leftAt = scrollY), { passive: true });
addEventListener("pagehide", () => rememberPlace());
addEventListener("hashchange", () => {
  leftAt = scrollY;
  rememberPlace(leftAt);
  keepView(step, shownView);
  const from = shownView;
  shownView = currentView();

  const state = history.state;
  let old = kept.get(state?.id);
  if (!state?.id && resumeFeed) old = [...kept.values()].findLast(({ view }) => view === "feed");
  resumeFeed = false;
  step = state?.id ?? crypto.randomUUID();
  const y = old?.y ?? places[step]?.y ?? 0; // only known when going back
  if (!state?.id) history.replaceState({ from, ...state, id: step, inside: true }, "");

  // Boards that changed in the meantime are shown anew, at the same place.
  const same = old && old.width === innerWidth && (old.view !== "hauls" || old.revision === revision);
  if (same) return bringBack(old);
  if (["from", "by"].includes(shownView)) query = $("search").value = ""; // a page of its own starts whole
  if (old || places[step]) query = $("search").value = old?.query ?? places[step].q;
  place = y;
  render();
  place = 0;
  scrollTo(0, y);
});
addEventListener("resize", () => currentView() === "item" && settle());
addEventListener("resize", () => ["feed", "hauls", "item", "from", "by"].includes(currentView()) && items.length && wanted() !== columns && grid());
render();
