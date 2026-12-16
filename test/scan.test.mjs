import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeActivatedLog, statusFor, summarize } from "../src/scan.mjs";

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
    "no path back until permissioned activation reopens",
    "activation gate screening pack",
    "Lifetime extensions ever",
    "Almost nobody calls keepalive",
    "not urgent yet",
    "All dates are shown in UTC",
    "Codehash groups",
    "timeZone:'UTC'",
  ]) assert.ok(html.includes(phrase), `missing dashboard phrase: ${phrase}`);
});

test("dashboard text has no underscore or em dash", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const visible = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
  assert.ok(!visible.includes("_"), "underscore in visible text");
  assert.ok(!visible.includes("—"), "em dash in visible text");
});
