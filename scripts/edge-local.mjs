// Run the built edge-function file locally, in a sandbox that offers only the Web APIs an edge runtime
// has (no `process`, `require`, `Buffer` or file system), behind a plain HTTP server.
//
//   node scripts/edge-local.mjs [dist-edge/pastel-skyline-edge.js] [port]
//
// Used by the tests and for previewing a bundle before uploading it to the provider.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

export function loadWorker(file) {
  const handlers = [];
  const pending = new Set();
  const sandbox = {
    addEventListener: (type, fn) => type === "fetch" && handlers.push(fn),
    fetch,
    Request,
    Response,
    Headers,
    URL,
    URLSearchParams,
    Blob,
    TextEncoder,
    TextDecoder,
    CompressionStream,
    DecompressionStream,
    ReadableStream,
    crypto: globalThis.crypto,
    atob,
    btoa,
    performance,
    WebAssembly,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    structuredClone,
    console,
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(file, "utf8"), sandbox, { filename: file });
  if (handlers.length !== 1) throw new Error("the bundle must register exactly one fetch listener");

  /** Dispatch one Request through the function, like the provider's runtime does. */
  async function dispatch(request) {
    let response = null;
    const event = {
      request,
      respondWith: (p) => (response = p),
      waitUntil: (p) => {
        const t = Promise.resolve(p).finally(() => pending.delete(t));
        pending.add(t);
      },
    };
    handlers[0](event);
    if (!response) throw new Error("fetch listener did not call respondWith");
    return response;
  }
  return { dispatch, settled: () => Promise.all([...pending]) };
}

export function serveWorker(file, port, host = "127.0.0.1") {
  const worker = loadWorker(file);
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    headers.set("x-real-ip", req.socket.remoteAddress ?? "");
    headers.set("x-edge-location", "local");
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
    });
    try {
      const r = await worker.dispatch(request);
      const out = Buffer.from(await r.arrayBuffer());
      const h = {};
      r.headers.forEach((v, k) => (h[k] = v));
      res.writeHead(r.status, h);
      res.end(out);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(String(err));
    }
  });
  return new Promise((ok) => server.listen(port, host, () => ok({ server, worker })));
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const file = resolve(process.argv[2] ?? "dist-edge/pastel-skyline-edge.js");
  const port = Number(process.argv[3] ?? 8788);
  await serveWorker(file, port, process.env.HOST ?? "127.0.0.1");
  console.log(`edge function ${file} on http://127.0.0.1:${port}`);
}
