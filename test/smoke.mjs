// Playwright smoke + axe-core check with fixture data, no network needed.
import { chromium } from "../../stonfi-miniapp/qa/node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const axe = readFileSync(new URL("../../tools/ui-tools/node_modules/axe-core/axe.min.js", import.meta.url), "utf8");
const fixture = {
  generatedAt: "2026-12-16T00:00:00.000Z", latestBlock: 533746000,
  stylusVersion: 3, expiryDays: 365, keepaliveDays: 31,
  activationCount: 2, extensionCount: 0,
  programs: [
    { program: "0x1111111111111111111111111111111111111111", version: 3, timeLeftSeconds: 864000, expiresAt: "2026-12-26T00:00:00.000Z", status: "critical" },
    { program: "0x2222222222222222222222222222222222222222", version: 2, timeLeftSeconds: 17280000, expiresAt: "2027-07-01T00:00:00.000Z", status: "active" },
  ],
};

import { createServer } from "node:http";
const server = createServer((req, res) => {
  if (req.url === "/data.json") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(fixture)); }
  else { res.setHeader("content-type", "text/html"); res.end(html); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch();
const page = await browser.newPage();
await page.route("**/data.json", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(fixture) }));
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.waitForSelector("tbody tr td a");
const rows = await page.locator("tbody tr").count();
if (rows !== 2) throw new Error(`expected 2 rows, got ${rows}`);
await page.fill("#search", "2222");
await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 1);
await page.fill("#search", "");
await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 2);
await page.addScriptTag({ content: axe });
const violations = await page.evaluate(async () => (await window.axe.run()).violations.map((v) => v.id));
await browser.close(); server.close();
if (violations.length) throw new Error("axe violations: " + violations.join(", "));
console.log("smoke ok: 2 rows, search filters, axe clean");
