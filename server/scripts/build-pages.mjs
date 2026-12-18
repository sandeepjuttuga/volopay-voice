// Embeds the HTML pages in src/pages/ into src/pages.ts so the Worker can serve them.
// Each page has /*STYLE*/ (replaced by shared.css) and /*LIB*/ (replaced by lib.js).
import { readFileSync, writeFileSync } from "node:fs";
const dir = new URL("../src/pages/", import.meta.url);
const read = (f) => readFileSync(new URL(f, dir), "utf8");
const style = read("shared.css");
const lib = read("lib.js");
const names = ["landing", "auth", "app", "admin", "connect", "invite"];
const pages = {};
for (const n of names) {
  const src = read(`${n}.html`);
  if (!src.includes("/*STYLE*/") || !src.includes("/*LIB*/")) throw new Error(`${n}.html is missing /*STYLE*/ or /*LIB*/`);
  pages[n] = src.replace("/*STYLE*/", () => style).replace("/*LIB*/", () => lib);
}
writeFileSync(
  new URL("../src/pages.ts", import.meta.url),
  "// Generated from src/pages/*.html by scripts/build-pages.mjs. Edit those files, not this one.\nexport const PAGES = " +
    JSON.stringify(pages, null, 0) + " as const;\n",
);
console.log("Built pages:", names.join(", "));
