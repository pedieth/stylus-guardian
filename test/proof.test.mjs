import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeRevert, classifyExpiry, UPGRADE_BLOCK } from "../src/proof.mjs";

test("decodeRevert reads ProgramNeedsUpgrade with versions", () => {
  const data =
    "0x637d968f" +
    "0".repeat(63) + "2" +
    "0".repeat(63) + "3";
  assert.deepEqual(decodeRevert({ data, message: "execution reverted" }), {
    name: "ProgramNeedsUpgrade",
    version: 2,
    stylusVersion: 3,
    selector: "0x637d968f",
  });
});

test("decodeRevert reads direct call message form", () => {
  assert.deepEqual(
    decodeRevert({ message: "error ProgramNeedsUpgrade(2, 3)" }),
    { name: "ProgramNeedsUpgrade", version: 2, stylusVersion: 3, selector: null },
  );
  assert.equal(
    decodeRevert({ data: "0xc9b12e52" + "0".repeat(64), message: "reverted" }).name,
    "ProgramExpired",
  );
  assert.equal(decodeRevert(null), null);
});

test("classifyExpiry splits the 416 honestly", () => {
  const upgrade = Date.UTC(2026, 7, 20, 17) / 1000;
  const now = Date.UTC(2026, 11, 16) / 1000;
  const day = 86400;
  assert.equal(
    classifyExpiry(upgrade - 400 * day, upgrade, now),
    "expired before upgrade",
  );
  assert.equal(
    classifyExpiry(upgrade - 300 * day, upgrade, now),
    "alive at upgrade, expired since",
  );
  assert.equal(
    classifyExpiry(upgrade - 10 * day, upgrade, now),
    "alive at upgrade, would still be unexpired today",
  );
});

test("upgrade block is the verified boundary", () => {
  assert.equal(UPGRADE_BLOCK, 496578581);
});

test("dashboard has keepalive button and cast verification", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const phrase of [
    "Keepalive button",
    "Verify with cast",
    "cast call",
    "programTimeLeft(address)(uint64)",
    "codehashKeepalive(bytes32)",
    "off, keepalive cannot help",
    "Do not trust this dashboard blindly",
    "eth_requestAccounts",
    "wallet_switchEthereumChain",
    "eth_sendTransaction",
    "0xc689bad5",
    "Any excess is refunded",
  ]) assert.ok(html.includes(phrase), `missing dashboard phrase: ${phrase}`);
});

test("proof report states the correction", () => {
  const proof = readFileSync(new URL("../PROOF.md", import.meta.url), "utf8");
  for (const phrase of [
    "Verdict: proven, with a headline correction",
    "120 had already expired",
    "211",
    "496578581",
    "0 logs",
    "ProgramNeedsUpgrade(2, 3)",
  ]) assert.ok(proof.includes(phrase), `missing proof phrase: ${phrase}`);
});
