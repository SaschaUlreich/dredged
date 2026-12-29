// Runs over all sources and writes feed.json, state.json and shots/ into OUT.
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { closeBrowser, heroShot } from "./browser.mjs";
import { enrich } from "./enrich.mjs";
import { findEntries } from "./find.mjs";
import { getImage } from "./net.mjs";
import { measure } from "./look.mjs";
import { imageKey } from "./parts.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const OUT = process.env.OUT || join(ROOT, "out");
const SOURCES = process.env.SOURCES || join(ROOT, "data/sources.json");

const DAY = 86_400_000;
const MAX_TRIES = 3;
const LOG_LENGTH = 80; // about ten days of runs
const HERO_RULES = 2; // raise it to photograph all hero sections again
const HERO_MINUTES = 8; // the rest follows in the next run
const HEROES_PER_RUN = 60;
const READ_MINUTES = 25; // for reading old entries again after new rules
const LOOK_MINUTES = 10; // for measuring colours and shapes, the rest follows in the next run
const RULES = 12; // raise it when covers, texts or dates are picked differently: items are then read again
const isText = (source) => !source.kind && !source.hero; // pages with something to read: their words are counted
const rulesOf = (source) => (source.hero ? RULES + 0.1 : isText(source) ? RULES + 0.2 : RULES); // .1: link to the real website, .2: words
const now = Date.now();

const readJson = async (path, fallback) => {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
};

const key = (url) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
const idOf = (url) => createHash("sha1").update(key(url)).digest("hex").slice(0, 12);

const { packages, settings = {} } = JSON.parse(await readFile(SOURCES, "utf8"));
const KEEP = settings.keep ?? 12; // the feed always holds this many of the newest entries of a source
const NEW_PER_RUN = settings.newPerRun ?? 10; // new entries per source and run, the rest follows next time
const SINK_AFTER = (settings.sinkAfterDays ?? 10) * DAY; // for entries beyond that number
const stored = await readJson(join(OUT, "state.json"), {});
const previous = await readJson(join(OUT, "feed.json"), { items: [] });
const state = { seen: stored.seen ?? {}, tries: stored.tries ?? {}, given: stored.given ?? [] };
const current = new Set(); // ids that belong to the newest entries of a source
await mkdir(join(OUT, "shots"), { recursive: true });

const sources = packages.flatMap((pack) => pack.sources.filter((source) => !source.paused).map((source) => ({ ...source, keep: source.keep ?? pack.keep ?? KEEP, package: pack.id })));
const known = new Set(sources.map((s) => s.id));
const readEnd = Date.now() + READ_MINUTES * 60_000;
const opened = new Map(); // case studies by page: their images belong to the first entry that shows them
const items = new Map();
const videos = new Map(); // stills by the address of the video
for (const part of previous.items.flatMap((item) => [item, ...(item.parts ?? [])])) if (part.video) videos.set(part.video, part);
const looks = new Map(); // by image, so every image is measured only once
for (const item of previous.items) for (const it of [item, item.hero, ...(item.parts ?? [])]) if (it?.look) looks.set(it.image, it.look);
for (const item of previous.items) {
  item.sources = item.sources.filter((id) => known.has(id));
  item.pin = null;
  if (item.sources.length && !globalThis.DredgedLinks.isOverview(item.url)) items.set(item.id, item);
}
for (const item of items.values()) if (item.parts?.length && Math.floor(item.rules) === RULES) opened.set(key(item.url.split("#")[0]), item.id);
for (const id of Object.keys(state.seen)) if (!known.has(id)) delete state.seen[id];

