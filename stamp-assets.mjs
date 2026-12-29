// Run after changing a script or stylesheet of the page, so browsers never mix old and new files.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const at = (path) => new URL(path, import.meta.url);
const version = (path) => createHash("sha1").update(readFileSync(at(path))).digest("hex").slice(0, 8);

function stamp(target, files) {
  let text = readFileSync(at(target), "utf8");
  for (const file of files) {
    text = text.replace(new RegExp(`"${file.replaceAll(".", "\\.")}(\\?v=\\w+)?"`), `"${file}?v=${version(file)}"`);
  }
  writeFileSync(at(target), text);
}

stamp("app.js", ["./extension/github.js", "./touch.js", "./look.js", "./headline.js"]);
stamp("index.html", ["app.js", "style.css"]);
