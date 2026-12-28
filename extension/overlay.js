import { Repo, settings } from "./github.js";
import { base64, compress, load } from "./image.js";

const $ = (id) => document.getElementById(id);
const ticket = location.hash.slice(1);
const job = ticket ? (await chrome.storage.session.get(ticket))[ticket] : null;
if (ticket) await chrome.storage.session.remove(ticket);

const slug = (text) =>
  text.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "x";
const unique = (id, taken) => {
  let result = id;
  for (let n = 2; taken.includes(result); n++) result = `${id}-${n}`;
  return result;
};
const key = (url) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/[/#]+$/, "");
const oneLine = (text, limit) => {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
};

const inPage = (func, args = []) => chrome.scripting.executeScript({ target: { tabId: job.tabId }, func, args });
const close = () => inPage(() => document.getElementById("dredged-overlay")?.remove());

function say(form, text, kind = "info") {
  const status = form.querySelector(".status");
  status.textContent = text;
  status.dataset.kind = kind;
  if (text) status.scrollIntoView({ block: "nearest" });
}

let repo;
let page;

// ---------- Salvage ----------

const covers = [];
let current = 0;
const picked = new Set();

async function showCover() {
  $("position").textContent = covers.length ? `${current + 1} / ${covers.length}` : "0";
  $("previous").disabled = $("next").disabled = covers.length < 2;
  $("cover").hidden = !covers.length;
  $("cover-empty").hidden = Boolean(covers.length);
  if (!covers.length) return;
  const src = covers[current];
  try {
    const bitmap = await createImageBitmap(await load(src));
    if (src !== covers[current]) return;
    const canvas = $("cover");
    const scale = Math.min(1, 800 / bitmap.width);
    canvas.width = bitmap.width * scale;
    canvas.height = bitmap.height * scale;
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } catch {
    // The site does not hand this image out, so it cannot be saved either.
    const index = covers.indexOf(src);
    if (index < 0) return;
    covers.splice(index, 1);
    current = Math.min(current, Math.max(0, covers.length - 1));
    await showCover();
  }
}

const step = (by) => {
  current = (current + by + covers.length) % covers.length;
  showCover();
};

async function takeScreenshot() {
  const visible = (value) => inPage((v) => {
    const frame = document.getElementById("dredged-overlay");
    if (frame) frame.style.visibility = v;
    return new Promise((done) => setTimeout(done, 120));
  }, [value]);
  try {
    await visible("hidden");
    const shot = await chrome.tabs.captureVisibleTab(job.windowId, { format: "png" });
    covers.unshift(shot);
    current = 0;
  } catch {
    say($("salvage"), "The browser did not allow a screenshot here.", "error");
  } finally {
    await visible("visible");
  }
  await showCover();
}

function showHauls(hauls) {
  $("hauls").replaceChildren(
    ...hauls.map((haul) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.textContent = haul.name;
      const paint = () => chip.setAttribute("aria-pressed", picked.has(haul.id));
      chip.onclick = () => {
        if (!picked.delete(haul.id)) picked.add(haul.id);
        paint();
      };
      paint();
      return chip;
    }),
  );
}