async function read(entry, source, id) {
  const page = key(entry.url.split("#")[0]);
  if (!opened.has(page)) opened.set(page, id);
  const onlyCover = source.group === "app-icons" || opened.get(page) !== id;
  const others = [...items.values()].filter((i) => i.id !== id && i.sources.includes(source.id));
  const { shot, incomplete, ...details } = await enrich({ ...entry, roundup: source.roundup, countWords: isText(source), onlyCover, videos }, new Set(others.map((i) => i.image)));
  if (shot) {
    details.image = `shots/${id}.webp`;
    await writeFile(join(OUT, details.image), shot);
    looks.delete(details.image);
  }
  for (const part of details.parts) {
    if (!part.still) continue;
    await writeFile(join(OUT, part.image), part.still);
    delete part.still;
  }
  if (source.kind) details.kinds = [source.kind];
  if (source.kind === "motion") {
    // The moving part is what this source is about.
    const clip = details.parts.find((part) => part.video) ?? details.parts.find((part) => part.motion);
    if (clip) {
      details.parts = details.parts.filter((part) => part !== clip);
      Object.assign(details, { image: clip.image, video: clip.video, motion: true, bytes: clip.bytes, width: clip.width, height: clip.height });
    } else if (!details.motion) details.kinds = [];
  }
  // Without its page the single images are missing, so it is read again next time.
  return { ...details, rules: incomplete ? RULES - 0.5 : rulesOf(source) };
}

async function add(entry, source, time) {
  const id = idOf(entry.url);
  const existing = items.get(id);
  if (existing) {
    if (!existing.sources.includes(source.id)) existing.sources.push(source.id);
    return existing;
  }
  const details = await read(entry, source, id);
  const item = {
    id,
    url: entry.url,
    ...details,
    sources: [source.id],
    foundAt: new Date(now).toISOString(),
    time: new Date(time(details.date)).toISOString(),
    pin: null,
  };
  items.set(id, item);
  return item;
}

async function run(source) {
  const report = { name: source.name, package: source.package, url: source.url, checkedAt: new Date(now).toISOString() };
  try {
    const { method, entries } = await findEntries(source);
    const unique = [...new Map(entries.map((e) => [key(e.url), e])).values()];
    if (!unique.length) throw new Error("no entries found");

    const listed = new Map(unique.map((e) => [idOf(e.url), e]));
    for (const item of [...items.values()].filter((i) => i.sources[0] === source.id && i.rules !== rulesOf(source))) {
      if (Date.now() > readEnd) break;
      // The old version stays until the new one has been read.
      const entry = listed.get(item.id) ?? { url: item.url, title: item.title };
      await read(entry, source, item.id).then((details) => Object.assign(item, details), () => {});
    }

    const first = !state.seen[source.id];
    const seen = new Set(state.seen[source.id] ?? []);
    const fresh = unique.filter((e) => !seen.has(key(e.url)));
    const newest = unique.slice(0, source.keep);
    const arrivals = first ? [] : fresh.slice(0, NEW_PER_RUN);
    // Older entries fill the feed up to the wanted number, for example right after a source was added.
    const older = newest.filter((e) => !items.has(idOf(e.url)) && !arrivals.includes(e) && !state.given.includes(key(e.url)) && (first || seen.has(key(e.url))));
    const batch = [...arrivals, ...older];
    for (const e of newest) current.add(idOf(e.url));
    const failures = [];
    const titles = [];

    for (const [index, entry] of batch.entries()) {
      try {
        const isArrival = arrivals.includes(entry);
        const isNew = !items.has(idOf(entry.url));
        const item = await add(entry, source, (date) => (isArrival ? now : Math.min(date ? Date.parse(date) : now - (index + 1) * DAY, now)));
        if (isNew && !isArrival) item.older = true;
        if (isNew) titles.push(item.title);
        seen.add(key(entry.url));
        delete state.tries[key(entry.url)];
      } catch (error) {
        failures.push(`${entry.url}: ${error.message}`);
        if (error.unreachable) continue; // an outage, try again next time
        const tries = (state.tries[key(entry.url)] = (state.tries[key(entry.url)] ?? 0) + 1);
        if (tries >= MAX_TRIES) {
          state.given = [...state.given, key(entry.url)].slice(-500);
          seen.add(key(entry.url));
          delete state.tries[key(entry.url)];
        }
      }
    }

    if (first) {
      const failed = new Set(batch.map((e) => key(e.url)).filter((k) => !seen.has(k)));
      for (const e of unique) if (!failed.has(key(e.url))) seen.add(key(e.url));
    }
    state.seen[source.id] = [...seen].slice(-4000);

    for (const entry of source.pin ? unique.slice(0, source.pin) : []) {
      const item = await add(entry, source, () => now).catch(() => null);
      if (item) item.pin = source.name;
    }
    Object.assign(report, { ok: true, method, found: unique.length, added: titles.length, titles, failures });
  } catch (error) {
    Object.assign(report, { ok: false, error: error.message });
  }
  console.log(`${report.ok ? "ok " : "ERR"} ${source.id}: ${report.ok ? `${report.method}, ${report.found} found, ${report.added} added` : report.error}`);
  for (const failure of report.failures ?? []) console.log(`      - ${failure}`);
  return [source.id, report];
}

