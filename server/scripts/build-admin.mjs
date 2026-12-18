// Embeds src/admin.html into src/admin.ts so the Worker can serve it.
import { readFileSync, writeFileSync } from "node:fs";
const html = readFileSync(new URL("../src/admin.html", import.meta.url), "utf8");
writeFileSync(
  new URL("../src/admin.ts", import.meta.url),
  "// Generated from admin.html by scripts/build-admin.mjs. Edit admin.html.\nexport const ADMIN_HTML = " + JSON.stringify(html) + ";\n",
);
