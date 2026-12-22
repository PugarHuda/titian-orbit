// Builds extension/dist (load it unpacked) and web/public/titian-paypal-extension.zip.
//   cd extension && npm ci --ignore-scripts && node build.mjs
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

const zk = "node_modules/@reclaimprotocol/zk-symmetric-crypto/lib/stwo/";
fs.rmSync("dist", { recursive: true, force: true });
fs.mkdirSync("dist");
for (const f of ["manifest.json", "background.js", "site.js", "prove.html", "prove.js", "find.js", "prover.html", "paypal-recipe.json"]) fs.copyFileSync(f, `dist/${f}`);
fs.copyFileSync(`${zk}s2circuits_bg.wasm`, "dist/s2circuits_bg.wasm");

// Reclaim ships its prover module for Node only, reading its WASM from disk; the browser client calls initSync
const src = fs.readFileSync(`${zk}s2circuits.cjs`, "utf8");
const tail = src.indexOf("const wasmPath = ");
if (tail < 0) throw new Error("s2circuits.cjs changed: check how it loads its WASM");
const s2 = src.slice(0, tail) + `let wasm;
exports.initSync = ({ module }) => { wasm = new WebAssembly.Instance(new WebAssembly.Module(module), __wbg_get_imports()).exports; wasm.__wbindgen_start(); };`;
await build({
  entryPoints: ["prover-src.js"], outfile: "dist/prover.js", bundle: true, minify: true, format: "iife", target: "chrome116", legalComments: "none",
  external: ["fs/promises", "path"], // Node-only branches of the attestor client, never reached here
  plugins: [{ name: "s2circuits", setup(b) {
    b.onResolve({ filter: /^s2circuits$/ }, () => ({ path: "s2circuits", namespace: "s2" }));
    b.onLoad({ filter: /.*/, namespace: "s2" }, () => ({ contents: s2, loader: "js" }));
  } }],
});
fs.rmSync("../web/public/titian-paypal-extension.zip", { force: true });
const zip = "../../web/public/titian-paypal-extension.zip";
if (process.platform === "win32") execFileSync(`${process.env.SystemRoot}/System32/tar.exe`, ["-a", "-cf", zip, ...fs.readdirSync("dist")], { cwd: "dist" }); // bsdtar writes zips
else execFileSync("zip", ["-qrX", zip, "."], { cwd: "dist" });
console.log("built dist/ and the zip:", fs.readdirSync("dist").map((f) => `${f} ${fs.statSync(`dist/${f}`).size}`).join(", "));
