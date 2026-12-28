// Keepalive fee, revert decoding and batch size limits.
process.env.SG_RPC_BACKOFF_MS = "1";
import { test } from "node:test";
import assert from "node:assert/strict";
const {
  revertName, insufficientValueWant, keepaliveFees, keepaliveCost, rpcBatch, batchLimitFrom, enrich, KEEPALIVE_SELECTOR,
} = await import("../src/scan.mjs");
const { programVerdict, keepaliveValueWei } = await import("../public/verdict.mjs");
const { validatePayload } = await import("../src/validate.mjs");

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function withFetch(handler, fn) {
  const real = globalThis.fetch;
  const hits = [];
  globalThis.fetch = async (url, init) => { const body = JSON.parse(init.body); hits.push({ url, body }); return handler(url, body, hits.length); };
  return fn(hits).finally(() => { globalThis.fetch = real; });
}

const H1 = "0x" + "a".repeat(64), H2 = "0x" + "b".repeat(64);
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const insufficient = (want) => ({ code: 3, message: "execution reverted", data: "0x09781ab7" + word(0) + word(want) });

test("revertName reads the ABI selector first, then the decoded message", () => {
  assert.equal(revertName({ code: 3, message: "execution reverted", data: "0x637d968f" + word(2) + word(3) }), "ProgramNeedsUpgrade");
  assert.equal(revertName({ code: 3, message: "execution reverted", data: "0xc9b12e52" + word(99) }), "ProgramExpired");
  assert.equal(revertName({ code: 3, message: "execution reverted", data: { data: "0x6f809c4e" } }), "ProgramNotActivated");
  assert.equal(revertName({ code: 3, message: "execution reverted: error ProgramNeedsUpgrade(2, 3)" }), "ProgramNeedsUpgrade");
  assert.equal(revertName({ code: 3, message: "execution reverted" }), null);
  assert.equal(revertName(null), null);
});

test("insufficientValueWant decodes the exact fee from data or message", () => {
  assert.equal(insufficientValueWant(insufficient(86372493916160n)), "86372493916160");
  assert.equal(insufficientValueWant({ message: "execution reverted: error ProgramInsufficientValue(0, 69485324988416)" }), "69485324988416");
  assert.equal(insufficientValueWant({ message: "execution reverted: error ProgramNeedsUpgrade(2, 3)" }), null);
});

test("keepaliveFees simulates once per live codehash and never touches off programs", async () => {
  const programs = [
    { program: "0x1", codeHash: H1, status: "active" },
    { program: "0x2", codeHash: H1, status: "warning" },
    { program: "0x3", codeHash: H2, status: "needs upgrade" },
  ];
  const seen = [];
  await keepaliveFees({ id: "one" }, programs, async (calls) => {
    seen.push(...calls);
    return calls.map((c, id) => ({ id, error: insufficient(123456789n) }));
  });
  assert.equal(seen.length, 1, "one call per unique live codehash");
  assert.equal(seen[0][1][0].data, KEEPALIVE_SELECTOR + H1.slice(2));
  assert.equal(seen[0][1][0].value, "0x0", "simulation sends no value");
  assert.deepEqual(programs.map((p) => p.keepaliveFeeWei), ["123456789", "123456789", null]);
});

test("keepaliveFees leaves fees unknown when the RPC fails, without throwing", async () => {
  const programs = [{ program: "0x1", codeHash: H1, status: "active" }];
  await keepaliveFees({ id: "one" }, programs, async () => { throw new Error("down"); });
  assert.equal(programs[0].keepaliveFeeWei, null);
});

test("keepaliveCost prefers current live keepalive fees over old activation fees", () => {
  const live = keepaliveCost([
    { status: "active", keepaliveFeeWei: "100000000000000", dataFeeWei: "1" },
    { status: "needs upgrade", keepaliveFeeWei: null, dataFeeWei: "900000000000000" },
  ], 1000);
  assert.equal(live.basis, "current keepalive fee of live programs");
  assert.equal(live.medianDataFeeEth, 0.0001);
  const old = keepaliveCost([{ status: "active", dataFeeWei: "90000000000000" }], 1000);
  assert.equal(old.basis, "last activation data fee");
});

test("batch limit is learned from a refusal and the batch resent in slices", () =>
  withFetch((url, body) => {
    if (url === "https://a.example") return json({ error: "rate" }, 429);
    if (body.length > 3) return json({ id: 0, jsonrpc: "2.0", error: { message: "Batch of more than 3 requests are not allowed on free plan", code: 31 } }, 400);
    return json(body.map((c) => ({ jsonrpc: "2.0", id: c.id, result: "0x" + (c.id + 1).toString(16) })));
  }, async (hits) => {
    const chain = { id: "one", rpc: "https://a.example", fallbackRpcs: ["https://drpc.example"] };
    const out = await rpcBatch(chain, Array.from({ length: 7 }, () => ["eth_call", []]));
    assert.deepEqual(out.map((o) => o.result), ["0x1", "0x2", "0x3", "0x4", "0x5", "0x6", "0x7"]);
    assert.deepEqual(out.map((o) => o.id), [0, 1, 2, 3, 4, 5, 6], "original ids kept");
    assert.ok(hits.filter((h) => h.url === "https://drpc.example").every((h, i) => i === 0 || h.body.length <= 3));
  }));

test("batchLimitFrom only accepts a real cap", () => {
  assert.equal(batchLimitFrom("Batch of more than 3 requests are not allowed"), 3);
  assert.equal(batchLimitFrom("Too Many Requests"), null);
});

