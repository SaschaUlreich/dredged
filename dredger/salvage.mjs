// Copies the images of saved finds into data/images (max. 50 KB) and removes unused ones.
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compress } from "./browser.mjs";
import { getImage } from "./net.mjs";

const ROOT = process.env.ROOT || new URL("..", import.meta.url).pathname;
const FILE = join(ROOT, "data/hauls.json");
const FOLDER = join(ROOT, "data/images");

const data = JSON.parse(await readFile(FILE, "utf8"));
await mkdir(FOLDER, { recursive: true });
let copied = 0;

for (const item of data.items) {
  if (!/^https?:/.test(item.image)) continue;
  try {
    const image = await compress(await getImage(item.image));
    const path = `data/images/${item.id}.webp`;
    await writeFile(join(ROOT, path), image.data);
    Object.assign(item, { image: path, width: image.width, height: image.height });
    copied++;
  } catch (error) {
    // The original stays linked, the next run tries again.
    console.log(`${item.title}: ${error.message}`);
  }
}

const used = new Set(data.items.map((item) => item.image));
let removed = 0;
for (const file of await readdir(FOLDER)) {
  if (used.has(`data/images/${file}`)) continue;
  await rm(join(FOLDER, file));
  removed++;
}

if (copied) await writeFile(FILE, `${JSON.stringify(data, null, 2)}\n`);
console.log(`${copied} copied, ${removed} removed`);
