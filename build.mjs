// Worker'ni bitta faylga yig'adi. GramJS uchun Node modullari Cloudflare'ning nodejs_compat'idan olinadi.
import { build } from "esbuild";
import { writeFileSync, mkdirSync } from "node:fs";

mkdirSync("dist", { recursive: true });
writeFileSync("dist/stub.js", "export default {}; export const SocksClient = {}; export class LocalStorage {}\n");
const banner = `import * as __net from "node:net"; import * as __util from "node:util"; import * as __crypto from "node:crypto"; import * as __os from "node:os"; import * as __path from "node:path"; import * as __fs from "node:fs"; import * as __events from "node:events";
const __mods = { net: __net, util: __util, crypto: __crypto, os: __os, path: __path, fs: __fs, events: __events };
globalThis.require ??= (n) => { const m = __mods[n.replace(/^node:/, "")]; if (!m) throw new Error("no module " + n); return m.default || m; };`;
await build({
  entryPoints: ["src/index.js"],
  bundle: true,
  format: "esm",
  platform: "browser",
  minify: true,
  outfile: "dist/worker.js",
  external: ["cloudflare:workers", "net", "fs", "os", "path", "crypto", "util", "events"],
  alias: { socks: "./dist/stub.js", "node-localstorage": "./dist/stub.js", constants: "./dist/stub.js" },
  banner: { js: banner },
  logLevel: "warning",
});
console.log("dist/worker.js tayyor");
