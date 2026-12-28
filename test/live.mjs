// Weekly live check: the published site and data against the chain.
// Read only. Uses public RPCs with the scanner's retry and fallback,
// and eth_call with a balance state override to prove the published
// keepalive value would succeed, so no ETH is ever spent.
//
// Fails (exit 1) on regressions: site or data down, stale data (the
// daily scan stopped), data that fails the gate, verdict files out of
// step with data.json, published expiries the chain contradicts, a
// published keepalive value the chain would reject, or a dashboard
// that does not render. Chain changes that are news rather than bugs
// (a Stylus version bump, ArbOS 70 deactivation powers) are printed
// as GitHub warnings.
//
// SITE overrides the base URL (default: the GitHub Pages site).
import { CHAINS, rpc, SELECTORS, ARBWASM, KEEPALIVE_SELECTOR, revertName, insufficientValueWant, isStale } from "../src/scan.mjs";
import { validatePayload } from "../src/validate.mjs";
import { programFiles, keepaliveValueWei, stableExpiry } from "../public/verdict.mjs";

const SITE = (process.env.SITE || "https://pedieth.github.io/stylus-guardian/").replace(/\/?$/, "/");
const failures = [];
const fail = (m) => { failures.push(m); console.log(`::error::${m}`); };
const warn = (m) => console.log(`::warning::${m}`);
const ok = (m) => console.log(`ok  ${m}`);

async function get(path, { json = false } = {}) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(SITE + path, { headers: { "user-agent": "stylus-guardian-live-check" }, signal: AbortSignal.timeout(30000) });
      return { status: res.status, body: json && res.ok ? await res.json() : await res.text() };
    } catch (e) { last = e; await new Promise((r) => setTimeout(r, 2000 * (i + 1))); }
  }
  throw new Error(`GET ${SITE + path} failed: ${last?.message}`);
}

// 1. Site and data.
const root = await get("");
if (root.status !== 200 || !root.body.includes("public/")) fail(`site root: HTTP ${root.status} or no redirect to public/`);
else ok("site root redirects to the dashboard");
const page = await get("public/");
if (page.status !== 200 || !page.body.includes("Stylus Guardian")) fail(`dashboard: HTTP ${page.status}`);
else ok("dashboard HTML served");
for (const asset of ["public/verdict.mjs", "public/logo.png", "public/og.png"]) {
  const r = await get(asset);
  if (r.status !== 200) fail(`${asset}: HTTP ${r.status}`);
}
const dataRes = await get("public/data.json", { json: true });
if (dataRes.status !== 200) { fail(`data.json: HTTP ${dataRes.status}`); finish(); }
const d = dataRes.body;
const gate = validatePayload(d, null, { nowMs: Date.parse(d.generatedAt) });
if (gate.length) fail("published data fails the sanity gate: " + gate.join("; "));
else ok(`data.json passes the gate: ${d.programCount} programs, ${d.activeCount} active`);
if (isStale(d.generatedAt)) fail(`data is stale: generated ${d.generatedAt}, the daily scan has not published for over 48 hours`);
else ok(`data is fresh: ${d.generatedAt}`);

// 2. Program API files match the verdicts built from data.json.
const files = programFiles(d);
const live = d.programs.filter((p) => ["active", "warning", "critical"].includes(p.status));
const off = d.programs.filter((p) => p.status === "needs upgrade");
const pick = (list, n) => [...list].sort((a, b) => (a.expiresAt || "").localeCompare(b.expiresAt || "")).slice(0, n);
const samples = [...pick(live, 3), ...live.slice(-2), ...off.slice(0, 2)];
for (const p of samples) {
  const r = await get(`public/api/v1/program/${p.program}.json`, { json: true });
  if (r.status !== 200) { fail(`api file for ${p.program}: HTTP ${r.status}`); continue; }
  if (JSON.stringify(r.body) !== JSON.stringify(files.get(p.program))) fail(`api file for ${p.program} differs from the verdict built from data.json`);
}
const missing = await get(`public/api/v1/program/0x${"0".repeat(39)}1.json`);
if (missing.status !== 404) fail(`api for a non program should be 404, got ${missing.status}`);
ok(`api files checked for ${samples.length} programs`);

// 3. Chain parameters.
const arbosVersion = async (chain) => Number(BigInt(await rpc(chain, "eth_call", [{ to: "0x0000000000000000000000000000000000000064", data: "0x051038f2" }, "latest"]))) - 55;
for (const chain of CHAINS) {
  const cd = (d.chains || []).find((c) => c.id === chain.id);
  const version = Number(BigInt(await rpc(chain, "eth_call", [{ to: ARBWASM, data: SELECTORS.stylusVersion }, "latest"])));
  if (cd && version !== cd.stylusVersion) warn(`${chain.name} now runs Stylus version ${version}, data says ${cd.stylusVersion}. Version risk: active programs on the old version stop. The next daily scan should show it.`);
  else ok(`${chain.name} Stylus version ${version}`);
  const arbos = await arbosVersion(chain);
  if (arbos >= 70) warn(`${chain.name} runs ArbOS ${arbos}: codehash deactivation is available; deactivated programs show as "deactivated".`);
  else ok(`${chain.name} ArbOS ${arbos}`);
}