// Different sites at the same time, the same site one after the other.
const hosts = Map.groupBy(sources, (source) => new URL(source.url).hostname);
const results = new Map();
await Promise.all([...hosts.values()].map(async (group) => {
  for (const source of group) results.set(...(await run(source)));
}));
const reports = Object.fromEntries(sources.map((source) => [source.id, results.get(source.id)]));

// Photographs the first screen of the real websites.
const withHero = new Set(sources.filter((source) => source.hero).map((source) => source.id));
const heroes = [...items.values()]
  .filter((item) => item.visit && item.heroRules !== HERO_RULES && item.sources.some((id) => withHero.has(id)))
  .slice(0, HEROES_PER_RUN);
let taken = 0;
const heroEnd = Date.now() + HERO_MINUTES * 60_000;
await Promise.all([1, 2, 3, 4].map(async () => {
  for (let item = heroes.shift(); item && Date.now() < heroEnd; item = heroes.shift()) {
    item.heroRules = HERO_RULES;
    try {
      const shot = await heroShot(item.visit);
      const image = `shots/${item.id}-hero.webp`;
      await writeFile(join(OUT, image), shot.data);
      looks.delete(image);
      item.hero = { image, kinds: ["hero"], label: "", width: shot.width, height: shot.height };
      taken++;
    } catch (error) {
      console.log(`      - hero ${item.visit}: ${error.message}`);
      item.hero = { image: null };
    }
  }
}));
console.log(`${taken} hero sections`);
await closeBrowser();

const newest = [...items.values()].sort((a, b) => b.time.localeCompare(a.time));
const failed = new Set(Object.entries(reports).filter(([, r]) => !r.ok).map(([id]) => id));
const kept = newest.filter((item) => {
  // While a source is unreachable, nobody knows what its newest entries are.
  const safe = Boolean(item.pin) || current.has(item.id) || item.sources.some((id) => failed.has(id));
  const sinksAt = Date.parse(item.foundAt) + SINK_AFTER;
  item.sinksAt = safe ? null : new Date(sinksAt).toISOString();
  return safe || sinksAt > now;
});

// It's Nice That gives every page the same date, the real one ends its address: …-project-101226.
for (const item of kept) {
  const [, day, month, year] = item.url.match(/itsnicethat\.com\/articles\/.*-(\d\d)(\d\d)(\d\d)$/) ?? [];
  const date = new Date(`20${year}-${month}-${day}T08:00:00Z`);
  if (/itsnicethat\.com/.test(item.url)) Object.assign(item, date <= now ? { date: date.toISOString(), dateKind: "published" } : { date: null, dateKind: null });
}

