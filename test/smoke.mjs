// Playwright smoke + axe-core check with fixture data, no network needed.
// Needs playwright and axe-core: npm i --no-save playwright axe-core && npx playwright install chromium
// PLAYWRIGHT_MODULE and AXE_PATH override where they are loaded from.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const pw = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const { chromium } = pw.default ?? pw;

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const rootHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const axe = readFileSync(process.env.AXE_PATH || createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const fixture = {
  generatedAt: "2026-12-16T00:00:00.000Z", latestBlock: 533746000,
  stylusVersion: 3, expiryDays: 365, keepaliveDays: 31,
  activationCount: 3, extensionCount: 1,
  programCount: 3, uniqueCodehashCount: 2,
  activeCount: 2, activeUniqueCodehashCount: 1,
  needsUpgradeCount: 1, needsUpgradeUniqueCodehashCount: 1,
  earliestActiveExpiry: "2027-08-20T18:59:55.000Z",
  ethPriceUsd: 1400,
  versionRisk: { currentVersion: 3, nextVersion: 4, activeAtRisk: 2 },
  keepaliveCost: { medianDataFeeEth: 0.00009, ethPriceUsd: 1400, medianCostUsd: 0.126, medianCostCents: 12.6 },
  chains: [{ id: "one" }, { id: "nova" }],
  // daysLeft is stale on purpose: the page must count days live from
  // expiresAt, not trust the number baked in at scan time.
  nextExpiries: [{ program: "0x1111111111111111111111111111111111111111", chain: "Arbitrum One", status: "active", expiresAt: "2027-08-20T18:59:55.000Z", daysLeft: 999 }],
  senders: { senderCount: 2, activeSenderCount: 1, needsUpgradeSenderCount: 1, unknownSenderCount: 0, largestSenderPrograms: 2 },
  programs: [
    { program: "0x1111111111111111111111111111111111111111", codeHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", version: 3, timeLeftSeconds: 21390545, expiresAt: "2027-08-20T18:59:55.000Z", status: "active", chain: "Arbitrum One", activationSender: "0x4444444444444444444444444444444444444444", events30d: 50, balanceEth: 1.5, verifiedName: "BusyProgram", dataFeeWei: "90000000000000" },
    { program: "0x3333333333333333333333333333333333333333", codeHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", version: 3, timeLeftSeconds: 22000000, expiresAt: "2027-08-27T00:00:00.000Z", status: "active", chain: "Arbitrum Nova", activationSender: "0x4444444444444444444444444444444444444444", events30d: 2, balanceEth: 0, verifiedName: null, dataFeeWei: "80000000000000" },
    { program: "0x2222222222222222222222222222222222222222", codeHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", version: 2, timeLeftSeconds: null, expiresAt: null, status: "needs upgrade", chain: "Arbitrum One", activationSender: "0x5555555555555555555555555555555555555555", events30d: 0, balanceEth: 0, verifiedName: null, dataFeeWei: "70000000000000" },
  ],
};

import { createServer } from "node:http";
const server = createServer((req, res) => {
  if (req.url === "/data.json") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(fixture)); }
  else if (req.url.endsWith(".mjs")) { res.setHeader("content-type", "text/javascript"); res.end(readFileSync(new URL("../public/" + req.url.split("/").pop(), import.meta.url))); }
  else if (req.url === "/" || req.url === "/index.html") { res.setHeader("content-type", "text/html"); res.end(rootHtml); }
  else { res.setHeader("content-type", "text/html"); res.end(html); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch();
const page = await browser.newPage();
// No network: third party requests (web fonts) get an empty answer so
// the console error check below only sees errors from this page.
await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.fulfill({ status: 200, body: "", headers: { "access-control-allow-origin": "*", "content-type": "text/css" } }));
await page.route("**/data.json", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(fixture) }));
await page.emulateMedia({ colorScheme: "dark" });
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(e.message));
// Root URL must send visitors to the dashboard.
// A shared link to the root keeps its #address on the way.
await page.goto(`http://127.0.0.1:${server.address().port}/#0x2222222222222222222222222222222222222222`);
await page.waitForURL(/\/public\/#0x2222222222222222222222222222222222222222$/, { timeout: 5000 });
await page.waitForFunction(() => document.getElementById("check-result").innerText.includes("Affected: off now"));
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.waitForURL(/\/public\/$/, { timeout: 5000 });
// Theme: prefers-color-scheme default, toggle, persistence.
if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== "dark") throw new Error("dark prefers-color-scheme default not applied");
if ((await page.locator("#theme-toggle").getAttribute("aria-label")) !== "Switch to light theme") throw new Error("theme toggle label wrong in dark theme");
await page.waitForSelector("tbody tr td a");
const rows = await page.locator("#rows tr").count();
if (rows !== 3) throw new Error(`expected 3 rows, got ${rows}`);
const bodyText = await page.locator("body").innerText();
for (const phrase of [
  "Needs upgrade means off now",
  "1 programs are on Stylus version 2 while the chain runs version 3",
  "not running now",
  "Keepalive cannot save them",
  "earliest active expiry is 20 Aug 2027",
  "not urgent yet",
  "Only 1 lifetime extension has ever been recorded",
  "Almost nobody calls keepalive",
  "This matters most for version 2 teams: 1 version 2 programs",
  "screening pack is planned",
  "Independent project, not affiliated with Offchain Labs",
  "416 version 2 programs on Arbitrum One are off now",
  "the live counts below show 419 off",
  "Unique codehashes",
  "All dates are shown in UTC",
  "20 Aug 2027",
  "Biggest risk: the next Stylus version",
  "all 2 active programs become needs upgrade overnight",
  "Median cost to keep a program alive: about $0.13",
  "12.6 cents",
  "Census snapshot, 16 Dec 2026, 05:29 UTC, Arbitrum One block 533752056",
  "read from the ArbWasm precompile, snapshot below",
  "Last updated",
  "Alerts without an account",
  "BusyProgram",
  "Arbitrum Nova",
  "Keepalive",
  "Verify with cast",
  "off, keepalive cannot help",
  "Do not trust this dashboard blindly",
  "Programs are not teams: 3 programs were activated by 2 activation senders",
  "A sender is not proof of a team",
  "2 Activation senders",
]) {
  if (!bodyText.includes(phrase)) throw new Error(`missing dashboard text: ${phrase}`);
}
const expectedDays = Math.floor((Date.parse("2027-08-20T18:59:55.000Z") - Date.now()) / 86400000);
const nextText = await page.locator("#next-expiry-list").innerText();
if (nextText.includes("999 days")) throw new Error("next expiries show stale scan-time days left");
if (!nextText.includes(expectedDays + " days left")) throw new Error(`next expiries days left not live: ${nextText}`);
const nextLink = await page.locator('#next-expiry-list a').first().getAttribute("href");
if (!nextLink.startsWith("https://arbiscan.io/address/0x1111")) throw new Error("next expiry link wrong: " + nextLink);
if (bodyText.includes("UTC UTC")) throw new Error("doubled UTC in dashboard text");
for (const sales of ["best reason to contact teams", "If teams do not reply", "Who pays", "Demand test plan", "payer", "outreach list"]) {
  if (bodyText.includes(sales)) throw new Error("internal sales or outreach line on public page: " + sales);
}
if (bodyText.includes("Loading live data")) throw new Error("stale live loading text");
if (bodyText.includes("_")) throw new Error("underscore in visible dashboard text");
if (bodyText.includes("—")) throw new Error("em dash in visible dashboard text");
await page.fill("#search", "2222");
await page.waitForFunction(() => document.querySelectorAll("#rows tr").length === 1);
await page.fill("#search", "bbbb");
await page.waitForFunction(() => document.querySelectorAll("#rows tr").length === 1);
await page.fill("#search", "4444");
await page.waitForFunction(() => document.querySelectorAll("#rows tr").length === 2);
await page.fill("#search", "");
await page.waitForFunction(() => document.querySelectorAll("#rows tr").length === 3);
await page.click("#view-groups");
await page.waitForFunction(() => !document.getElementById("group-table").hidden);
const groupRows = await page.locator("#group-rows tr").count();
if (groupRows !== 2) throw new Error(`expected 2 codehash groups, got ${groupRows}`);
const groupText = await page.locator("#group-table").innerText();
const novaGroupLink = await page.locator('#group-rows a[href*="3333333333333333333333333333333333333333"]').getAttribute("href");
if (!novaGroupLink.startsWith("https://nova.arbiscan.io/")) throw new Error("Nova program in codehash group links to the wrong explorer: " + novaGroupLink);
if (!groupText.includes("0xaaaaaaaa...aaaaaa")) throw new Error("group codehash not rendered");
// "Is my program affected?" checker: verdicts, permalink, JSON link.
await page.fill("#check-input", "  0x2222222222222222222222222222222222222222 ");
await page.click("#check-form button[type=submit]");
await page.waitForFunction(() => location.hash === "#0x2222222222222222222222222222222222222222");
await page.waitForFunction(() => document.getElementById("check-result").innerText.includes("Affected: off now"));
let checkText = await page.locator("#check-result").innerText();
for (const phrase of ["ProgramNeedsUpgrade(2, 3)", "activations@arbitrum.foundation", "Keepalive cannot help", "Program v2, chain v3", "0.000070 ETH", "Verify yourself", "Latest scan"]) {
  if (!checkText.includes(phrase)) throw new Error("checker verdict missing: " + phrase);
}
if ((await page.locator('#check-result a:text("JSON for bots")').getAttribute("href")) !== "api/v1/program/0x2222222222222222222222222222222222222222.json") throw new Error("checker JSON link wrong");
// Permalink: opening #address renders the verdict, with live days left.
await page.evaluate(() => { location.hash = "#0x1111111111111111111111111111111111111111"; });
await page.waitForFunction(() => document.getElementById("check-result").innerText.includes("Not affected: running"));
checkText = await page.locator("#check-result").innerText();
if (!checkText.includes(expectedDays + " days left")) throw new Error("checker days left not live: " + checkText);
if (!checkText.includes("codehashKeepalive(bytes32)")) throw new Error("checker keepalive command missing");
// Regression: the table's cast keepalive command once sent exactly the
// last activation fee, which reverts when the current fee is higher.
// It must send the fee plus about 20 percent, rounded up.
const keepaliveCasts = await page.locator("code.cast").allTextContents();
if (!keepaliveCasts.some((t) => t.includes("codehashKeepalive(bytes32)") && t.includes("--value 110000000000000 "))) throw new Error("cast keepalive value has no buffer: " + keepaliveCasts.filter((t) => t.includes("Keepalive")).join(" | "));
await page.evaluate(() => { location.hash = "#0x3333333333333333333333333333333333333333"; });
await page.waitForFunction(() => document.getElementById("check-result").innerText.includes("Arbitrum Nova"));
if (!(await page.locator('#check-result a[href^="https://nova.arbiscan.io/address/0x3333"]').count())) throw new Error("checker Nova explorer link wrong");
await page.evaluate(() => { location.hash = "#0x4444444444444444444444444444444444444444"; });
await page.waitForFunction(() => document.getElementById("check-result").innerText.includes("This address activated 2 programs"));
await page.evaluate(() => { location.hash = "#0x9999999999999999999999999999999999999999"; });
await page.waitForFunction(() => document.getElementById("check-result").innerText.includes("Not a Stylus program in this census"));
await page.fill("#check-input", "<img src=x onerror=alert(1)>");
await page.click("#check-form button[type=submit]");
await page.waitForFunction(() => document.getElementById("check-result").innerText.includes("That is not an address"));
if (await page.locator("#check-result img").count()) throw new Error("checker rendered unescaped input");
// Leave a verdict on screen so axe and the mobile checks cover it.
await page.evaluate(() => { location.hash = "#0x2222222222222222222222222222222222222222"; });
await page.waitForFunction(() => document.getElementById("check-result").innerText.includes("Affected: off now"));
await page.click("#view-usage");
await page.waitForFunction(() => document.querySelector("#rows tr td").textContent.includes("1111"));
await page.click("#view-programs");
// Cast command is rendered per row and names the exact check.
const castText = await page.locator("#rows").textContent();
if (!castText.includes("cast call 0x0000000000000000000000000000000000000071")) throw new Error("cast check command missing");
// Alert files are generated in the browser, so no alerts folder needs
// hosting. Clicking Calendar and RSS must download real files.
if (await page.locator("a[href^='alerts/']").count()) throw new Error("stale alerts folder links still rendered");
for (const [kind, needle] of [["ics", "BEGIN:VCALENDAR"], ["rss", "<rss version=\"2.0\">"]]) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click(`[data-alert='${kind}'][data-program='0x1111111111111111111111111111111111111111']`),
  ]);
  if (!download.suggestedFilename().endsWith("." + kind)) throw new Error(`alert download filename wrong: ${download.suggestedFilename()}`);
  const path = await download.path();
  const content = readFileSync(path, "utf8");
  if (!content.includes(needle)) throw new Error(`${kind} download missing ${needle}`);
  if (!content.includes("0x1111111111111111111111111111111111111111")) throw new Error(`${kind} download missing program address`);
  if (kind === "ics" && !content.includes("DTSTART:20270721T185955Z")) throw new Error("ics 30 day warning date wrong");
}
// Wallet mock: simulation reverts InsufficientValue with the fee, then the
// button must estimate gas and send codehashKeepalive with fee plus 20
// percent buffer. Wallets nest revert data differently, so cover all three
// shapes: e.data, e.data.data (MetaMask), and e.error.data.
const revertHex = "0x09781ab7" + "0".repeat(64) + (90000000000000n).toString(16).padStart(64, "0");
for (const shape of ["data", "data.data", "error.data"]) {
  await page.evaluate(({ shape, revertHex }) => {
    window.__walletCalls = [];
    window.ethereum = {
      request: async ({ method, params }) => {
        window.__walletCalls.push({ method, params });
        if (method === "eth_requestAccounts") return ["0x9999999999999999999999999999999999999999"];
        if (method === "wallet_switchEthereumChain") return null;
        if (method === "eth_call") {
          const err = new Error("execution reverted");
          if (shape === "data") err.data = revertHex;
          else if (shape === "data.data") err.data = { code: 3, message: "execution reverted", data: revertHex };
          else err.error = { code: 3, message: "execution reverted", data: revertHex };
          throw err;
        }
        if (method === "eth_estimateGas") return "0x186a0";
        if (method === "eth_sendTransaction") return "0x" + "ab".repeat(32);
        throw new Error("unexpected method " + method);
      },
    };
    document.getElementById("wallet-status").textContent = "";
  }, { shape, revertHex });
  await page.click("[data-keepalive='0x1111111111111111111111111111111111111111']");
  await page.waitForFunction(() => document.getElementById("wallet-status").textContent.includes("Keepalive transaction sent"));
  const walletCalls = await page.evaluate(() => window.__walletCalls);
  const estimate = walletCalls.find((c) => c.method === "eth_estimateGas");
  if (!estimate) throw new Error(`eth_estimateGas not called before send (${shape})`);
  const send = walletCalls.find((c) => c.method === "eth_sendTransaction");
  if (!send) throw new Error(`keepalive transaction not sent (${shape})`);
  if (walletCalls.indexOf(estimate) > walletCalls.indexOf(send)) throw new Error(`estimateGas must run before send (${shape})`);
  const tx = send.params[0];
  if (tx.to !== "0x0000000000000000000000000000000000000071") throw new Error("keepalive to wrong address: " + tx.to);
  if (!tx.data.startsWith("0xc689bad5")) throw new Error("keepalive selector wrong: " + tx.data);
  if (!tx.data.endsWith("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")) throw new Error("keepalive codehash wrong: " + tx.data);
  const expectedValue = 90000000000000n + 90000000000000n / 5n;
  if (BigInt(tx.value) !== expectedValue) throw new Error(`keepalive value wrong (${shape}): ` + tx.value);
  if (BigInt(estimate.params[0].value) !== expectedValue) throw new Error(`estimateGas value wrong (${shape})`);
  if (tx.gas !== "0x186a0") throw new Error(`estimated gas not passed to send (${shape}): ` + tx.gas);
  const switched = walletCalls.find((c) => c.method === "wallet_switchEthereumChain");
  if (!switched || switched.params[0].chainId !== "0xa4b1") throw new Error("chain switch missing or wrong");
}
// Estimate failure must stop the send so no gas is wasted.
await page.evaluate(({ revertHex }) => {
  window.__walletCalls = [];
  window.ethereum = {
    request: async ({ method, params }) => {
      window.__walletCalls.push({ method, params });
      if (method === "eth_requestAccounts") return ["0x9999999999999999999999999999999999999999"];
      if (method === "wallet_switchEthereumChain") return null;
      if (method === "eth_call") {
        const err = new Error("execution reverted");
        err.data = { data: revertHex };
        throw err;
      }
      if (method === "eth_estimateGas") throw new Error("execution reverted");
      if (method === "eth_sendTransaction") return "0x" + "ab".repeat(32);
      throw new Error("unexpected method " + method);
    },
  };
  document.getElementById("wallet-status").textContent = "";
}, { revertHex });
await page.click("[data-keepalive='0x1111111111111111111111111111111111111111']");
await page.waitForFunction(() => document.getElementById("wallet-status").textContent.includes("no gas was spent"));
const failCalls = await page.evaluate(() => window.__walletCalls);
if (failCalls.some((c) => c.method === "eth_sendTransaction")) throw new Error("transaction sent despite estimateGas failure");
// A wallet that does not know the chain yet (error 4902, common for
// Nova) gets it added, then the keepalive goes on.
await page.evaluate(({ revertHex }) => {
  window.__walletCalls = [];
  let switches = 0;
  window.ethereum = {
    request: async ({ method, params }) => {
      window.__walletCalls.push({ method, params });
      if (method === "eth_requestAccounts") return ["0x9999999999999999999999999999999999999999"];
      if (method === "wallet_switchEthereumChain") { if (switches++ === 0) { const e = new Error("Unrecognized chain"); e.code = 4902; throw e; } return null; }
      if (method === "wallet_addEthereumChain") return null;
      if (method === "eth_call") { const err = new Error("execution reverted"); err.data = revertHex; throw err; }
      if (method === "eth_estimateGas") return "0x186a0";
      if (method === "eth_sendTransaction") return "0x" + "ab".repeat(32);
      throw new Error("unexpected method " + method);
    },
  };
  document.getElementById("wallet-status").textContent = "";
}, { revertHex });
await page.click("[data-keepalive='0x1111111111111111111111111111111111111111']");
await page.waitForFunction(() => document.getElementById("wallet-status").textContent.includes("Keepalive transaction sent"));
const addCalls = await page.evaluate(() => window.__walletCalls);
const added = addCalls.find((c) => c.method === "wallet_addEthereumChain");
if (!added || added.params[0].chainId !== "0xa4b1" || !added.params[0].rpcUrls[0].startsWith("https://")) throw new Error("unknown chain was not added to the wallet");
await page.addScriptTag({ content: axe });
const darkViolations = await page.evaluate(async () => (await window.axe.run()).violations.map((v) => v.id));
if (darkViolations.length) throw new Error("axe violations in dark theme: " + darkViolations.join(", "));
await page.click("#theme-toggle");
await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
if ((await page.evaluate(() => localStorage.getItem("stylus-guardian-theme"))) !== "light") throw new Error("light theme choice not persisted");
if ((await page.locator("#theme-toggle").getAttribute("aria-label")) !== "Switch to dark theme") throw new Error("theme toggle label wrong in light theme");
const lightViolations = await page.evaluate(async () => (await window.axe.run()).violations.map((v) => v.id));
if (lightViolations.length) throw new Error("axe violations in light theme: " + lightViolations.join(", "));
// Stored choice wins over the dark system preference after reload.
await page.reload();
await page.waitForSelector("tbody tr td a");
await page.waitForFunction(() => document.getElementById("check-result").innerText.includes("Affected: off now"));
if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== "light") throw new Error("persisted light theme not restored after reload");
await page.click("#theme-toggle");
await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
// Mobile: no horizontal page scroll or wobble, and each table row renders
// as a small card (no sideways table scroll under 720px).
for (const width of [320, 360, 390]) {
  await page.setViewportSize({ width, height: 800 });
  await page.waitForTimeout(150);
  const mobile = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const offenders = [];
    document.querySelectorAll("*").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width && (r.right > vw + 0.5 || r.left < -0.5)) offenders.push(el.tagName + "." + String(el.className).slice(0, 40));
    });
    return { vw, scrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth, offenders };
  });
  if (mobile.scrollWidth > mobile.vw || mobile.bodyScrollWidth > mobile.vw) {
    throw new Error(`horizontal page scroll at ${width}px: scrollWidth ${mobile.scrollWidth}/${mobile.bodyScrollWidth} > viewport ${mobile.vw}`);
  }
  if (mobile.offenders.length) throw new Error(`elements overflow viewport at ${width}px: ${mobile.offenders.join(", ")}`);
  const card = await page.evaluate(() => {
    const tr = document.querySelector("#rows tr");
    const wrap = document.querySelector(".tablewrap");
    return { display: getComputedStyle(tr).display, wrapScrolls: wrap.scrollWidth > wrap.clientWidth + 0.5 };
  });
  if (card.display !== "block" && card.display !== "grid") throw new Error(`mobile row is not a card at ${width}px: display ${card.display}`);
  if (card.wrapScrolls) throw new Error(`table wrapper still scrolls sideways at ${width}px`);
}
if (consoleErrors.length) throw new Error("console errors: " + consoleErrors.join(" | "));
await browser.close(); server.close();
console.log("smoke ok: root redirect, checker verdicts and permalinks, live days left, no console errors, 3 rows, usage rank, risk banner, cost cents, alerts, Nova, search, groups, UTC, keepalive wallet flow, cast commands, theme toggle persisted, axe clean both themes, no mobile horizontal scroll");