// 4. Published state against the chain, for sampled programs.
const one = CHAINS.find((c) => c.id === "one");
const chainOf = (p) => CHAINS.find((c) => c.name === p.chain) || one;
const timeLeft = async (p) => {
  try {
    const out = await rpc(chainOf(p), "eth_call", [{ to: ARBWASM, data: SELECTORS.programTimeLeft + p.program.slice(2).padStart(64, "0") }, "latest"]);
    return { seconds: Number(BigInt(out)) };
  } catch (e) {
    const m = /error (Program\w+)/.exec(e.message || "");
    return { revert: m ? m[1] : e.message };
  }
};
for (const p of samples) {
  const t = await timeLeft(p);
  if (p.status === "needs upgrade") {
    if (t.revert === "ProgramNeedsUpgrade") ok(`${p.program} still needs upgrade`);
    else warn(`${p.program} is published as needs upgrade but the chain now says ${t.revert ?? `${t.seconds}s left`}; the next daily scan should update it`);
    continue;
  }
  if (t.seconds === undefined) { warn(`${p.program} is published live but the chain says ${t.revert}; the next daily scan should update it`); continue; }
  const chainExpiry = Date.now() + t.seconds * 1000;
  const published = Date.parse(p.expiresAt);
  // ArbWasm counts age in whole hours; allow two hours of rounding.
  if (chainExpiry < published - 2 * 3600000) fail(`${p.program}: chain expiry ${new Date(chainExpiry).toISOString()} is earlier than published ${p.expiresAt}`);
  else if (chainExpiry > published + 2 * 3600000) warn(`${p.program}: expiry moved later (a keepalive?), chain ${stableExpiry(new Date(chainExpiry).toISOString())}, published ${p.expiresAt}`);
  else ok(`${p.program} expiry matches the chain`);
}

// 5. The published keepalive value must cover the current fee. The
// call is simulated with a state override that funds the sender, so
// it proves the command would not revert without sending anything.
const SIM_FROM = "0x000000000000000000000000000000000000dEaD";
for (const p of pick(live, 3)) {
  const value = keepaliveValueWei(p.keepaliveFeeWei);
  if (!value) { warn(`${p.program} has no current keepalive fee in data.json yet`); continue; }
  const call = { from: SIM_FROM, to: ARBWASM, data: KEEPALIVE_SELECTOR + p.codeHash.slice(2), value: "0x" + BigInt(value).toString(16) };
  try {
    await rpc(chainOf(p), "eth_call", [call, "latest", { [SIM_FROM]: { balance: "0xde0b6b3a7640000" } }]);
    ok(`${p.program} published keepalive value ${value} wei would succeed`);
  } catch (e) {
    const name = revertName({ message: e.message });
    if (name === "ProgramInsufficientValue") fail(`${p.program}: published keepalive value ${value} is below the current fee ${insufficientValueWant({ message: e.message })}`);
    else if (name === "ProgramKeepaliveTooSoon") ok(`${p.program} was kept alive recently, keepalive too soon`);
    else warn(`${p.program}: keepalive simulation failed: ${e.message}`);
  }
}

// 6. The dashboard renders against the live data with no errors.
const pw = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const { chromium } = pw.default ?? pw;
const browser = await chromium.launch();
try {
  const tab = await browser.newPage();
  // Web fonts are cosmetic and a third party; a slow font host must
  // not fail the check.
  await tab.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: "text/css", body: "" }));
  const errors = [];
  tab.on("pageerror", (e) => errors.push(e.message));
  tab.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await tab.goto(SITE + "public/", { waitUntil: "domcontentloaded", timeout: 60000 });
  await tab.waitForFunction(() => document.querySelectorAll("#rows tr").length > 1, null, { timeout: 30000 });
  const rows = await tab.locator("#rows tr").count();
  if (rows !== d.programs.length) fail(`dashboard shows ${rows} rows, data has ${d.programs.length}`);
  const total = (await tab.locator(".stat.total b").textContent())?.trim();
  if (total !== String(d.programs.length)) fail(`dashboard total ${total}, data ${d.programs.length}`);
  if (await tab.locator("#stale-banner").isVisible()) fail("dashboard shows the stale data banner");
  const target = pick(live, 1)[0];
  if (target) {
    await tab.goto(SITE + "#" + target.program, { waitUntil: "domcontentloaded", timeout: 60000 });
    await tab.waitForFunction(() => document.querySelector("#check-result .verdict"), null, { timeout: 30000 });
    const verdict = await tab.locator("#check-result").textContent();
    if (!verdict.includes(target.program) || !/Not affected|Running/.test(verdict)) fail("checker permalink from the site root did not show the verdict");
  }
  const real = errors.filter((e) => !/fonts\.(googleapis|gstatic)\.com/.test(e));
  if (real.length) fail("console errors: " + real.join(" | "));
  else ok(`dashboard renders ${rows} rows and the checker permalink, no console errors`);
} finally {
  await browser.close();
}

finish();

function finish() {
  if (failures.length) {
    console.log(`\nlive check FAILED: ${failures.length} problem(s)`);
    process.exit(1);
  }
  console.log("\nlive check ok");
  process.exit(0);
}