// An image that several projects show is a teaser or a share image. It stays only
// with the project its name or description talks about.
const wordsOf = (text) => new Set(text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3));
const owners = Map.groupBy(kept.flatMap((item) => (item.parts ?? []).map((part) => ({ item, part }))), ({ part }) => part.video ?? imageKey(part.image));
for (const group of owners.values()) {
  if (group.length < 2) continue;
  const fit = group.map(({ item, part }) => {
    const own = wordsOf(`${item.title} ${item.url.split("/").filter(Boolean).pop()}`);
    return [...wordsOf(`${part.label} ${part.image.split("/").pop()}`)].filter((word) => own.has(word)).length;
  });
  const best = Math.max(...fit);
  group.forEach(({ item, part }, index) => {
    if (best === 0 || fit[index] < best || fit.indexOf(best) !== index) item.parts = item.parts.filter((p) => p !== part);
  });
}

// Images without a smaller version of their own get a preview, if they are heavy.
const HEAVY = 200 * 1024;
const previews = new Map();
for (const item of previous.items) for (const it of [item, ...(item.parts ?? [])]) if (it.preview !== undefined) previews.set(it.image, it.preview);
async function preview(it, data) {
  if (data.length < HEAVY) return null;
  const path = `shots/s-${createHash("sha1").update(it.image).digest("hex").slice(0, 12)}.webp`;
  await writeFile(join(OUT, path), await sharp(data).resize({ width: 560, withoutEnlargement: true }).webp({ quality: 55 }).toBuffer());
  return path;
}

// Colours and shapes of every image, for similar things and words such as "dark".
const pictures = kept.flatMap((item) => [item, item.hero, ...(item.parts ?? [])]).filter((it) => it?.image);
const isRemote = (it) => /^https?:/.test(it.image);
const needsPreview = (it) => isRemote(it) && !it.small && !it.motion && it.preview === undefined;
for (const it of pictures) {
  it.look = looks.get(it.image) ?? null;
  if (!it.small && previews.has(it.image)) it.preview = previews.get(it.image);
}
const unmeasured = pictures.filter((it) => !it.look || needsPreview(it));
const lookEnd = Date.now() + LOOK_MINUTES * 60_000;
let measured = 0;
await Promise.all(Array.from({ length: 8 }, async () => {
  for (let it = unmeasured.shift(); it && Date.now() < lookEnd; it = unmeasured.shift()) {
    try {
      const data = isRemote(it) ? await getImage(it.small && !it.look ? it.small : it.image) : await readFile(join(OUT, it.image));
      it.look ??= looks.get(it.image) ?? (await measure(data));
      if (needsPreview(it)) it.preview = await preview(it, data);
      looks.set(it.image, it.look);
      measured++;
    } catch { /* tried again in the next run */ }
  }
}));
console.log(`${measured} images measured, ${pictures.filter((it) => !it.look).length} without colours and shapes`);

const shots = new Set(kept.flatMap((item) => [item.image, item.hero?.image, item.preview, ...(item.parts ?? []).flatMap((part) => [part.image, part.preview])]));
for (const file of await readdir(join(OUT, "shots"))) {
  if (!shots.has(`shots/${file}`)) await rm(join(OUT, "shots", file));
}

const runs = Object.entries(reports);
const entry = {
  at: new Date().toISOString(),
  trigger: { schedule: "schedule", push: "change", workflow_dispatch: "manual" }[process.env.GITHUB_EVENT_NAME] ?? "manual",
  sources: runs.length,
  added: runs.filter(([, r]) => r.titles?.length).map(([id, r]) => ({ source: id, name: r.name, titles: r.titles })),
  failed: runs.filter(([, r]) => !r.ok).map(([id, r]) => ({ source: id, name: r.name, error: r.error })),
  sunk: newest.length - kept.length,
};
const log = [entry, ...(previous.log ?? [])].slice(0, LOG_LENGTH);
for (const [, report] of runs) delete report.titles;

await writeFile(join(OUT, "feed.json"), JSON.stringify({ generatedAt: entry.at, sources: reports, items: kept, log }));
await writeFile(join(OUT, "state.json"), JSON.stringify(state));
console.log(`${kept.length} items, ${kept.reduce((sum, item) => sum + (item.parts?.length ?? 0), 0)} named images in the feed`);
if (Object.values(reports).every((r) => !r.ok)) process.exitCode = 1;
