// Runs over all sources and writes feed.json, state.json and shots/ into OUT.
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { closeBrowser } from "./browser.mjs";
import { enrich } from "./enrich.mjs";
import { findEntries } from "./find.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const OUT = process.env.OUT || join(ROOT, "out");
const SOURCES = process.env.SOURCES || join(ROOT, "data/sources.json");

const DAY = 86_400_000;
const SINK_AFTER = 10 * DAY; // items disappear after ten days …
const KEEP_MIN = 5; // … but the newest five of each source always stay
const FIRST_RUN = 3; // items taken from a source that was just added
const PER_RUN = 8; // new items per source and run
const MAX_TRIES = 3;
const LOG_LENGTH = 80; // about ten days of runs
const RULES = 6; // raise it when covers, texts or dates are picked differently: items are then read again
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

const { packages } = JSON.parse(await readFile(SOURCES, "utf8"));
const stored = await readJson(join(OUT, "state.json"), {});
const previous = await readJson(join(OUT, "feed.json"), { items: [] });
const state = { seen: stored.seen ?? {}, tries: stored.tries ?? {} };
await mkdir(join(OUT, "shots"), { recursive: true });

const sources = packages.flatMap((pack) => pack.sources.map((source) => ({ ...source, package: pack.id })));
const known = new Set(sources.map((s) => s.id));
const items = new Map();
for (const item of previous.items) {
  item.sources = item.sources.filter((id) => known.has(id));
  item.pin = null;
  if (item.sources.length) items.set(item.id, item);
}
for (const id of Object.keys(state.seen)) if (!known.has(id)) delete state.seen[id];

async function read(entry, source, id) {
  const others = [...items.values()].filter((i) => i.id !== id && i.sources.includes(source.id));
  const { shot, ...details } = await enrich(entry, new Set(others.map((i) => i.image)));
  if (shot) {
    details.image = `shots/${id}.webp`;
    await writeFile(join(OUT, details.image), shot);
  }
  return { ...details, rules: RULES };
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
    for (const item of [...items.values()].filter((i) => i.sources[0] === source.id && i.rules !== RULES)) {
      // The old version stays until the new one has been read.
      const entry = listed.get(item.id) ?? { url: item.url, title: item.title };
      await read(entry, source, item.id).then((details) => Object.assign(item, details), () => {});
    }

    const first = !state.seen[source.id];
    const seen = new Set(state.seen[source.id] ?? []);
    const fresh = unique.filter((e) => !seen.has(key(e.url)));
    const batch = first ? unique.slice(0, FIRST_RUN) : fresh.slice(0, PER_RUN);
    const failures = [];
    const titles = [];

    for (const [index, entry] of batch.entries()) {
      try {
        // Old work of a new source is spread over the past days instead of flooding the top.
        const isNew = !items.has(idOf(entry.url));
        const item = await add(entry, source, (date) => (first ? Math.min(date ? Date.parse(date) : now - (index + 1) * DAY, now) : now));
        if (isNew) titles.push(item.title);
        seen.add(key(entry.url));
        delete state.tries[key(entry.url)];
      } catch (error) {
        failures.push(`${entry.url}: ${error.message}`);
        if (error.unreachable) continue; // an outage, try again next time
        const tries = (state.tries[key(entry.url)] = (state.tries[key(entry.url)] ?? 0) + 1);
        if (tries >= MAX_TRIES) {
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

const reports = {};
for (const source of sources) {
  const [id, report] = await run(source);
  reports[id] = report;
}
await closeBrowser();

const newest = [...items.values()].sort((a, b) => b.time.localeCompare(a.time));
const count = {};
const kept = newest.filter((item) => {
  const rank = Math.min(...item.sources.map((id) => (count[id] = (count[id] ?? 0) + 1)));
  const safe = Boolean(item.pin) || rank <= KEEP_MIN;
  const sinksAt = Date.parse(item.foundAt) + SINK_AFTER;
  item.sinksAt = safe ? null : new Date(sinksAt).toISOString();
  return safe || sinksAt > now;
});

const shots = new Set(kept.map((item) => item.image));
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

await writeFile(join(OUT, "feed.json"), JSON.stringify({ generatedAt: entry.at, sources: reports, items: kept, log }, null, 1));
await writeFile(join(OUT, "state.json"), JSON.stringify(state));
console.log(`${kept.length} items in the feed`);
if (Object.values(reports).every((r) => !r.ok)) process.exitCode = 1;
