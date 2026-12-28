// Data sanity gate for the daily scan. The scanner calls it before it
// writes public/data.json, and the workflow runs it again as a CLI
// against the last committed data before anything is committed. Any
// error means the run fails and nothing is published, so a flaky RPC
// can never replace good data with empty, partial or malformed data.
//
// CLI: node src/validate.mjs public/data.json [previous-data.json]
//      node src/validate.mjs --checkpoint data/checkpoint-one.json [previous]
import { readFileSync, existsSync } from "node:fs";
import { summarize } from "./scan.mjs";

export const STATUSES = ["active", "warning", "critical", "expired", "needs upgrade", "deactivated", "unknown"];
export const CHAIN_NAMES = ["Arbitrum One", "Arbitrum Nova"];
const ADDRESS = /^0x[0-9a-f]{40}$/;
const HASH = /^0x[0-9a-f]{64}$/;
// Activations have been paused since 2 Oct 2026 and the census found
// 485 programs, so a run that sees far fewer read the chain badly.
export const MIN_PROGRAMS = 400;
// Programs come from an append-only checkpoint of activation events,
// so the count can only grow, and never by more than this in one day.
export const MAX_DAILY_GROWTH = 500;

const isInt = (n) => Number.isInteger(n) && n >= 0;

export function validatePayload(d, previous = null, { nowMs = Date.now() } = {}) {
  const errors = [];
  const err = (m) => errors.push(m);
  if (!d || typeof d !== "object") return ["data is not an object"];

  const t = Date.parse(d.generatedAt || "");
  if (!Number.isFinite(t)) err("generatedAt is not a date");
  else if (Math.abs(nowMs - t) > 6 * 3600000) err("generatedAt is not from this run");

  for (const k of ["latestBlock", "stylusVersion", "expiryDays", "keepaliveDays", "activationCount", "extensionCount",
    "programCount", "uniqueCodehashCount", "activeCount", "needsUpgradeCount"]) {
    if (!isInt(d[k])) err(`${k} is not a non-negative integer`);
  }
  if (d.stylusVersion < 1) err("stylusVersion below 1");
  if (d.expiryDays < 1) err("expiryDays below 1");

  if (!Array.isArray(d.programs)) return [...errors, "programs is not a list"];
  const n = d.programs.length;
  if (n < MIN_PROGRAMS) err(`only ${n} programs, expected at least ${MIN_PROGRAMS}`);
  if (d.programCount !== n) err(`programCount ${d.programCount} does not match ${n} programs`);
  if (d.activationCount < n) err("fewer activations than programs");

  const seen = new Set();
  let bad = 0;
  for (const p of d.programs) {
    const problems = [];
    if (!ADDRESS.test(p.program || "")) problems.push("address");
    if (!HASH.test(p.codeHash || "")) problems.push("codeHash");
    if (!STATUSES.includes(p.status)) problems.push("status");
    if (!CHAIN_NAMES.includes(p.chain)) problems.push("chain");
    if (!isInt(p.version)) problems.push("version");
    if (p.timeLeftSeconds !== null && !isInt(p.timeLeftSeconds)) problems.push("timeLeftSeconds");
    if (p.expiresAt !== null && !Number.isFinite(Date.parse(p.expiresAt))) problems.push("expiresAt");
    if (["active", "warning", "critical"].includes(p.status) && !p.expiresAt) problems.push("live without expiry");
    if (p.keepaliveFeeWei !== undefined && p.keepaliveFeeWei !== null && !/^\d+$/.test(String(p.keepaliveFeeWei))) problems.push("keepaliveFeeWei");
    const key = `${p.chain}:${p.program}`;
    if (seen.has(key)) problems.push("duplicate");
    seen.add(key);
    if (problems.length && bad++ < 5) err(`program ${p.program}: bad ${problems.join(", ")}`);
  }
  if (bad > 5) err(`${bad} programs failed the schema check in total`);

  const unknown = d.programs.filter((p) => p.status === "unknown").length;
  if (unknown > n / 10) err(`${unknown} of ${n} programs unknown, RPC state unreadable`);

  // Headline counts must be exactly what the program list says.
  const s = summarize(d.programs, d.extensionCount);
  for (const k of ["programCount", "uniqueCodehashCount", "activeCount", "needsUpgradeCount"]) {
    if (s[k] !== d[k]) err(`${k} ${d[k]} does not match the program list (${s[k]})`);
  }

  if (!Array.isArray(d.chains) || d.chains.map((c) => c.id).join(",") !== "one,nova") err("chains must be one and nova");
  else {
    const sum = d.chains.reduce((a, c) => a + (c.programCount || 0), 0);
    if (sum !== n) err(`per chain programCount sums to ${sum}, not ${n}`);
  }

  if (previous && Array.isArray(previous.programs)) {
    const prevN = previous.programs.length;
    if (n < prevN) err(`program count fell from ${prevN} to ${n}; activations are append only`);
    if (n > prevN + MAX_DAILY_GROWTH) err(`program count jumped from ${prevN} to ${n}`);
    if (isInt(previous.latestBlock) && d.latestBlock < previous.latestBlock) err("latestBlock went backwards");
    if (isInt(previous.extensionCount) && d.extensionCount < previous.extensionCount) err("extensionCount went backwards");
  }
  return errors;
}

export function validateCheckpoint(cp, previous = null) {
  const errors = [];
  if (!cp || !Array.isArray(cp.activations) || !Array.isArray(cp.extensions) || !isInt(cp.nextBlock)) {
    return ["checkpoint schema invalid"];
  }
  if (previous && Array.isArray(previous.activations)) {
    if (cp.activations.length < previous.activations.length) errors.push("checkpoint lost activations");
    if (cp.nextBlock < previous.nextBlock) errors.push("checkpoint nextBlock went backwards");
  }
  return errors;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const checkpoint = args[0] === "--checkpoint";
  const [file, prevFile] = checkpoint ? args.slice(1) : args;
  const read = (f) => (f && existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null);
  const errors = checkpoint ? validateCheckpoint(read(file), read(prevFile)) : validatePayload(read(file), read(prevFile));
  if (errors.length) {
    console.error(`data check failed for ${file}:\n- ` + errors.join("\n- "));
    process.exit(1);
  }
  console.log(`data check ok: ${file}`);
}
