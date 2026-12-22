// Static machine-readable API: one JSON file per program address at
// public/api/v1/program/<address>.json, built from data.json with the
// same verdict code the dashboard uses. A 404 means the address is not
// a Stylus program in the census (Arbitrum One and Nova).
//
// CLI (rebuild from committed data): node src/api.mjs
import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync, existsSync } from "node:fs";
import { programFiles } from "../public/verdict.mjs";

export const API_DIR = new URL("../public/api/v1/program/", import.meta.url).pathname;

export function writeProgramApi(data, dir = API_DIR) {
  const files = programFiles(data);
  mkdirSync(dir, { recursive: true });
  let written = 0;
  for (const [address, body] of files) {
    const path = `${dir}${address}.json`;
    const text = JSON.stringify(body, null, 2) + "\n";
    if (existsSync(path) && readFileSync(path, "utf8") === text) continue;
    writeFileSync(path, text);
    written++;
  }
  // Drop files for addresses no longer in the data, never others.
  let removed = 0;
  for (const name of readdirSync(dir)) {
    const m = /^(0x[0-9a-f]{40})\.json$/.exec(name);
    if (m && !files.has(m[1])) { unlinkSync(`${dir}${name}`); removed++; }
  }
  return { total: files.size, written, removed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const data = JSON.parse(readFileSync(new URL("../public/data.json", import.meta.url), "utf8"));
  const r = writeProgramApi(data);
  console.log(`program api: ${r.total} files, ${r.written} written, ${r.removed} removed`);
}
