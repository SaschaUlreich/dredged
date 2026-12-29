import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import robotsParser from "robots-parser";

// Node gives every address of a site only 250 ms to answer, too short for some (ETIMEDOUT).
setDefaultAutoSelectFamilyAttemptTimeout(5000);

const AGENT = "DredgedBot";
export const USER_AGENT = `Mozilla/5.0 (compatible; ${AGENT}/0.1; +https://github.com/SaschaUlreich/dredged)`;
const TIMEOUT = 25_000;
const PAUSES = [4_000, 15_000]; // before the second and the third try
const robots = new Map();

async function request(url, accept, tries = PAUSES.length, extra = {}) {
  try {
    return await fetch(url, {
      headers: { "user-agent": USER_AGENT, accept, "accept-language": "en,de;q=0.8", ...extra },
      signal: AbortSignal.timeout(TIMEOUT),
      redirect: "follow",
    });
  } catch (error) {
    if (tries) {
      await new Promise((done) => setTimeout(done, PAUSES[PAUSES.length - tries]));
      return request(url, accept, tries - 1, extra);
    }
    const reason = error.name === "TimeoutError" ? "no answer" : error.cause?.code || error.cause?.message || error.message;
    throw Object.assign(new Error(`${new URL(url).hostname} unreachable (${reason})`), { unreachable: true });
  }
}

export async function robotsFor(url) {
  const { origin } = new URL(url);
  if (!robots.has(origin)) {
    robots.set(
      origin,
      (async () => {
        const address = `${origin}/robots.txt`;
        const res = await request(address, "text/plain");
        if (res.status >= 500) throw new Error(`robots.txt answered ${res.status}`);
        return robotsParser(address, res.ok ? await res.text() : "");
      })(),
    );
  }
  return robots.get(origin);
}

export async function assertAllowed(url) {
  const rules = await robotsFor(url);
  if (rules.isAllowed(url, AGENT) === false) throw new Error("blocked by robots.txt");
}

// Pages of one site are read one after the other, with a pause. A site that asks
// for a break (429) gets it: nothing more is read from it in this run.
const GAP = 1500;
const lines = new Map();
const resting = new Set();
function inLine(url, read) {
  const { hostname } = new URL(url);
  const turn = (lines.get(hostname) ?? Promise.resolve()).then(() => {
    if (resting.has(hostname)) throw Object.assign(new Error(`${hostname} asked for a break`), { unreachable: true });
    return read();
  });
  lines.set(hostname, turn.catch(() => {}).then(() => new Promise((done) => setTimeout(done, resting.has(hostname) ? 0 : GAP))));
  return turn;
}

const pages = new Map();
export function getPage(url) {
  const address = url.split("#")[0];
  if (!pages.has(address)) pages.set(address, getText(address));
  return pages.get(address);
}

export async function getText(url) {
  await assertAllowed(url);
  const res = await inLine(url, async () => {
    const answer = await request(url, "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
    if (answer.status !== 429) return answer;
    const { hostname } = new URL(url);
    resting.add(hostname);
    throw Object.assign(new Error(`${hostname} asked for a break`), { unreachable: true });
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { text: await res.text(), url: res.url, modified: res.headers.get("last-modified") };
}

// Images may be loaded side by side, but not after a site asked for a break.
async function askForImage(url, accept, tries, extra) {
  const { hostname } = new URL(url);
  if (resting.has(hostname)) throw Object.assign(new Error(`${hostname} asked for a break`), { unreachable: true });
  const res = await request(url, accept, tries, extra);
  if (res.status === 429) resting.add(hostname);
  return res;
}

export function mayAsk(url) {
  const { hostname } = new URL(url);
  if (resting.has(hostname)) throw Object.assign(new Error(`${hostname} asked for a break`), { unreachable: true });
}

// The size of a file without loading it. Unknown counts as 0.
export async function getSize(url) {
  const res = await askForImage(url, "video/*,*/*;q=0.8", 0, { range: "bytes=0-1" });
  await res.body?.cancel();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Number(res.headers.get("content-range")?.split("/")[1] ?? res.headers.get("content-length")) || 0;
}

export async function getImage(url) {
  const res = await askForImage(url, "image/avif,image/webp,image/*,*/*;q=0.8", 1);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// The first part of an image is enough to know its size.
export async function getImageHead(url, limit = 96 * 1024) {
  const res = await askForImage(url, "image/webp,image/*,*/*;q=0.8", 0, { range: `bytes=0-${limit - 1}` });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= limit) break;
  }
  return Buffer.concat(chunks);
}
