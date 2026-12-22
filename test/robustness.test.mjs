// Daily scan robustness: RPC retries and fallback, log range splitting,
// and the data sanity gate that stops bad data from being committed.
process.env.SG_RPC_BACKOFF_MS = "1";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { rpc, rpcBatch, rpcUrls, getLogsSplit } = await import("../src/scan.mjs");
const { validatePayload, validateCheckpoint, MIN_PROGRAMS } = await import("../src/validate.mjs");

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function withFetch(handler, fn) {
  const real = globalThis.fetch;
  const hits = [];
  globalThis.fetch = async (url, init) => { hits.push(url); return handler(url, JSON.parse(init.body), hits.length); };
  return fn(hits).finally(() => { globalThis.fetch = real; });
}
const chain = () => ({ id: "one", rpc: "https://a.example", fallbackRpcs: ["https://b.example", "https://c.example"] });

test("rpc falls back to the next endpoint and stays on the one that worked", () =>
  withFetch((url) => (url === "https://a.example" ? json({ error: "rate" }, 429) : json({ jsonrpc: "2.0", id: 1, result: "0x10" })), async (hits) => {
    const c = chain();
    assert.equal(await rpc(c, "eth_blockNumber", []), "0x10");
    assert.deepEqual(hits, ["https://a.example", "https://b.example"]);
    await rpc(c, "eth_blockNumber", []);
    assert.equal(hits.at(-1), "https://b.example", "preferred endpoint kept");
  }));