test("enrich classifies needs upgrade from revert data even without a decoded message", () =>
  withFetch((url, body) => json(body.map((c) => {
    if (c.id % 3 === 0) return { jsonrpc: "2.0", id: c.id, error: { code: 3, message: "execution reverted", data: "0x637d968f" + word(2) + word(3) } };
    if (c.id % 3 === 1) return { jsonrpc: "2.0", id: c.id, result: "0x" + word(2) };
    return { jsonrpc: "2.0", id: c.id, result: "0x0" };
  })), async () => {
    const chain = { id: "one", name: "Arbitrum One", chainId: 42161, rpc: "https://a.example" };
    const [p] = await enrich(chain, [{ program: "0x" + "1".repeat(40), codeHash: H1, version: 2, dataFeeWei: "1" }]);
    assert.equal(p.status, "needs upgrade");
  }));

test("keepalive value adds a 20 percent buffer, rounded up to two digits", () => {
  assert.equal(keepaliveValueWei("86372493916160"), "110000000000000");
  assert.ok(BigInt(keepaliveValueWei("86372493916160")) >= 86372493916160n * 6n / 5n);
  assert.equal(keepaliveValueWei("0"), null);
  assert.equal(keepaliveValueWei("junk"), null);
});

test("verdict keepalive command carries a value that covers the current fee", () => {
  const base = { program: "0x" + "1".repeat(40), chain: "Arbitrum One", codeHash: H1, version: 3, status: "active", expiresAt: "2027-08-20T18:59:12.000Z", dataFeeWei: "86339050009510" };
  const withFee = programVerdict({ ...base, keepaliveFeeWei: "86372493916160" }, { chainVersion: 3 });
  assert.match(withFee.keepalive.call, /--value 110000000000000 /);
  assert.equal(withFee.keepalive.approxFeeEth, 0.000086);
  const drift = programVerdict({ ...base, keepaliveFeeWei: "86372493900000" }, { chainVersion: 3 });
  assert.deepEqual(drift.keepalive, withFee.keepalive, "small fee drift does not change the published command");
  const noFee = programVerdict(base, { chainVersion: 3 });
  assert.match(noFee.keepalive.call, /--value <data fee>/, "old shape kept until the scan reads a fee");
});

test("sanity gate rejects a malformed keepalive fee", () => {
  const d = { generatedAt: new Date().toISOString(), programs: [{ program: "0x" + "1".repeat(40), codeHash: H1, status: "active", chain: "Arbitrum One", version: 3, timeLeftSeconds: 10, expiresAt: "2027-08-20T18:59:12.000Z", keepaliveFeeWei: "1e5" }] };
  assert.ok(validatePayload(d).some((e) => e.includes("keepaliveFeeWei")));
});

// Regression: ArbOS 70 lets an authorized deactivator remove a
// codehash; ArbWasm then reverts ProgramNotActivated. Before, such
// programs became "unknown", and a large deactivation would have
// tripped the 10 percent unknown gate and stopped every daily publish.
const { statusFromRevert } = await import("../src/scan.mjs");
const { STATUSES } = await import("../src/validate.mjs");

test("deactivated codehash maps to its own status, not unknown", () => {
  assert.equal(statusFromRevert("ProgramNotActivated"), "deactivated");
  assert.equal(statusFromRevert("ProgramNeedsUpgrade"), "needs upgrade");
  assert.equal(statusFromRevert("ProgramExpired"), "expired");
  assert.equal(statusFromRevert(null), null);
  assert.ok(STATUSES.includes("deactivated"));
});

test("enrich reads ProgramNotActivated from revert data as deactivated", () =>
  withFetch((url, body) => json(body.map((c) => (c.id % 3 === 2
    ? { jsonrpc: "2.0", id: c.id, result: "0x0" }
    : { jsonrpc: "2.0", id: c.id, error: { code: 3, message: "execution reverted", data: "0x6f809c4e" } }))), async () => {
    const chain = { id: "one", name: "Arbitrum One", chainId: 42161, rpc: "https://a.example" };
    const [p] = await enrich(chain, [{ program: "0x" + "1".repeat(40), codeHash: H1, version: 3, dataFeeWei: "1" }]);
    assert.equal(p.status, "deactivated");
  }));

test("deactivated verdict: affected, off, keepalive cannot help", () => {
  const v = programVerdict({ program: "0x" + "1".repeat(40), chain: "Arbitrum One", codeHash: H1, version: 3, status: "deactivated", expiresAt: null, dataFeeWei: "1" }, { chainVersion: 3 });
  assert.equal(v.affected, true);
  assert.equal(v.running, false);
  assert.equal(v.keepaliveHelps, false);
  assert.equal(v.headline, "Affected: deactivated");
  assert.equal(v.expiresAt, null);
});

// Regression: Nitro's ProgramKeepalive sets activatedAt to now, so a
// keepalive resets the expiry to a full window from the call. It does
// not add a window on top of the time left.
test("verdict says keepalive resets expiry, it does not stack time", () => {
  const v = programVerdict({ program: "0x" + "1".repeat(40), chain: "Arbitrum One", codeHash: H1, version: 3, status: "active", expiresAt: "2027-08-20T18:59:12.000Z", dataFeeWei: "1" }, { chainVersion: 3, expiryDays: 365, keepaliveDays: 31 });
  assert.match(v.reason, /resets its expiry to a full 365 days/);
  assert.doesNotMatch(v.reason, /another full expiry window/);
});
