import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeActivatedLog, statusFor, summarize, keepaliveCost, rankPrograms, icsFor, rssFor, CHAINS } from "../src/scan.mjs";

const pad = (hex) => hex.replace("0x", "").padStart(64, "0");

test("decodeActivatedLog handles non-indexed layout", () => {
  const log = {
    topics: ["0xc0e812780707128d9a180db8ee4d1c1f1300b6dd0626d577b5d9ac759b76253c"],
    data: "0x" + pad("aa".repeat(32)) + pad("bb".repeat(32)) + pad("1111111111111111111111111111111111111111") + pad("1000") + pad("3"),
    blockNumber: "0x10",
    transactionHash: "0xabc",
  };
  const out = decodeActivatedLog(log);
  assert.equal(out.program, "0x1111111111111111111111111111111111111111");
  assert.equal(out.version, 3);
  assert.equal(out.dataFeeWei, "4096");
  assert.equal(out.blockNumber, 16);
});

test("decodeActivatedLog handles indexed layout", () => {
  const log = {
    topics: ["0xtopic", "0x" + "aa".repeat(32)],
    data: "0x" + pad("bb".repeat(32)) + pad("2222222222222222222222222222222222222222") + pad("2000") + pad("2"),
    blockNumber: "0x20",
    transactionHash: "0xdef",
  };
  const out = decodeActivatedLog(log);
  assert.equal(out.program, "0x2222222222222222222222222222222222222222");
  assert.equal(out.version, 2);
});

test("statusFor thresholds", () => {
  assert.equal(statusFor(null, 0), "unknown");
  assert.equal(statusFor(0, 0), "expired");
  assert.equal(statusFor(10 * 86400, 0), "critical");
  assert.equal(statusFor(60 * 86400, 0), "warning");
  assert.equal(statusFor(200 * 86400, 0), "active");
});

test("summarize counts codehash groups and earliest active expiry", () => {
  const programs = [
    { codeHash: "0xAA", version: 3, status: "active", expiresAt: "2027-08-20T18:59:55.000Z" },
    { codeHash: "0xaa", version: 3, status: "active", expiresAt: "2027-09-01T00:00:00.000Z" },
    { codeHash: "0xbb", version: 2, status: "needs upgrade", expiresAt: null },
  ];
  const s = summarize(programs, 1);
  assert.equal(s.programCount, 3);
  assert.equal(s.uniqueCodehashCount, 2);
  assert.equal(s.activeCount, 2);
  assert.equal(s.activeUniqueCodehashCount, 1);
  assert.equal(s.needsUpgradeCount, 1);
  assert.equal(s.needsUpgradeUniqueCodehashCount, 1);
  assert.equal(s.extensionCount, 1);
  assert.equal(s.earliestActiveExpiry, "2027-08-20T18:59:55.000Z");
});

test("dashboard explains needs upgrade, screening, extensions and UTC dates", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const phrase of [
    "Needs upgrade means off now",
    "not running now",
    "Keepalive cannot save them",
    "no path back until the Stylus Activation Contract AIP passes",
    "planned screening pack",
    "Lifetime extensions ever",
    "Almost nobody calls keepalive",
    "not urgent yet",
    "All dates are shown in UTC",
    "Codehash groups",
    "Biggest risk: the next Stylus version",
    "Most used",
    "Alerts without an account",
    "Events 30 days",
    "Last updated",
    "Census snapshot, 16 Dec 2026, 05:29 UTC, Arbitrum One block 533752056",
    "read from the ArbWasm precompile, snapshot below",
    "Median cost to keep a program alive: about $0.12",
    "timeZone:'UTC'",
  ]) assert.ok(html.includes(phrase), `missing dashboard phrase: ${phrase}`);
});

test("dashboard text has no underscore or em dash", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const visible = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "").replace(/<(meta|link)[^>]*>/g, "");
  assert.ok(!visible.includes("_"), "underscore in visible text");
  assert.ok(!visible.includes("—"), "em dash in visible text");
  const shareText = [...html.matchAll(/<meta (?:property="og:|name="twitter:)(?:title|description)" content="([^"]*)">/g)].map((m) => m[1]).join(" ");
  assert.ok(shareText.length > 0, "share title and description present");
  assert.ok(!shareText.includes("_") && !shareText.includes("—"), "underscore or em dash in share text");
  assert.ok(!html.includes("read live from"), "no live claim in share or intro text");
  assert.ok(!html.includes("Loading live data"), "no live loading text");
  assert.ok(html.includes('property="og:image" content="https://pedieth.github.io/stylus-guardian/public/og.png"'), "og image set");
});

