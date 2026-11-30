// Build the edge-function bundle: ONE self-contained JavaScript file (service-worker syntax) with the
// game client, the Rapier physics engine (WebAssembly embedded) and the stateless game server.
//
//   ORIGIN_URL=https://records.example.org EDGE_SECRET=<32+ random chars> node scripts/build-edge.mjs
//
// ORIGIN_URL   the Node.js edge node that keeps player names and records (this repo's server)
// EDGE_SECRET  shared with that server as EDGE_SHARED_SECRET; signs game tokens and reports
// EDGE_NODE_ID optional label shown in the game (default "edge-function")
// OUT          optional output path (default dist-edge/pastel-skyline-edge.js)
//
// The output contains the secret: keep it out of version control (dist-edge/ is git-ignored).

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fail = (msg) => {
  console.error(`build-edge: ${msg}`);
  process.exit(1);
};

const origin = process.env.ORIGIN_URL ?? "";
const secret = process.env.EDGE_SECRET ?? "";
const node = process.env.EDGE_NODE_ID || "edge-function";
const out = resolve(root, process.env.OUT || "dist-edge/pastel-skyline-edge.js");
try {
  const u = new URL(origin);
  if (!/^https?:$/.test(u.protocol)) throw new Error();
} catch {
  fail("set ORIGIN_URL to the records server, e.g. https://records.example.org");
}
if (secret.length < 32) fail("set EDGE_SECRET to at least 32 random characters (same value as the server's EDGE_SHARED_SECRET)");

// 1. the browser client
const client = spawnSync(process.execPath, [resolve(root, "scripts/build.mjs")], { cwd: root, stdio: "inherit" });
if (client.status !== 0) fail("client build failed");

// 2. the function: client files are embedded as text
const asText = {
  name: "client-as-text",
  setup(b) {
    b.onLoad({ filter: /[\\/]web[\\/](dist[\\/]app\.js|index\.html|styles\.css|favicon\.svg)$/ }, (args) => ({
      contents: readFileSync(args.path, "utf8"),
      loader: "text",
    }));
  },
};

mkdirSync(dirname(out), { recursive: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: ["edge/worker.js"],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  legalComments: "none",
  outfile: out,
  plugins: [asText],
  define: { __EDGE_CONFIG__: JSON.stringify({ origin, secret, node }) },
  metafile: true,
  logLevel: "warning",
});

const code = readFileSync(out);
const gz = gzipSync(code, { level: 9 }).length;
const inputs = Object.entries(result.metafile.outputs[Object.keys(result.metafile.outputs)[0]].inputs)
  .map(([p, v]) => [p.replace(/^.*node_modules\//, ""), v.bytesInOutput])
  .sort((a, b) => b[1] - a[1])
  .slice(0, 4);
console.log(`${out.replace(root + "/", "")}  ${(code.length / 1024).toFixed(0)} KiB (${(gz / 1024).toFixed(0)} KiB gzipped)`);
for (const [p, n] of inputs) console.log(`  ${(n / 1024).toFixed(0).padStart(6)} KiB  ${p}`);
