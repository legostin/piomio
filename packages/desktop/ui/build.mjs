// Builds the app's own screens into ui/dist (Tauri's frontendDist): the bundled scripts, the setup page and its
// styles, the frame shown while Pio drives, an agent's cursor, and a demonstration's bar and frame-drawing window.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;
const out = join(here, "dist");
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [join(here, "src", "main.ts"), join(here, "src", "teach.ts")],
  outdir: out,
  bundle: true,
  format: "esm",
  target: "es2022",
  legalComments: "none",
  logLevel: "warning",
});
for (const f of ["index.html", "style.css", "frame.html", "cursor.html", "teach.html", "highlight.html"]) copyFileSync(join(here, f), join(out, f));