test("keepaliveCost shows cents", () => {
  const programs = [{ dataFeeWei: "90000000000000" }, { dataFeeWei: "90000000000000" }];
  const cost = keepaliveCost(programs, 1400);
  assert.ok(Math.abs(cost.medianDataFeeEth - 0.00009) < 1e-12);
  assert.ok(Math.abs(cost.medianCostCents - 12.6) < 0.01);
});

test("rankPrograms puts busy programs first", () => {
  const ranked = rankPrograms([
    { program: "0xa", events30d: 0, balanceEth: 5 },
    { program: "0xb", events30d: 100, balanceEth: 0 },
    { program: "0xc", events30d: 0, balanceEth: 1 },
  ]);
  assert.deepEqual(ranked.map((p) => p.program), ["0xb", "0xa", "0xc"]);
});

test("ics and rss alerts are generated per address", () => {
  const p = { program: "0x1111111111111111111111111111111111111111", status: "active", version: 3, chain: "Arbitrum One", events30d: 7, expiresAt: "2027-08-20T18:59:55.000Z" };
  const ics = icsFor(p, "2026-12-16T00:00:00.000Z");
  assert.ok(ics.includes("BEGIN:VCALENDAR"));
  assert.ok(ics.includes("expires in 30 days"));
  assert.ok(ics.includes("20270820T185955Z"));
  const rss = rssFor(p, "2026-12-16T00:00:00.000Z");
  assert.ok(rss.includes("<rss"));
  assert.ok(rss.includes(p.program));
  assert.equal(icsFor({ ...p, expiresAt: null }, "2026-12-16T00:00:00.000Z"), null);
});

test("chains cover One and Nova", () => {
  assert.deepEqual(CHAINS.map((c) => c.id), ["one", "nova"]);
  assert.equal(CHAINS[1].chainId, 42170);
});

import { usage30d, nextExpiries, isStale } from "../src/scan.mjs";

test("usage30d splits range when RPC rejects wide query", async () => {
  const chain = { blocksPerDay: 100, usageChunk: 3000 };
  const programs = [{ program: "0xaaa", status: "active" }, { program: "0xbbb", status: "active" }];
  let calls = 0;
  const fakeRpc = async (method, params) => {
    calls++;
    const lo = Number(BigInt(params[0].fromBlock)), hi = Number(BigInt(params[0].toBlock));
    if (hi - lo + 1 > 1000) throw new Error("Too Many Requests");
    return lo === 0 ? [{ address: "0xaaa", transactionHash: "0x1" }, { address: "0xaaa", transactionHash: "0x1" }] : [];
  };
  await usage30d(chain, programs, 2999, fakeRpc);
  assert.ok(calls > 1, "range was split");
  assert.equal(programs[0].events30d, 2);
  assert.equal(programs[0].txs30d, 1);
  assert.equal(programs[1].events30d, 0);
});

test("usage30d fails loudly at minimum range", async () => {
  const chain = { blocksPerDay: 10, usageChunk: 300 };
  await assert.rejects(
    usage30d(chain, [{ program: "0xaaa", status: "active" }], 299, async () => { throw new Error("Too Many Requests"); }),
    /usage30d.*Too Many Requests/);
});

test("nextExpiries sorted with days left, active only", () => {
  const now = Date.parse("2026-12-21T00:00:00Z");
  const out = nextExpiries([
    { program: "0xb", status: "active", expiresAt: "2027-09-01T00:00:00Z" },
    { program: "0xa", status: "warning", expiresAt: "2027-08-20T00:00:00Z" },
    { program: "0xc", status: "needs upgrade", expiresAt: "2027-01-01T00:00:00Z" },
    { program: "0xd", status: "active", expiresAt: null },
  ], now, 10);
  assert.deepEqual(out.map((p) => p.program), ["0xa", "0xb"]);
  assert.equal(out[0].daysLeft, 242);
});

test("isStale flags data older than 48 hours", () => {
  const now = Date.parse("2026-12-21T00:00:00Z");
  assert.equal(isStale("2026-12-16T05:29:22Z", now), true);
  assert.equal(isStale("2026-12-20T12:00:00Z", now), false);
  assert.equal(isStale(null, now), true);
  assert.equal(isStale("not a date", now), true);
});