test("rpc does not retry a revert, it is an answer", () =>
  withFetch(() => json({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted: error ProgramNeedsUpgrade(2, 3)" } }), async (hits) => {
    await assert.rejects(rpc(chain(), "eth_call", []), /ProgramNeedsUpgrade/);
    assert.equal(hits.length, 1);
  }));

test("rpc fails loudly when every endpoint is down", () =>
  withFetch(() => json({}, 503), async (hits) => {
    await assert.rejects(rpc(chain(), "eth_blockNumber", [], 4), /failed after 4 tries over 3 endpoints/);
    assert.equal(hits.length, 4);
  }));

test("rpc treats a non JSON body (HTML error page) as a failure", () =>
  withFetch((url, body, n) => (n === 1 ? new Response("<html>busy</html>", { status: 200 }) : json({ jsonrpc: "2.0", id: 1, result: "0x1" })), async () => {
    assert.equal(await rpc(chain(), "eth_blockNumber", []), "0x1");
  }));

test("log queries keep going back to the primary between fallbacks", () =>
  withFetch((url, body, n) => (n < 3 ? json({}, 429) : json({ jsonrpc: "2.0", id: 1, result: [] })), async (hits) => {
    const c = chain();
    await rpc(c, "eth_getLogs", [{}]);
    assert.deepEqual(hits, ["https://a.example", "https://b.example", "https://a.example"]);
    await rpc(c, "eth_getLogs", [{}]);
    assert.equal(hits.at(-1), "https://a.example", "primary stays first for log queries");
    assert.equal(c._rpcIndex, undefined);
  }));

test("rpcUrls dedupes the primary and fallbacks", () => {
  assert.deepEqual(rpcUrls({ rpc: "https://a", fallbackRpcs: ["https://a", "https://b"] }), ["https://a", "https://b"]);
});

test("rpcBatch rejects incomplete or rate limited batches and retries elsewhere", () =>
  withFetch((url, body) => {
    if (url === "https://a.example") return json([{ jsonrpc: "2.0", id: 0, result: "0x1" }]); // truncated
    if (url === "https://b.example") return json(body.map((c) => ({ jsonrpc: "2.0", id: c.id, error: { code: -32005, message: "Too Many Requests" } })));
    return json(body.map((c) => (c.id === 1
      ? { jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted" } }
      : { jsonrpc: "2.0", id: c.id, result: "0x" + (c.id + 1) })));
  }, async (hits) => {
    const out = await rpcBatch(chain(), [["eth_call", []], ["eth_call", []], ["eth_getBalance", []]]);
    assert.deepEqual(hits, ["https://a.example", "https://b.example", "https://c.example"]);
    assert.equal(out.length, 3);
    assert.equal(out[0].result, "0x1");
    assert.match(out[1].error.message, /reverted/, "revert kept as a real answer");
  }));

test("rpcBatch throws after all tries, never returns partial data", () =>
  withFetch(() => json([]), async () => {
    await assert.rejects(rpcBatch(chain(), [["eth_call", []]], 3), /refusing to publish/);
  }));

test("getLogsSplit halves refused ranges and keeps every log", async () => {
  const calls = [];
  const logs = await getLogsSplit(async (lo, hi) => {
    calls.push([lo, hi]);
    if (hi - lo + 1 > 2000) throw new Error("block range too large");
    return [{ lo }];
  }, 0, 7999);
  assert.equal(logs.length, 4);
  assert.deepEqual(logs.map((l) => l.lo), [0, 2000, 4000, 6000]);
  assert.ok(calls.length > 4);
});

test("getLogsSplit fails loudly at the floor and on a non list answer", async () => {
  await assert.rejects(getLogsSplit(async () => { throw new Error("down"); }, 0, 4000), /getLogs failed for blocks .*: down/);
  await assert.rejects(getLogsSplit(async () => null, 0, 500), /no list/);
});

// Sanity gate, using the committed snapshot as a real world fixture.
const real = JSON.parse(readFileSync(new URL("../public/data.json", import.meta.url), "utf8"));
const now = Date.parse(real.generatedAt);
const clone = () => structuredClone(real);

test("committed data passes the sanity gate", () => {
  assert.deepEqual(validatePayload(real, real, { nowMs: now }), []);
});

test("sanity gate rejects empty and partial data", () => {
  const empty = { ...clone(), programs: [], programCount: 0 };
  assert.ok(validatePayload(empty, real, { nowMs: now }).some((e) => e.includes(`at least ${MIN_PROGRAMS}`)));
  const partial = clone();
  partial.programs = partial.programs.slice(0, partial.programs.length - 10);
  const errors = validatePayload(partial, real, { nowMs: now });
  assert.ok(errors.some((e) => e.includes("does not match")), errors.join("; "));
  assert.ok(errors.some((e) => e.includes("fell from")), errors.join("; "));
});

test("sanity gate rejects counts that disagree with the list", () => {
  const d = clone();
  d.activeCount += 1;
  assert.ok(validatePayload(d, real, { nowMs: now }).some((e) => e.startsWith("activeCount")));
});

test("sanity gate rejects bad schema, unknown flood, old timestamps and going backwards", () => {
  const d = clone();
  d.programs[0].program = "not an address";
  d.programs[1].status = "fine";
  assert.ok(validatePayload(d, real, { nowMs: now }).some((e) => e.includes("bad address")));
  const u = clone();
  u.programs.forEach((p, i) => { if (i < u.programs.length / 5) { p.status = "unknown"; } });
  assert.ok(validatePayload(u, real, { nowMs: now }).some((e) => e.includes("unknown")));
  assert.ok(validatePayload(clone(), real, { nowMs: now + 7 * 86400000 }).some((e) => e.includes("generatedAt")));
  const back = clone();
  back.latestBlock = real.latestBlock - 1;
  assert.ok(validatePayload(back, real, { nowMs: now }).some((e) => e.includes("latestBlock")));
  assert.deepEqual(validatePayload(null), ["data is not an object"]);
});

test("checkpoint gate rejects lost activations and broken schema", () => {
  const prev = { nextBlock: 100, activations: [1, 2], extensions: [] };
  assert.deepEqual(validateCheckpoint({ nextBlock: 120, activations: [1, 2, 3], extensions: [] }, prev), []);
  assert.ok(validateCheckpoint({ nextBlock: 120, activations: [1], extensions: [] }, prev).length);
  assert.ok(validateCheckpoint({ nextBlock: 90, activations: [1, 2], extensions: [] }, prev).length);
  assert.deepEqual(validateCheckpoint({}), ["checkpoint schema invalid"]);
});

test("daily workflow validates before commit and never commits on failure", () => {
  const wf = readFileSync(new URL("../.github/workflows/daily-scan.yml", import.meta.url), "utf8");
  assert.ok(wf.includes("node src/validate.mjs public/data.json"), "data gate missing");
  assert.ok(wf.includes("--checkpoint"), "checkpoint gate missing");
  assert.ok(wf.indexOf("validate.mjs") < wf.indexOf("git commit"), "gate must run before commit");
  assert.ok(wf.includes("concurrency:"), "overlapping runs must not race");
  assert.ok(!/continue-on-error:\s*true/.test(wf), "failures must not be swallowed");
});

test("scanner entry point loads its gate without an import deadlock", async () => {
  const { spawnSync } = await import("node:child_process");
  const src = readFileSync(new URL("../src/scan.mjs", import.meta.url), "utf8");
  assert.ok(!/await import\(["']\.\/validate\.mjs/.test(src), "validate.mjs must be imported statically");
  // Simulate the entry: top level await in a module that imports the
  // scanner and the gate the same way the scanner does.
  const code = 'import { validatePayload } from "./src/validate.mjs"; import "./src/scan.mjs"; await new Promise(r => setTimeout(r, 10)); console.log(typeof validatePayload);';
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "function");
});