async function salvage() {
  const form = $("salvage");
  const newHaul = $("new-haul").value.trim();
  if (!covers.length) return say(form, "Every find needs an image. Take a screenshot.", "error");
  if (!picked.size && !newHaul) return say(form, "Pick a haul or name a new one.", "error");

  say(form, "Salvaging …");
  const image = await compress(covers[current]);
  const encoded = await base64(image.blob);
  const url = job.item?.url ?? (page.url && new URL(page.url).pathname !== "/" ? page.url : page.pageUrl);
  const title = $("title").value.trim();
  let into = [];

  await repo.commit(async (read) => {
    const data = await read("data/hauls.json");
    const ids = [...picked].filter((id) => data.hauls.some((h) => h.id === id));
    if (newHaul) {
      let haul = data.hauls.find((h) => h.name.toLowerCase() === newHaul.toLowerCase());
      if (!haul) {
        haul = { id: unique(slug(newHaul), data.hauls.map((h) => h.id)), name: newHaul };
        data.hauls.push(haul);
      }
      ids.push(haul.id);
    }
    const old = data.items.find((i) => key(i.url) === key(url));
    const id = old?.id ?? unique(slug(title), data.items.map((i) => i.id));
    const item = {
      id,
      url,
      title,
      text: $("text").value.trim(),
      site: new URL(url).hostname.replace(/^www\./, ""),
      image: `data/images/${id}.webp`,
      width: image.width,
      height: image.height,
      hauls: [...new Set([...(old?.hauls ?? []), ...ids])],
      date: (job.item ?? page).date ?? old?.date ?? null,
      dateKind: (job.item ?? page).dateKind ?? old?.dateKind ?? null,
      savedAt: old?.savedAt ?? new Date().toISOString(),
    };
    data.items = [item, ...data.items.filter((i) => i !== old)];
    into = data.hauls.filter((h) => item.hauls.includes(h.id)).map((h) => h.name);
    await chrome.storage.local.set({ lastHauls: [...new Set(ids)] });
    return {
      message: `Salvaged: ${oneLine(title, 68)}\n\nSource: ${url};\nHauls: ${into.join(", ")};`,
      files: [{ path: "data/hauls.json", json: data }, { path: item.image, base64: encoded }],
    };
  });
  say(form, `Saved in ${into.join(", ")}.`);
  setTimeout(close, 1100);
}

// ---------- Dredge this site ----------

const scope = () => document.querySelector('input[name="scope"]:checked').value;

function showScope() {
  $("links").hidden = scope() !== "page" || !page.groups.length;
  const group = page.groups.find((g) => g.prefix === $("match").value);
  $("samples").replaceChildren(
    ...(group?.samples ?? []).map((sample) => {
      const li = document.createElement("li");
      li.textContent = sample.replace(/\s+/g, " ");
      return li;
    }),
  );
}

const option = (value, label) => new Option(label, value);

function showPackages(packages) {
  $("package").replaceChildren(...packages.map((p) => option(p.id, p.name)), option("", "New package …"));
  const toggle = () => ($("new-package-field").hidden = $("package").value !== "");
  $("package").onchange = toggle;
  toggle();
}

async function siteHint() {
  const origin = new URL(page.pageUrl).origin;
  if (page.feeds.length) return "RSS feed found";
  try {
    const robots = await fetch(`${origin}/robots.txt`).then((r) => (r.ok ? r.text() : ""));
    if (/^\s*sitemap:/im.test(robots)) return "Sitemap found";
    const sitemap = await fetch(`${origin}/sitemap.xml`);
    if (sitemap.ok && /<(urlset|sitemapindex)/.test(await sitemap.text())) return "Sitemap found";
  } catch {
    // Fall through: the dredger compares the links instead.
  }
  return "No feed or sitemap, compares the links on the homepage";
}

async function addSource() {
  const form = $("source");
  const name = $("name").value.trim();
  const newPackage = $("new-package").value.trim();
  if ($("package").value === "" && !newPackage) return say(form, "Give the new package a name.", "error");

  const site = scope() === "site";
  const url = site ? `${new URL(page.pageUrl).origin}/` : page.pageUrl;
  say(form, "Adding …");
  let duplicate = null;

  await repo.commit(async (read) => {
    const data = await read("data/sources.json");
    const all = data.packages.flatMap((p) => p.sources);
    duplicate = all.find((s) => key(s.url) === key(url) && (s.type === "site") === site);
    if (duplicate) throw new Error("duplicate");

    let pack = data.packages.find((p) => (newPackage && !$("package").value ? p.name.toLowerCase() === newPackage.toLowerCase() : p.id === $("package").value));
    if (!pack) {
      pack = { id: unique(slug(newPackage), data.packages.map((p) => p.id)), name: newPackage, weight: 3, sources: [] };
      data.packages.push(pack);
    }
    const source = { id: unique(slug(name), all.map((s) => s.id)), name, url, type: site ? "site" : "page" };
    if (!site && $("match").value) source.match = $("match").value;
    if ($("weight").value) source.weight = Number($("weight").value);
    if ($("keep").value) source.keep = Number($("keep").value);
    if ($("pin").checked) source.pin = 1;
    pack.sources.push(source);
    return {
      message: `New source: ${oneLine(name, 66)}\n\nPackage: ${pack.name};\nWatches: ${url};`,
      files: [{ path: "data/sources.json", json: data }],
    };
  }).catch((error) => {
    if (!duplicate) throw error;
  });

  if (duplicate) return say(form, `Already a source: ${duplicate.name}.`, "error");
  say(form, "Added. The first finds show up in a few minutes.");
  setTimeout(close, 1800);
}

