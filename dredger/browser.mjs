import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { assertAllowed } from "./net.mjs";

const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const SHOT_LIMIT = 50 * 1024;
let browser;

async function open(url) {
  await assertAllowed(url);
  browser ??= await puppeteer.launch({ executablePath: CHROME, args: ["--no-sandbox", "--hide-scrollbars"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  try {
    const res = await page.goto(url, { waitUntil: "networkidle2", timeout: 30_000 }).catch((error) => {
      // Sites with endless requests never go idle, but are usually painted by now.
      if (error.name !== "TimeoutError") throw error;
      return null;
    });
    if (res && !res.ok()) throw new Error(`HTTP ${res.status()}`);
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
}

export async function renderHtml(url) {
  const page = await open(url);
  try {
    return await page.content();
  } finally {
    await page.close();
  }
}

export async function compress(input, limit = SHOT_LIMIT) {
  for (const width of [800, 640, 480]) {
    for (const quality of [78, 62, 46, 32]) {
      const { data, info } = await sharp(input)
        .resize({ width, withoutEnlargement: true })
        .webp({ quality })
        .toBuffer({ resolveWithObject: true });
      if (data.length <= limit) return { data, width: info.width, height: info.height };
    }
  }
  throw new Error("could not compress screenshot");
}

export async function screenshot(url) {
  const page = await open(url);
  try {
    // Hides the usual consent layers; nothing is accepted or clicked.
    await page.addStyleTag({
      content: `#onetrust-consent-sdk,#CybotCookiebotDialog,#CybotCookiebotDialogBodyUnderlay,#usercentrics-root,
        #usercentrics-cmp-ui,.cky-consent-container,.cc-window,#cookie-law-info-bar,#BorlabsCookieBox,
        [id*="cookie" i][class*="banner" i],[class*="cookie-banner" i],[class*="cookie-consent" i]{display:none!important}`,
    }).catch(() => {});
    await new Promise((done) => setTimeout(done, 1500));
    return await compress(await page.screenshot({ type: "png" }));
  } finally {
    await page.close();
  }
}

export async function closeBrowser() {
  await browser?.close();
}
