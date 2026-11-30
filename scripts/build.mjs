// Bundle the browser client (three.js + game modules) into web/dist/app.js.
import { build } from "esbuild";
import { rmSync } from "node:fs";

rmSync(new URL("../web/dist", import.meta.url), { recursive: true, force: true });

const result = await build({
  entryPoints: ["web/src/main.js"],
  bundle: true,
  format: "esm",
  target: ["es2022"],
  minify: true,
  sourcemap: true,
  legalComments: "linked",
  outfile: "web/dist/app.js",
  metafile: true,
  logLevel: "warning",
});

const out = result.metafile.outputs["web/dist/app.js"];
console.log(`web/dist/app.js  ${(out.bytes / 1024).toFixed(0)} KiB`);