test("usage30d queries only live program addresses", async () => {
  const chain = { blocksPerDay: 10, usageChunk: 300 };
  let seen = null;
  await usage30d(chain, [
    { program: "0xaaa", status: "active" },
    { program: "0xbbb", status: "needs upgrade" },
  ], 299, async (method, params) => { seen = params[0].address; return []; });
  assert.deepEqual(seen, ["0xaaa"]);
});

import { senderSummary, activationSenders, validSender } from "../src/scan.mjs";

const addr = (n) => "0x" + n.toString(16).padStart(40, "0");

test("senderSummary counts unique senders per status, unknown stays unknown", () => {
  const out = senderSummary([
    { status: "active", activationSender: addr(1) },
    { status: "warning", activationSender: addr(1).toUpperCase().replace("0X", "0x") },
    { status: "active", activationSender: addr(2) },
    { status: "needs upgrade", activationSender: addr(1) },
    { status: "needs upgrade", activationSender: addr(3) },
    { status: "needs upgrade", activationSender: null },
    { status: "expired", activationSender: "not an address" },
    { status: "needs upgrade" },
  ]);
  assert.deepEqual(out, {
    senderCount: 3, activeSenderCount: 2, needsUpgradeSenderCount: 2,
    unknownSenderCount: 3, largestSenderPrograms: 3,
  });
  assert.deepEqual(senderSummary([]), {
    senderCount: 0, activeSenderCount: 0, needsUpgradeSenderCount: 0,
    unknownSenderCount: 0, largestSenderPrograms: 0,
  });
  assert.equal(validSender("0x123"), null);
  assert.equal(validSender(42), null);
  assert.equal(validSender(addr(9).toUpperCase().replace("0X", "0x")), addr(9));
});

test("activationSenders uses cache, fetches only missing in batches of five", async () => {
  const hashes = Array.from({ length: 12 }, (_, i) => "0xtx" + i);
  const cache = { "0xtx0": addr(1), "0xtx1": "garbage" };
  const batchSizes = [];
  const out = await activationSenders({ id: "one" }, [...hashes, "0xtx2", null, ""], cache, async (calls) => {
    batchSizes.push(calls.length);
    return calls.map((c, id) => ({ id, result: { from: addr(100 + id), hash: c[1][0] } }));
  });
  assert.deepEqual(batchSizes, [5, 5, 1]);
  assert.equal(out["0xtx0"], addr(1));
  assert.equal(validSender(out["0xtx11"]), out["0xtx11"]);
  assert.equal(cache["0xtx2"], undefined, "input cache not mutated");
});

test("activationSenders failure and malformed results stay unknown, never throw", async () => {
  const out = await activationSenders({ id: "one" }, ["0xa", "0xb", "0xc"], {}, async (calls) => {
    if (calls.length > 1) throw new Error("Too Many Requests");
    return [{ id: 0, result: { from: "0xzz", hash: calls[0][1][0] } }];
  });
  assert.deepEqual(out, {});
  const partial = await activationSenders({ id: "one" }, ["0xa", "0xb"], {}, async () => [
    { id: 0, result: { from: addr(7), hash: "0xa" } },
    { id: 1, result: null },
    { id: 99, result: { from: addr(8), hash: "0xb" } },
  ]);
  assert.deepEqual(partial, { "0xa": addr(7) });
});

test("dashboard labels senders honestly and search covers sender", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const phrase of [
    "Programs are not teams",
    "A sender is not proof of a team",
    "Search by program, codehash or activation sender",
    "activationSender",
    "Activation senders",
    "Codehash grouping shows shared code, not team count",
  ]) assert.ok(html.includes(phrase), `missing dashboard phrase: ${phrase}`);
  assert.ok(!html.includes("real team count better"), "old codehash team claim removed");
});

test("activationSenders circuit breaker stops after three failed batches", async () => {
  let calls = 0;
  const hashes = Array.from({ length: 50 }, (_, i) => "0xtx" + i);
  const out = await activationSenders({ id: "one" }, hashes, {}, async () => {
    calls++;
    throw new Error("rpc down");
  });
  assert.equal(calls, 3);
  assert.deepEqual(out, {});
});

test("activationSenders rejects a batch item whose hash does not match", async () => {
  const out = await activationSenders({ id: "one" }, ["0xa", "0xb"], {}, async () => [
    { id: 0, result: { from: addr(7), hash: "0xb" } },
    { id: 1, result: { from: addr(8), hash: "0xa" } },
  ]);
  assert.deepEqual(out, {}, "swapped ids stay unknown, never misassigned");
});
