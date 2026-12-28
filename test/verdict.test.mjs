// "Is my program affected?" verdicts and the static per-program API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { programVerdict, lookup, normalizeAddress, stableExpiry, daysLeft, programFiles, SCHEMA } from "../public/verdict.mjs";
import { writeProgramApi } from "../src/api.mjs";

const A = "0x" + "1".repeat(40), B = "0x" + "2".repeat(40), N = "0x" + "3".repeat(40), S = "0x" + "4".repeat(40);
const H = "0x" + "a".repeat(64);
const data = {
  generatedAt: "2026-12-22T05:17:00.000Z", stylusVersion: 3, keepaliveDays: 31, ethPriceUsd: 1400,
  chains: [{ id: "one", name: "Arbitrum One", stylusVersion: 3, keepaliveDays: 31 }, { id: "nova", name: "Arbitrum Nova", stylusVersion: 3, keepaliveDays: 31 }],
  programs: [
    { program: A, chain: "Arbitrum One", chainId: 42161, codeHash: H, version: 3, status: "active", expiresAt: "2027-08-20T18:59:55.400Z", dataFeeWei: "90000000000000", activationSender: S },
    { program: B, chain: "Arbitrum One", chainId: 42161, codeHash: H, version: 2, status: "needs upgrade", expiresAt: null, dataFeeWei: "70000000000000", activationSender: S },
    { program: N, chain: "Arbitrum Nova", chainId: 42170, codeHash: H, version: 2, status: "needs upgrade", expiresAt: null, dataFeeWei: "0", activationSender: null },
  ],
};

test("normalizeAddress accepts hash, case and spaces, rejects junk", () => {
  assert.equal(normalizeAddress("  #0x" + "AB".repeat(20) + " "), "0x" + "ab".repeat(20));
  assert.equal(normalizeAddress("0x123"), null);
  assert.equal(normalizeAddress("<script>"), null);
  assert.equal(normalizeAddress(null), null);
});

test("needs upgrade on One: affected, off, no keepalive, AIP steps with its codehash", () => {
  const v = lookup(data, B).results[0];
  assert.equal(v.affected, true);
  assert.equal(v.running, false);
  assert.equal(v.keepaliveHelps, false);
  assert.equal(v.headline, "Affected: off now");
  assert.match(v.reason, /ProgramNeedsUpgrade\(2, 3\)/);
  assert.equal(v.reactivation.steps.length, 4);
  assert.ok(v.reactivation.steps[1].includes(H));
  assert.ok(v.reactivation.steps[0].includes("activations@arbitrum.foundation"));
  assert.equal(v.expiresAt, null);
  assert.equal(v.lastActivationDataFeeEth, 0.00007);
});

test("needs upgrade on Nova says there is no announced path", () => {
  const v = lookup(data, N).results[0];
  assert.equal(v.affected, true);
  assert.equal(v.reactivation.steps.length, 0);
  assert.match(v.reactivation.summary, /Nova/);
  assert.ok(v.explorer.startsWith("https://nova.arbiscan.io/address/"));
  assert.ok(v.verify.includes("nova.arbitrum.io"));
  assert.equal(v.lastActivationDataFeeEth, null);
});

test("active program: not affected, keepalive command, expiry rounded to the hour", () => {
  const v = lookup(data, A).results[0];
  assert.equal(v.affected, false);
  assert.equal(v.running, true);
  assert.equal(v.expiresAt, "2027-08-20T19:00:00.000Z");
  assert.ok(v.keepalive.call.includes(`codehashKeepalive(bytes32)" ${H}`));
  assert.match(v.reason, /version 4/);
});

test("critical and expired programs get the right urgency", () => {
  const crit = programVerdict({ ...data.programs[0], status: "critical" }, { chainVersion: 3 });
  assert.match(crit.reason, /within 30 days/);
  const exp = programVerdict({ ...data.programs[0], status: "expired" }, { chainVersion: 3 });
  assert.equal(exp.affected, true);
  assert.equal(exp.headline, "Affected: expired");
  assert.equal(exp.expiresAt, null);
  const unk = programVerdict({ ...data.programs[0], status: "unknown" }, { chainVersion: 3 });
  assert.equal(unk.affected, null);
});

test("lookup by activation sender lists every program it activated", () => {
  const r = lookup(data, S);
  assert.equal(r.kind, "sender");
  assert.deepEqual(r.results.map((v) => v.program), [A, B]);
  assert.equal(lookup(data, "0x" + "9".repeat(40)).kind, "none");
  assert.equal(lookup(data, "nope").kind, "invalid");
});

test("daysLeft counts live and never goes negative", () => {
  const now = Date.parse("2026-12-22T00:00:00Z");
  assert.equal(daysLeft("2027-01-01T00:00:00Z", now), 10);
  assert.equal(daysLeft("2026-01-01T00:00:00Z", now), 0);
  assert.equal(daysLeft(null, now), null);
  assert.equal(stableExpiry("bad"), null);
});

test("program files: one per address, stable across a rescan with clock jitter", () => {
  const dir = mkdtempSync(join(tmpdir(), "sg-api-"));
  writeFileSync(join(dir, "0x" + "f".repeat(40) + ".json"), "{}");
  writeFileSync(join(dir, "keep.txt"), "not ours");
  const first = writeProgramApi(data, dir + "/");
  assert.deepEqual(first, { total: 3, written: 3, removed: 1 });
  assert.deepEqual(readdirSync(dir).sort(), [A + ".json", B + ".json", N + ".json", "keep.txt"].sort());
  const body = JSON.parse(readFileSync(join(dir, B + ".json"), "utf8"));
  assert.equal(body.schema, SCHEMA);
  assert.equal(body.address, B);
  assert.equal(body.affected, true);
  assert.equal(body.results[0].status, "needs upgrade");
  const jitter = structuredClone(data);
  jitter.generatedAt = "2026-12-23T05:17:00.000Z";
  jitter.programs[0].expiresAt = "2027-08-20T19:00:41.900Z";
  assert.equal(writeProgramApi(jitter, dir + "/").written, 0, "no rewrite for seconds of jitter");
});

test("committed data: every program has a verdict and an API file", () => {
  const real = JSON.parse(readFileSync(new URL("../public/data.json", import.meta.url), "utf8"));
  const files = programFiles(real);
  const dir = new URL("../public/api/v1/program/", import.meta.url).pathname;
  const onDisk = new Set(readdirSync(dir));
  for (const address of files.keys()) assert.ok(onDisk.has(address + ".json"), `missing api file for ${address}`);
  assert.equal(onDisk.size, files.size, "stale api files on disk");
  for (const f of files.values()) for (const v of f.results) {
    assert.ok(["Affected: off now", "Affected: expired", "Affected: deactivated", "Not affected: running", "Running, expiring soon", "Unknown in the last scan"].includes(v.headline));
  }
});
