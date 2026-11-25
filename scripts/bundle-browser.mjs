import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientOutDir = path.resolve(__dirname, "../dist/client");

fs.mkdirSync(clientOutDir, { recursive: true });
console.log("[Build] Prepared dist/client directory for NodeCG browser assets.");