// ---------- Start ----------

function show(mode) {
  for (const tab of document.querySelectorAll("[data-mode]")) tab.setAttribute("aria-selected", tab.dataset.mode === mode);
  $("connect").hidden = Boolean(repo);
  $("salvage").hidden = !repo || mode !== "salvage";
  $("source").hidden = !repo || mode !== "source";
}

function onSubmit(form, action) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector(".primary");
    if (button.disabled) return;
    button.disabled = true;
    try {
      await action();
    } catch (error) {
      say(form, error.message, "error");
    }
    button.disabled = false;
  });
}

async function start() {
  const config = await settings();
  if (config.token) repo = new Repo(config);

  document.addEventListener("keydown", (event) => event.key === "Escape" && close());
  document.body.addEventListener("mousedown", (event) => event.target === document.body && close());
  document.querySelector(".close").onclick = close;
  $("open-options").onclick = () => {
    chrome.runtime.openOptionsPage();
    close();
  };
  for (const tab of document.querySelectorAll("[data-mode]")) tab.onclick = () => show(tab.dataset.mode);
  document.querySelector(".tabs").hidden = false;
  document.querySelector('[data-mode="source"]').hidden = Boolean(job.item);
  document.querySelector(".dialog").hidden = false;
  show(job.mode);
  if (!repo) return;

  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: job.tabId }, files: ["links.js", "collect.js"] });
  page = result;

  const { lastHauls = [] } = await chrome.storage.local.get("lastHauls");
  covers.push(...(job.item ? [job.item.image] : [...new Set([job.image, ...page.images])]).filter((src) => /^(https?|data):/.test(src ?? "")));
  $("title").value = job.item?.title ?? page.title;
  $("text").value = oneLine(job.item?.text ?? page.text, 300);
  $("previous").onclick = () => step(-1);
  $("next").onclick = () => step(1);
  $("shoot").onclick = takeScreenshot;
  $("shoot").hidden = Boolean(job.item);
  onSubmit($("salvage"), salvage);

  $("name").value = page.site;
  $("match").replaceChildren(...page.groups.map((g) => option(g.prefix, `${g.prefix}  (${g.count} links)`)));
  $("match").onchange = showScope;
  $("page-hint").textContent = page.groups.length ? "New links on this page become entries" : "No list of entries found here";
  $("site-hint").textContent = "Looking for a feed …";
  $("weight").replaceChildren(option("", "Auto"), ...[1, 2, 3, 4, 5].map((n) => option(n, n)));
  $("keep").replaceChildren(option("", "Auto"), ...[3, 6, 12, 20, 30].map((n) => option(n, n)));
  document.querySelector(`input[name="scope"][value="${page.groups.length ? "page" : "site"}"]`).checked = true;
  for (const radio of document.querySelectorAll('input[name="scope"]')) radio.onchange = showScope;
  showScope();
  onSubmit($("source"), addSource);

  showCover();
  siteHint().then((hint) => ($("site-hint").textContent = hint));

  try {
    const [hauls, sources] = await Promise.all([repo.read("data/hauls.json"), repo.read("data/sources.json")]);
    for (const id of lastHauls) if (hauls.hauls.some((h) => h.id === id)) picked.add(id);
    showHauls(hauls.hauls);
    showPackages(sources.packages);
  } catch (error) {
    say($("salvage"), error.message, "error");
    say($("source"), error.message, "error");
  }
}

if (job) start();
