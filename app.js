import { Repo } from "./extension/github.js?v=325d831a";
import { decode, distance, measures } from "./look.js?v=f1fe0f61";
import { holdMenu } from "./touch.js?v=aa5b0666";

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
const readSources = () => (repo ? repo.read("data/sources.json").catch(() => get(`${MAIN}data/sources.json`)) : get(`${MAIN}data/sources.json`));
const readHauls = () => (repo ? repo.read("data/hauls.json").catch(() => get(`${MAIN}data/hauls.json`)) : get(`${MAIN}data/hauls.json`));

const [feed, firstHauls, config, { kinds }, { looks }, { categories }] = await Promise.all([
  get(`${FEED}feed.json`).catch(() => ({ items: [], sources: {}, missing: true })),
  readHauls().catch(() => ({ hauls: [], items: [] })),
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
  .sort((a, b) => Math.min(timesSeen(a.url), 4) - Math.min(timesSeen(b.url), 4) || b.draw - a.draw);
const pinned = drawn.filter((item) => item.pin);
const feedItems = [
  ...pinned,
  ...spread(drawn.filter((item) => !item.pin && item.isNew)),
  ...spread(drawn.filter((item) => !item.pin && !item.isNew)),
];

// Single images out of the projects: a business card, a poster, a hero section.
const fileOf = (part) => (part.video ?? part.image).split("?")[0].split("/").pop().replace(/[^\w.-]/g, "").slice(-60);
const kindNames = (ids) => (ids ?? []).map((id) => kindById.get(id)?.name).filter(Boolean).join(", ");
const parts = drawn
  .flatMap((item) => [...(item.parts ?? []), ...(item.hero?.image ? [item.hero] : [])].map((part, index) => ({
    ...part,
    kinds: withMotion(part),
    light: lightOf(part),
    category: item.category,
    url: `${item.url.split("#")[0]}#${fileOf(part)}`,
    project: item.title,
    title: item.from.roundup && part.label ? part.label : !part.kinds.length || part.kinds[0] === "hero" ? item.title : `${kindNames([part.kinds[0]])}: ${item.title}`,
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
  const hauls = flat((item.hauls ?? []).map((id) => haulNames.get(id)).join(" "));
  return { own: 0, score: has(text.all) || has(hauls) ? 0.5 : 0 };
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
  const inFeed = new Set([...feedItems, ...parts].map((item) => key(item.url)));
  return [...feedItems, ...parts, ...saved.items.filter((item) => !inFeed.has(key(item.url)))];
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

const describe = (item) =>
  [item.isNew && "New", item.kinds?.length && !item.part && kindNames(item.kinds), item.from ? item.from.name : item.site, item.from && savedAs(item) ? "salvaged" : item.from && sinks(item)].filter(Boolean).join(" · ");

let detailPaint = null;
const pathOf = (item) => `#item/${encodeURIComponent(key(item.url))}`;

// Remembers the place in the feed, so going back does not start at the top.
const rememberPlace = () => history.replaceState({ ...history.state, y: scrollY, q: shownQuery }, "");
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

// Saving in two parts: a click puts it on the board that is named, the arrow opens all boards.
const DISK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.8 2.8h8.4l2 2v8.4H2.8z" /><path d="M5.2 2.8v3.4h5V2.8M4.8 13.2V9h6.4v4.2" /></svg>';
// The last used board, on a new device the one of the newest find.
const nextHaul = () => [store.get("dredged:haul"), saved.items[0]?.hauls.at(-1), saved.hauls[0]?.id].find((id) => haulNames.has(id));
function saver(itemNow) {
  const name = el("span", { className: "name" });
  const main = el("button", { type: "button", className: "main", onclick: () => salvage(itemNow(), node) }, name);
  main.insertAdjacentHTML("afterbegin", DISK);
  const more = el("button", { type: "button", className: "boards", onclick: () => chooseHaul(itemNow(), node) });
  more.setAttribute("aria-label", "Choose a board");
  more.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6.5l4 4 4-4" /></svg>';
  const node = el("div", { className: "saver" }, main, more);
  const paint = () => {
    const mine = savedAs(itemNow())?.hauls ?? [];
    const names = mine.map((id) => haulNames.get(id)).filter(Boolean);
    name.textContent = names.length ? `${names[0]}${names.length > 1 ? ` +${names.length - 1}` : ""}` : haulNames.get(nextHaul()) ?? "Salvage";
    main.title = names.length ? `Salvaged in ${names.join(", ")}` : haulNames.has(nextHaul()) ? `Salvage in ${name.textContent}` : "Salvage";
    node.classList.toggle("on", names.length > 0);
  };
  return { node, paint };
}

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
      if (!moving) swap();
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
    const image = el("img", { alt: slide.title, loading: "lazy", referrerPolicy: "no-referrer", src: slide.light ?? slide.image });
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
  back.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M7 3L2.5 8 7 13M2.5 8h11" /></svg>';

  detailPaint = () => {
    meta.replaceChildren(el("span", { textContent: describe(now()) }), stamp(now()) ?? "");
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
  const body = el("div", { className: "focus-body" });
  const show = () => {
    const slide = now();
    title.textContent = slide.title;
    text.textContent = slide.text ?? "";
    text.hidden = !slide.text;
    original.href = web(slide.url);
    count.textContent = `${current + 1}/${slides.length}`;
    tags.replaceChildren(...tagsOf(slide).map((name) => button("", name, () => searchFor(name))));
    thumbs.forEach((thumb, index) => thumb.setAttribute("aria-current", index === current));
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
    const thumb = thumbs[current];
    strip.scrollTo({ left: thumb.offsetLeft - strip.offsetLeft - (strip.clientWidth - thumb.offsetWidth) / 2, behavior: "instant" });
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
    moving = false;
    hush(false);
    swap();
    if (aim === current) return;
    current = aim;
    show();
    // The address follows, so a link leads to this very slide.
    history.replaceState({ ...history.state }, "", pathOf(now()));
  };
  const go = (index, ms = 340) => {
    aim = Math.min(slides.length - 1, Math.max(0, index));
    start();
    count.textContent = `${aim + 1}/${slides.length}`;
    put(aim, 0, still.matches ? 0 : ms);
    clearTimeout(timer);
    timer = setTimeout(settled, still.matches ? 0 : ms + 20);
  };
  slideBy = (by) => go(aim + by);

  // Finger or mouse: the image follows, on letting go it moves on by exactly one or returns.
  let drag = null;
  let dragged = false;
  track.addEventListener("pointerdown", (event) => {
    if (slides.length < 2 || !event.isPrimary || event.button || event.target.closest(".controls")) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, on: false, trail: [] };
  });
  track.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    if (!drag.on) {
      const dy = Math.abs(event.clientY - drag.y);
      if (dy > 8 && dy > Math.abs(dx)) return void (drag = null); // scrolling the page
      if (Math.abs(dx) < 6) return;
      // Caught in flight: it goes on from where it is right now.
      const width = track.clientWidth;
      clearTimeout(timer);
      drag = { ...drag, on: true, width, x: event.clientX, from: new DOMMatrixReadOnly(getComputedStyle(track).transform).m41 + aim * width };
      track.setPointerCapture(event.pointerId);
      start();
    }
    const way = event.clientX - drag.x;
    const edge = (aim === 0 && way + drag.from > 0) || (aim === slides.length - 1 && way + drag.from < 0);
    drag.way = way;
    drag.trail = [...drag.trail.filter(([time]) => event.timeStamp - time < 90), [event.timeStamp, event.clientX]];
    put(aim, drag.from + (edge ? way * 0.3 : way));
  });
  const release = (event) => {
    if (drag?.id !== event.pointerId) return;
    const { on, way, width, trail } = drag;
    drag = null;
    if (!on) return;
    dragged = true;
    setTimeout(() => (dragged = false));
    const [[t0, x0], [t1, x1]] = [trail[0], trail.at(-1)];
    const speed = event.timeStamp - t1 < 90 && t1 > t0 ? (x1 - x0) / (t1 - t0) : 0;
    const flick = Math.abs(speed) > 0.2 && Math.sign(speed) === Math.sign(way);
    const by = event.type === "pointerup" && (flick || (Math.abs(way) > width * 0.25 && Math.sign(speed || way) === Math.sign(way))) ? -Math.sign(way) : 0;
    go(aim + by, flick ? Math.max(200, Math.min(340, (width - Math.abs(way)) / Math.abs(speed))) : 300);
  };
  track.addEventListener("pointerup", release);
  track.addEventListener("pointercancel", release);
  track.addEventListener("click", (event) => { if (dragged) { event.preventDefault(); event.stopPropagation(); } }, { capture: true });

  // Trackpad: one swipe is one image, however long it rolls on.
  const wheel = { at: 0, size: 0, sum: 0, fired: 0, done: false };
  slider.addEventListener("wheel", (event) => {
    const size = Math.abs(event.deltaX);
    if (slides.length < 2 || size <= Math.abs(event.deltaY)) return;
    event.preventDefault();
    const time = event.timeStamp;
    if (time - wheel.at > 160 || (size > wheel.size * 1.6 + 8 && time - wheel.fired > 300)) Object.assign(wheel, { sum: 0, done: false });
    Object.assign(wheel, { at: time, size });
    if (wheel.done) return;
    wheel.sum += event.deltaX;
    if (Math.abs(wheel.sum) < 30) return;
    Object.assign(wheel, { done: true, fired: time });
    go(aim + Math.sign(wheel.sum));
  }, { passive: false });

  let width = 0;
  settle = (again = false) => {
    if (slider.clientWidth === width && !again) return; // only the address bar moved
    width = slider.clientWidth;
    fit();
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
  const from = el("span");
  const save = saver(() => item);
  const node = el("article", { className: "card" },
    el("button", { type: "button", className: "open", onclick: () => open(item) },
      frame,
      el("span", { className: "title", textContent: item.title }),
      el("span", { className: "meta" }, from, stamp(item)),
    ),
    el("div", { className: "tools" }, save.node),
  );
  const paint = () => {
    from.textContent = describe(item);
    save.paint();
  };
  paint();
  cards.set(node, { item, paint });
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

const holdable = holdMenu({
  find: (node) => cards.get(node)?.item,
  run: (action, item, card) => (action === "save" ? salvage(item, card) : chooseHaul(item, card)),
});

let filler = new IntersectionObserver(() => {});
let addMore = () => {};
// Started from the home screen, without a browser around it.
const asApp = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
// The wordmark: as wide as the page at the start of the feed, on scrolling it shrinks at the
// same pace as the content moves up, until it sits in its little box.
const SMALL = 21;
let big = 0; // its largest size, measured when the width changes
let bigFor = 0;
let pulled = () => 0;
function wordmark() {
  const word = $("brand").lastElementChild;
  const start = document.body.classList.contains("start");
  const page = document.documentElement.clientWidth;
  if (bigFor !== page) {
    bigFor = page;
    const room = page - 2 * $("brand").offsetLeft;
    word.style.fontSize = "100px";
    big = Math.min((room / word.offsetWidth) * 100, innerHeight * 0.44);
    word.style.fontSize = `${big}px`;
    document.documentElement.style.setProperty("--hero", `${Math.round(big * 1.07)}px`);
    $("brand").style.setProperty("--box", `${Math.round((word.offsetWidth / big) * SMALL)}px`);
  }
  const way = big * 1.07 - 40; // until the box is reached
  const t = start ? Math.min(1, Math.max(0, scrollY) / way) : 1;
  const size = (big + (SMALL - big) * t) / big;
  const stretch = 1 + (pulled() / (big * 1.07)) * (1 - t); // pulling draws the word out, the page follows its lower edge
  word.style.transform = `translate(${10 * t - big * 0.055 * (1 - t)}px, ${6 * t - big * 0.12 * (1 - t)}px) scale(${size}, ${size * stretch})`;
  $("brand").style.translate = t === 1 && pulled() ? `0 ${pulled() * 0.5}px` : "";
  if (asApp) $("view").style.translate = pulled() ? `0 ${pulled()}px` : "";
  $("brand").classList.toggle("boxed", t > 0.97);
}
addEventListener("scroll", wordmark, { passive: true });
addEventListener("resize", wordmark);
document.fonts?.ready.then(() => { bigFor = 0; wordmark(); });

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
      stack.height += shape(item) + 0.2;
    }
  };
  fill(place + innerHeight * 3);
  $("view").replaceChildren(board, more);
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

function chips(options) {
  $("filters").hidden = !options.length;
  $("filters").replaceChildren(...(options.length ? [{ id: "", name: "All" }, ...options] : []).map(({ id, name }) => {
    const button = el("button", { type: "button", textContent: name, onclick: () => ((haulFilter = id), render()) });
    button.setAttribute("aria-pressed", haulFilter === id);
    return button;
  }));
}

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
    head = { item };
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
function render(fill = null) {
  const view = currentView();
  for (const link of document.querySelectorAll(".dock a")) {
    if (link.hash === `#${view === "item" ? "feed" : view}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  rest();
  shownQuery = query;
  document.body.classList.toggle("start", view === "feed" && !query); // with the big wordmark
  wordmark();
  chips([]);
  closeMenu();
  slideBy = () => {};
  head = null;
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

let revision = 0; // counts the changes of the hauls
function repaint() {
  revision++;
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
      category: item.category ?? null,
      ...(item.video && { video: item.video, bytes: item.bytes }),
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
  if (wanted.some((haul) => haul.name)) store.set("dredged:haul", ids.at(-1)); // a new board is used next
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

const salvage = (item, anchor) => ready(item, () => {
  const haul = nextHaul();
  // Already saved, or no board to put it on yet: let the person choose.
  if (savedAs(item) || !haul) return chooseHaul(item, anchor);
  keep(item, [{ id: haul }]);
});

// The boards as a menu below the button. A find can be on several boards.
let closeMenu = () => {};
const chooseHaul = (item, anchor) => ready(item, () => {
  const menu = $("picker");
  closeMenu();
  const show = () => {
    const mine = savedAs(item)?.hauls ?? [];
    $("picker-list").replaceChildren(...saved.hauls.map((haul) => {
      const on = mine.includes(haul.id);
      const row = el("button", { type: "button", textContent: haul.name });
      row.setAttribute("aria-pressed", on);
      row.onclick = () => {
        if (!on) store.set("dredged:haul", haul.id);
        keep(item, (on ? mine.filter((id) => id !== haul.id) : [...mine, haul.id]).map((id) => ({ id })));
        if (mine.length) show(); // several boards can be switched one after the other
        else closeMenu();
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
    closeMenu();
  };
  $("picker-remove").onclick = () => {
    keep(item, []);
    closeMenu();
  };
  show();
  menu.hidden = false;

  // Below the button, or above it when there is no room; always inside the window.
  const middle = document.documentElement.clientWidth / 2;
  const spot = anchor?.isConnected ? anchor.getBoundingClientRect() : { left: middle - 140, right: middle + 140, top: innerHeight - 90, bottom: innerHeight - 90 };
  const { offsetWidth: width, offsetHeight: height } = menu;
  const floor = $("dock").getBoundingClientRect().top;
  const below = spot.bottom + 6 + height <= floor || spot.top - 6 - height < 0;
  menu.style.left = `${scrollX + Math.max(8, Math.min(spot.right - width, document.documentElement.clientWidth - width - 8))}px`;
  menu.style.top = `${scrollY + Math.max(8, Math.min(below ? spot.bottom + 6 : spot.top - 6 - height, floor - height - 8))}px`;
  if (anchor?.closest(".focus")) menu.style.left = `${scrollX + Math.max(8, Math.min(spot.left, document.documentElement.clientWidth - width - 8))}px`;

  const card = anchor?.closest(".card");
  card?.classList.add("choosing");
  // The first tap beside the menu only closes it.
  const swallow = (event) => { event.preventDefault(); event.stopPropagation(); };
  const outside = (event) => {
    if (menu.contains(event.target) || anchor?.contains(event.target)) return;
    addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener("click", swallow, { capture: true }), 400);
    closeMenu();
  };
  const escape = (event) => event.key === "Escape" && closeMenu();
  setTimeout(() => addEventListener("pointerdown", outside));
  addEventListener("keydown", escape);
  closeMenu = () => {
    menu.hidden = true;
    card?.classList.remove("choosing");
    removeEventListener("pointerdown", outside);
    removeEventListener("keydown", escape);
    closeMenu = () => {};
  };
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
    if (["feed", "hauls"].includes(currentView())) {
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

document.documentElement.classList.toggle("app", Boolean(asApp));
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
    from = scrollY <= 0 && event.touches.length === 1 && !event.target.closest(".slider,.dock,.menu,dialog,.hold") ? event.touches[0].clientY : null;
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
let step = history.state?.id ?? crypto.randomUUID();
history.replaceState({ ...history.state, id: step }, "");
let resumeFeed = false;

function keepView(id, view) {
  kept.delete(id);
  if (!["feed", "hauls", "item"].includes(view) || !cards.size && view !== "item") return;
  rest();
  kept.set(id, { view, nodes: [...$("view").childNodes], cards, items, head, columns, addMore, detailPaint, slideBy, settle, haulFilter, revision, query: shownQuery, width: innerWidth, y: leftAt });
  while (kept.size > KEPT) kept.delete(kept.keys().next().value);
}
function bringBack(old) {
  render(() => {
    ({ cards, items, head, columns, addMore, detailPaint, slideBy, settle } = old);
    if (old.view === "hauls") chips(saved.hauls);
    $("view").replaceChildren(...old.nodes);
  });
  shownQuery = query = $("search").value = old.query;
  for (const [node, entry] of cards) {
    if (!entry.seen) watcher.observe(node);
    const frame = node.querySelector(".frame");
    if (frame.clip) clips.observe(frame);
  }
  watch($("view").querySelector(".more"));
  if (old.revision !== revision) for (const { paint } of cards.values()) paint();
  detailPaint?.();
  if (old.view === "item") settle(true);
  scrollTo(0, old.y);
}

let placing;
let leftAt = scrollY;
let shownView = currentView();
addEventListener("scroll", () => {
  leftAt = scrollY;
  clearTimeout(placing);
  placing = setTimeout(() => history.state?.id === step && rememberPlace(), 150);
}, { passive: true });
addEventListener("hashchange", () => {
  clearTimeout(placing);
  leftAt = scrollY;
  keepView(step, shownView);
  shownView = currentView();

  const state = history.state;
  let old = kept.get(state?.id);
  if (!state?.id && resumeFeed) old = [...kept.values()].findLast(({ view }) => view === "feed");
  resumeFeed = false;
  step = state?.id ?? crypto.randomUUID();
  const y = old?.y ?? state?.y ?? 0; // only known when going back
  history.replaceState({ ...state, id: step, inside: true, y }, "");

  // Boards that changed in the meantime are shown anew, at the same place.
  const same = old && old.width === innerWidth && (old.view !== "hauls" || old.revision === revision);
  if (same) return bringBack(old);
  if (old || state?.q !== undefined) query = $("search").value = old?.query ?? state.q;
  if (old?.view === "hauls") haulFilter = old.haulFilter;
  place = y;
  render();
  place = 0;
  scrollTo(0, y);
});
addEventListener("resize", () => currentView() === "item" && settle());
addEventListener("resize", () => ["feed", "hauls", "item"].includes(currentView()) && items.length && wanted() !== columns && grid());
render();
