// Run after changing app.js or style.css, so browsers never mix old and new files.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const at = (path) => new URL(path, import.meta.url);
let html = readFileSync(at("index.html"), "utf8");
for (const file of ["app.js", "style.css"]) {
  const version = createHash("sha1").update(readFileSync(at(file))).digest("hex").slice(0, 8);
  html = html.replace(new RegExp(`"${file.replace(".", "\\.")}(\\?v=\\w+)?"`), `"${file}?v=${version}"`);
}
writeFileSync(at("index.html"), html);
