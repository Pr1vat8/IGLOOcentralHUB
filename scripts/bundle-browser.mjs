import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, "../dist");
const clientOutDir = path.resolve(distDir, "client");

fs.mkdirSync(clientOutDir, { recursive: true });

const modules = {
  "../shared/types": fs.readFileSync(path.resolve(distDir, "shared/types.js"), "utf8"),
  "../shared/profiles": fs.readFileSync(
    path.resolve(distDir, "shared/profiles/index.js"),
    "utf8"
  ),
  "../shared/webrtc-tuning": fs.readFileSync(
    path.resolve(distDir, "shared/webrtc-tuning.js"),
    "utf8"
  ),
  "./types": fs.readFileSync(path.resolve(distDir, "shared/types.js"), "utf8"),
  "./igloo-client": fs.readFileSync(
    path.resolve(distDir, "client/igloo-client.js"),
    "utf8"
  ),
};

const bundleSource = `/* IGLOOcentralHUB Browser Client Bundle (Auto-generated) */
(function () {
  const registry = ${JSON.stringify(modules)};
  const cache = {};
  function requireModule(id) {
    if (cache[id]) return cache[id].exports;
    const code = registry[id];
    if (!code) throw new Error("Module not found in browser bundle: " + id);
    const module = { exports: {} };
    cache[id] = module;
    const fn = new Function("exports", "require", "module", code);
    fn(module.exports, requireModule, module);
    return module.exports;
  }
  requireModule("./igloo-client");
})();
`;

const bundlePath = path.resolve(clientOutDir, "igloo-client.bundle.js");
fs.writeFileSync(bundlePath, bundleSource, "utf8");
console.log(
  `[Build] Built browser client bundle -> dist/client/igloo-client.bundle.js (${bundleSource.length} bytes)`
);
