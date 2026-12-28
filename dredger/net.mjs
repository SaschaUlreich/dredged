import robotsParser from "robots-parser";

const AGENT = "DredgedBot";
const USER_AGENT = `Mozilla/5.0 (compatible; ${AGENT}/0.1; +https://github.com/SaschaUlreich/dredged)`;
const TIMEOUT = 25_000;
const robots = new Map();

async function request(url, accept, retry = true) {
  try {
    return await fetch(url, {
      headers: { "user-agent": USER_AGENT, accept, "accept-language": "en,de;q=0.8" },
      signal: AbortSignal.timeout(TIMEOUT),
      redirect: "follow",
    });
  } catch (error) {
    if (retry) {
      await new Promise((done) => setTimeout(done, 4000));
      return request(url, accept, false);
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

export async function getText(url) {
  await assertAllowed(url);
  const res = await request(url, "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { text: await res.text(), url: res.url, modified: res.headers.get("last-modified") };
}

export async function getImage(url) {
  const res = await request(url, "image/avif,image/webp,image/*,*/*;q=0.8");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
