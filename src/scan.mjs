// Stylus Guardian scanner: enumerates Arbitrum Stylus program activations
// on Arbitrum One and Nova from ArbWasm precompile events, reads live expiry
// state, usage signals and keepalive cost, and writes data.json plus a
// static verdict file per program (see src/api.mjs).
// ArbWasm: 0x0000000000000000000000000000000000000071
// Events (OffchainLabs/nitro precompiles/ArbWasm.go):
//   ProgramActivated(bytes32 codeHash, bytes32 moduleHash, address program, uint256 dataFee, uint16 version)
//   ProgramLifetimeExtended(bytes32 codeHash, uint256 dataFee)
// Views: programTimeLeft(address) uint64, programVersion(address) uint16,
//        stylusVersion() uint16, expiryDays() uint16, keepaliveDays() uint16
import { readFileSync, writeFileSync, existsSync } from "node:fs";
// Static import on purpose: validate.mjs imports this module back, and a
// dynamic import during the scan's top level await deadlocks the cycle.
import { validatePayload } from "./validate.mjs";
import { writeProgramApi } from "./api.mjs";

export const ARBWASM = "0x0000000000000000000000000000000000000071";
export const TOPIC_ACTIVATED = "0xc0e812780707128d9a180db8ee4d1c1f1300b6dd0626d577b5d9ac759b76253c";
export const TOPIC_EXTENDED = "0x03802ba32e3bd489d2ab04abb93d10687e0b6883bcb091206ca75172d248f2ec";
export const SELECTORS = {
  programTimeLeft: "0xc775a62a",
  programVersion: "0xcc8f4e88",
  stylusVersion: "0xa996e0c2",
  expiryDays: "0x309f6555",
  keepaliveDays: "0x0a936455",
};

export const KEEPALIVE_SELECTOR = "0xc689bad5"; // codehashKeepalive(bytes32)
// ArbWasm custom errors (keccak of the signature, first 4 bytes).
export const REVERT_SELECTORS = {
  "0x637d968f": "ProgramNeedsUpgrade",      // (uint16 version, uint16 stylusVersion)
  "0xc9b12e52": "ProgramExpired",           // (uint64 ageInSeconds)
  "0x6f809c4e": "ProgramNotActivated",      // ()
  "0x09781ab7": "ProgramInsufficientValue", // (uint256 have, uint256 want)
  "0x16bd0cf8": "ProgramKeepaliveTooSoon",  // (uint64 ageInSeconds)
};

// Revert data as RPCs return it: error.data as hex, sometimes nested.
const revertData = (error) => {
  for (const d of [error?.data, error?.data?.data]) if (typeof d === "string" && d.startsWith("0x")) return d.toLowerCase();
  return "";
};

// Name of an ArbWasm revert. The ABI selector in the revert data is
// authoritative; the decoded name in the message is a fallback, since
// not every RPC decodes Nitro's precompile errors into the message.
export function revertName(error) {
  if (!error) return null;
  const sel = revertData(error).slice(0, 10);
  if (REVERT_SELECTORS[sel]) return REVERT_SELECTORS[sel];
  const m = /\b(Program[A-Za-z]+)\(/.exec(error.message || "");
  return m ? m[1] : null;
}

// Status for a program whose programTimeLeft reverted. Nitro checks
// the version before expiry (getActiveProgram), so an expired old
// version program reports ProgramNeedsUpgrade. ProgramNotActivated for
// an address we saw activated means its codehash was deactivated
// (DeactivateCodehash, ArbOS 70 and later). Anything else is unknown.
export function statusFromRevert(name) {
  if (name === "ProgramNeedsUpgrade") return "needs upgrade";
  if (name === "ProgramExpired") return "expired";
  if (name === "ProgramNotActivated") return "deactivated";
  return null;
}

// Exact keepalive fee from a zero value codehashKeepalive simulation,
// which reverts with ProgramInsufficientValue(have, want).
export function insufficientValueWant(error) {
  const d = revertData(error);
  if (d.startsWith("0x09781ab7") && d.length >= 138) return BigInt("0x" + d.slice(74, 138)).toString();
  const m = /ProgramInsufficientValue\(\s*\d+\s*,\s*(\d+)\s*\)/.exec(error?.message || "");
  return m ? m[1] : null;
}

// Nova official RPC caps eth_getLogs at 2000 blocks, so Nova uses a public
// RPC with a 50000 block range. Nova Stylus era starts around block 74M
// (Sep 2024); One lookback covers Sep 2024 with margin.
export const CHAINS = [
  {
    id: "one", name: "Arbitrum One", chainId: 42161,
    rpc: process.env.ARB_RPC_URL || "https://arb1.arbitrum.io/rpc",
    fallbackRpcs: ["https://arbitrum-one-rpc.publicnode.com", "https://arbitrum.drpc.org"],
    explorer: "https://arbiscan.io/address/",
    chunk: 2000000, usageChunk: 100000, lookbackBlocks: 220000000, blocksPerDay: 345600,
  },
  {
    id: "nova", name: "Arbitrum Nova", chainId: 42170,
    rpc: process.env.NOVA_RPC_URL || "https://arbitrum-nova-rpc.publicnode.com",
    // Official Nova RPC caps getLogs at 2000 blocks; log queries split
    // their range on error, so it still works as a last resort.
    fallbackRpcs: ["https://arbitrum-nova.drpc.org", "https://nova.arbitrum.io/rpc"],
    explorer: "https://nova.arbiscan.io/address/",
    chunk: 50000, usageChunk: 50000, fromBlock: 74000000, blocksPerDay: 20000,
  },
];

export function decodeActivatedLog(log) {
  const data = log.data.slice(2);
  const word = (i) => data.slice(i * 64, i * 64 + 64);
  let codeHash, moduleHash, program, dataFee, version;
  if (log.topics.length >= 2) {
    codeHash = log.topics[1];
    moduleHash = "0x" + word(0);
    program = "0x" + word(1).slice(24);
    dataFee = BigInt("0x" + word(2)).toString();
    version = Number(BigInt("0x" + word(3)));
  } else {
    codeHash = "0x" + word(0);
    moduleHash = "0x" + word(1);
    program = "0x" + word(2).slice(24);
    dataFee = BigInt("0x" + word(3)).toString();
    version = Number(BigInt("0x" + word(4)));
  }
  return {
    codeHash: codeHash.toLowerCase(),
    moduleHash: moduleHash.toLowerCase(),
    program: program.toLowerCase(),
    dataFeeWei: dataFee,
    version,
    blockNumber: Number(BigInt(log.blockNumber)),
    txHash: log.transactionHash,
  };
}

export function summarize(programs, extensionCount = 0) {
  const unique = (list) => new Set(list.map((p) => (p.codeHash || "").toLowerCase())).size;
  const needsUpgrade = programs.filter((p) => p.status === "needs upgrade");
  const deactivated = programs.filter((p) => p.status === "deactivated");
  const active = programs.filter((p) => ["active", "warning", "critical"].includes(p.status));
  const earliestActiveExpiry = active
    .filter((p) => p.expiresAt)
    .map((p) => p.expiresAt)
    .sort()[0] ?? null;
  return {
    programCount: programs.length,
    uniqueCodehashCount: unique(programs),
    activeCount: active.length,
    activeUniqueCodehashCount: unique(active),
    needsUpgradeCount: needsUpgrade.length,
    needsUpgradeUniqueCodehashCount: unique(needsUpgrade),
    deactivatedCount: deactivated.length,
    extensionCount,
    earliestActiveExpiry,
  };
}

const LIVE_STATUSES = ["active", "warning", "critical"];

export function statusFor(timeLeftSeconds, _nowSeconds) {
  if (timeLeftSeconds === null) return "unknown";
  if (timeLeftSeconds <= 0) return "expired";
  const days = timeLeftSeconds / 86400;
  if (days <= 30) return "critical";
  if (days <= 90) return "warning";
  return "active";
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Keepalive cost in ETH and USD cents: the median current keepalive
// fee of live programs (read by simulation), else the median last
// activation data fee when no live fee could be read.
export function keepaliveCost(programs, ethPriceUsd) {
  const toEth = (wei) => { try { return Number(BigInt(wei || "0")) / 1e18; } catch { return 0; } };
  const liveFees = programs
    .filter((p) => LIVE_STATUSES.includes(p.status) && p.keepaliveFeeWei != null)
    .map((p) => toEth(p.keepaliveFeeWei))
    .filter((f) => f > 0);
  const basis = liveFees.length ? "current keepalive fee of live programs" : "last activation data fee";
  const feesEth = liveFees.length ? liveFees : programs.map((p) => toEth(p.dataFeeWei)).filter((f) => f > 0);
  const medianEth = median(feesEth);
  if (medianEth === null) return null;
  return {
    basis,
    medianDataFeeEth: medianEth,
    ethPriceUsd,
    medianCostUsd: ethPriceUsd ? medianEth * ethPriceUsd : null,
    medianCostCents: ethPriceUsd ? medianEth * ethPriceUsd * 100 : null,
  };
}

// Usage rank: events in the last 30 days first, then balance held.
// A busy program that is dying is news; a dead test is not.
export function rankPrograms(programs) {
  return [...programs].sort((a, b) =>
    (b.events30d ?? 0) - (a.events30d ?? 0) ||
    (b.balanceEth ?? 0) - (a.balanceEth ?? 0) ||
    (a.timeLeftSeconds ?? 1e18) - (b.timeLeftSeconds ?? 1e18));
}

// RPC transport with retries, exponential backoff and fallback
// endpoints. Each retry moves to the next endpoint, and the last one
// that answered stays preferred for the rest of the run. JSON-RPC
// errors that are answers (a revert) are not retried. Every failure
// path throws, so a dead RPC fails the scan loudly instead of
// publishing partial data.
export const RPC_BACKOFF_MS = Number(process.env.SG_RPC_BACKOFF_MS ?? 1000);
export const rpcUrls = (chain) => [...new Set([chain.rpc, ...(chain.fallbackRpcs || [])].filter(Boolean))];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const backoff = (i) => Math.min(RPC_BACKOFF_MS * 2 ** i, 20000);
const isAnswer = (err) => err && (err.code === 3 || /revert/i.test(err.message || ""));

async function post(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "stylus-guardian" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.text()).slice(0, 300); } catch {}
    const e = new Error(`HTTP ${res.status} from ${new URL(url).host}${detail ? ": " + detail : ""}`);
    e.status = res.status;
    throw e;
  }
  return res.json();
}

// Some free endpoints cap batch size (drpc free plan: "Batch of more
// than 3 requests are not allowed", HTTP 400 on every larger batch),
// which made that fallback useless for every batch the scan sends.
// The cap is learned from the refusal and the batch is resent in
// slices that fit, keeping each call's original id.
const batchLimits = new Map();
export const batchLimitFrom = (message) => {
  const m = /batch of more than (\d+)/i.exec(message || "") || /batch (?:size )?(?:limit|too large)[^\d]*(\d+)/i.exec(message || "");
  const n = m ? Number(m[1]) : 0;
  return n >= 1 ? n : null;
};
export async function postBatch(url, body) {
  const limit = batchLimits.get(url);
  if (limit && body.length > limit) {
    const out = [];
    for (let i = 0; i < body.length; i += limit) {
      const part = await post(url, body.slice(i, i + limit));
      if (!Array.isArray(part)) throw new Error(`batch slice answer from ${new URL(url).host} is not a list`);
      out.push(...part);
    }
    return out;
  }
  try {
    const out = await post(url, body);
    // Some endpoints answer an oversized batch with one error object.
    if (!Array.isArray(out) && out?.error) {
      const cap = batchLimitFrom(out.error.message);
      if (cap && cap < body.length) { batchLimits.set(url, cap); return postBatch(url, body); }
    }
    return out;
  } catch (e) {
    const cap = batchLimitFrom(e.message);
    if (cap && cap < body.length && !batchLimits.has(url)) { batchLimits.set(url, cap); return postBatch(url, body); }
    throw e;
  }
}

// Order of endpoints for attempt i. Log queries prefer the primary:
// the public fallbacks cap log queries hard (10 addresses on
// publicnode, 100 blocks on the free drpc plan), so they alternate
// with the primary instead of replacing it for the rest of the run.
export function endpointIndex(chain, i, urlCount, preferPrimary = false) {
  if (urlCount < 2) return 0;
  if (preferPrimary) return i % 2 === 0 ? 0 : 1 + (Math.floor(i / 2) % (urlCount - 1));
  return ((chain._rpcIndex ?? 0) + i) % urlCount;
}

export async function rpc(chain, method, params, tries = 6) {
  const urls = rpcUrls(chain);
  const preferPrimary = method === "eth_getLogs";
  let last;
  for (let i = 0; i < tries; i++) {
    const idx = endpointIndex(chain, i, urls.length, preferPrimary);
    try {
      const json = await post(urls[idx], { jsonrpc: "2.0", id: 1, method, params });
      if (json.error) {
        const e = new Error(`rpc ${method} on ${chain.id}: ${json.error.message || "rpc error"}`);
        if (isAnswer(json.error)) { e.final = true; throw e; }
        throw e;
      }
      if (!("result" in json)) throw new Error(`rpc ${method} on ${chain.id}: no result`);
      if (!preferPrimary) chain._rpcIndex = idx;
      return json.result;
    } catch (e) {
      if (e.final) throw e;
      last = e;
      if (i < tries - 1) await sleep(backoff(i));
    }
  }
  throw new Error(`rpc ${method} on ${chain.id} failed after ${tries} tries over ${urls.length} endpoints: ${last?.message}`);
}

export async function rpcBatch(chain, calls, tries = 6) {
  const urls = rpcUrls(chain);
  let last;
  for (let t = 0; t < tries; t++) {
    const idx = ((chain._rpcIndex ?? 0) + t) % urls.length;
    try {
      const out = await postBatch(urls[idx], calls.map((c, i) => ({ jsonrpc: "2.0", id: i, method: c[0], params: c[1] })));
      // A batch answer must cover every call exactly once, otherwise
      // results could be misassigned. Rate limited items count as a
      // failed batch; reverts are real answers and are kept.
      if (!Array.isArray(out) || out.length !== calls.length) throw new Error("batch answer incomplete");
      const ids = new Set(out.map((o) => o.id));
      if (ids.size !== calls.length || ![...ids].every((id) => Number.isInteger(id) && id >= 0 && id < calls.length)) throw new Error("batch ids mismatch");
      if (out.some((o) => o.error && !isAnswer(o.error))) throw new Error("batch item error: " + out.find((o) => o.error && !isAnswer(o.error)).error.message);
      chain._rpcIndex = idx;
      return out.sort((a, b) => a.id - b.id);
    } catch (e) {
      last = e;
      if (t < tries - 1) await sleep(backoff(t));
    }
  }
  throw new Error(`rpcBatch failed on ${chain.id} after ${tries} tries, refusing to publish unknown state as fresh data: ${last?.message}`);
}

const callUint = async (chain, selector, argAddress) => {
  const data = argAddress ? selector + argAddress.slice(2).padStart(64, "0") : selector;
  const out = await rpc(chain, "eth_call", [{ to: ARBWASM, data }, "latest"]);
  return Number(BigInt(out));
};

// Log query that halves its block range when an endpoint refuses a
// wide range, down to a floor, then fails loudly. Never returns a
// silent empty list for a range it could not read.
export async function getLogsSplit(query, lo, hi, floor = 1000) {
  try {
    const logs = await query(lo, hi);
    if (!Array.isArray(logs)) throw new Error("getLogs returned no list");
    return logs;
  } catch (e) {
    if (hi - lo + 1 <= floor) throw new Error(`getLogs failed for blocks ${lo}-${hi}: ${e.message}`, { cause: e });
    const mid = lo + Math.floor((hi - lo) / 2);
    return [...await getLogsSplit(query, lo, mid, floor), ...await getLogsSplit(query, mid + 1, hi, floor)];
  }
}

export async function scanChain(chain, { checkpointPath, onProgress } = {}) {
  const latest = Number(BigInt(await rpc(chain, "eth_blockNumber", [])));
  const start = chain.fromBlock ?? Math.max(0, latest - chain.lookbackBlocks);
  let state = { nextBlock: start, activations: [], extensions: [], senders: {} };
  if (checkpointPath && existsSync(checkpointPath)) {
    state = JSON.parse(readFileSync(checkpointPath, "utf8"));
  }
  for (let lo = Math.max(state.nextBlock, start); lo <= latest; lo += chain.chunk) {
    const hi = Math.min(lo + chain.chunk - 1, latest);
    for (const [topic, key] of [[TOPIC_ACTIVATED, "activations"], [TOPIC_EXTENDED, "extensions"]]) {
      const logs = await getLogsSplit((a, b) => rpc(chain, "eth_getLogs", [{
        address: ARBWASM, topics: [topic],
        fromBlock: "0x" + a.toString(16), toBlock: "0x" + b.toString(16),
      }], 3), lo, hi);
      for (const log of logs) {
        if (key === "activations") state.activations.push(decodeActivatedLog(log));
        else state.extensions.push({ blockNumber: Number(BigInt(log.blockNumber)), txHash: log.transactionHash });
      }
    }
    state.nextBlock = hi + 1;
    if (checkpointPath) writeFileSync(checkpointPath, JSON.stringify(state));
    onProgress?.(chain.id, hi, latest, state.activations.length);
    if (hi >= latest) break;
  }
  return { ...state, latest };
}

export async function enrich(chain, activations) {
  const byProgram = new Map();
  for (const a of activations) byProgram.set(a.program, a);
  const now = Math.floor(Date.now() / 1000);
  const list = [...byProgram.values()];
  const values = new Map();
  for (let i = 0; i < list.length; i += 10) {
    const slice = list.slice(i, i + 10);
    const calls = [];
    slice.forEach((a) => {
      calls.push(["eth_call", [{ to: ARBWASM, data: SELECTORS.programTimeLeft + a.program.slice(2).padStart(64, "0") }, "latest"]]);
      calls.push(["eth_call", [{ to: ARBWASM, data: SELECTORS.programVersion + a.program.slice(2).padStart(64, "0") }, "latest"]]);
      calls.push(["eth_getBalance", [a.program, "latest"]]);
    });
    const out = await rpcBatch(chain, calls);
    for (const item of out) {
      const a = slice[Math.floor(item.id / 3)];
      if (!a) continue;
      const entry = values.get(a.program) || {};
      if (item.error || !item.result) {
        if (item.id % 3 === 0) entry.revert = revertName(item.error) || "reverted";
      } else if (item.id % 3 === 0) entry.timeLeft = Number(BigInt(item.result));
      else if (item.id % 3 === 1) entry.version = Number(BigInt(item.result));
      else entry.balanceEth = Number(BigInt(item.result)) / 1e18;
      values.set(a.program, entry);
    }
  }
  const programs = list.map((a) => {
    const v = values.get(a.program) || {};
    const timeLeft = v.timeLeft ?? null;
    return {
      ...a, chain: chain.name, chainId: chain.chainId,
      version: v.version ?? a.version, timeLeftSeconds: timeLeft,
      balanceEth: v.balanceEth ?? 0, events30d: 0, txs30d: 0, verifiedName: null,
      expiresAt: timeLeft === null ? null : new Date((now + timeLeft) * 1000).toISOString(),
      status: statusFromRevert(v.revert) ?? statusFor(timeLeft, now),
    };
  });
  programs.sort((x, y) => (x.timeLeftSeconds ?? 1e18) - (y.timeLeftSeconds ?? 1e18));
  return programs;
}

// Current keepalive fee per live codehash, read by simulating
// codehashKeepalive with zero value: the precompile reverts with
// ProgramInsufficientValue(0, fee). Read only, no transaction. The
// fee follows the chain's data pricer, so it drifts from the last
// activation fee; a cast command built from the old fee can revert.
// Failures leave the fee unknown and never break the expiry scan.
export async function keepaliveFees(chain, programs, batchFn) {
  const hashes = [...new Set(programs
    .filter((p) => LIVE_STATUSES.includes(p.status) && /^0x[0-9a-f]{64}$/.test(p.codeHash || ""))
    .map((p) => p.codeHash))];
  const call = batchFn || ((calls) => rpcBatch(chain, calls, 4));
  const fees = new Map();
  let failed = 0;
  for (let i = 0; i < hashes.length; i += 10) {
    const chunk = hashes.slice(i, i + 10);
    try {
      const out = await call(chunk.map((h) => ["eth_call", [{ to: ARBWASM, data: KEEPALIVE_SELECTOR + h.slice(2), value: "0x0" }, "latest"]]));
      for (const item of out) {
        const hash = chunk[item.id];
        if (!hash) continue;
        if (item.error) { const want = insufficientValueWant(item.error); if (want !== null) fees.set(hash, want); }
        else if (item.result !== undefined) fees.set(hash, "0");
      }
      failed = 0;
    } catch (e) {
      console.log(`keepaliveFees ${chain.id} batch at ${i} failed, fees stay unknown this run: ${e.message}`);
      if (++failed >= 3) break;
    }
  }
  for (const p of programs) p.keepaliveFeeWei = LIVE_STATUSES.includes(p.status) ? fees.get(p.codeHash) ?? null : null;
  return programs;
}

// Usage proxy that works free on public RPC: events emitted by the program
// contracts in the last 30 days, plus distinct transactions emitting them.
// Caller contracts are not visible in logs, and Arbiscan needs a key now.
export async function usage30d(chain, programs, latest, rpcFn) {
  if (!programs.length) return programs;
  const call = rpcFn || ((method, params) => rpc(chain, method, params, 4));
  const from = Math.max(0, latest - chain.blocksPerDay * 30);
  // Needs upgrade programs cannot execute, so their event count is
  // zero by construction. Querying all 485 addresses makes public
  // RPC reject the log query, which broke the daily scan Dec 18-21.
  const live = programs.filter((p) => ["active", "warning", "critical"].includes(p.status));
  const addresses = live.map((p) => p.program);
  const byAddress = new Map(programs.map((p) => [p.program, { events: 0, txs: new Set() }]));
  if (!addresses.length) return programs;
  // Public RPC rejects wide getLogs over hundreds of addresses with
  // Too Many Requests. Split the range until it accepts, fail loudly
  // at the floor so a silent zero never ships as fresh data.
  async function fetchRange(lo, hi) {
    try {
      return await call("eth_getLogs", [{
        address: addresses,
        fromBlock: "0x" + lo.toString(16), toBlock: "0x" + hi.toString(16),
      }]);
    } catch (e) {
      if (hi - lo + 1 <= 1000) throw new Error(`usage30d failed for blocks ${lo}-${hi}: ${e.message}`, { cause: e });
      const mid = lo + Math.floor((hi - lo) / 2);
      console.log(`usage30d split ${lo}-${hi} after: ${e.message}`);
      return [...await fetchRange(lo, mid), ...await fetchRange(mid + 1, hi)];
    }
  }
  for (let lo = from; lo <= latest; lo += chain.usageChunk) {
    const hi = Math.min(lo + chain.usageChunk - 1, latest);
    const logs = await fetchRange(lo, hi);
    for (const log of logs) {
      const entry = byAddress.get((log.address || "").toLowerCase());
      if (entry) { entry.events++; entry.txs.add(log.transactionHash); }
    }
    if (hi >= latest) break;
  }
  for (const p of programs) {
    const entry = byAddress.get(p.program);
    p.events30d = entry.events;
    p.txs30d = entry.txs.size;
  }
  return programs;
}

// Next expiries first: the list an owner or judge acts on.
export function nextExpiries(programs, nowMs = Date.now(), limit = 10) {
  return programs
    .filter((p) => ["active", "warning", "critical"].includes(p.status) && p.expiresAt)
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
    .slice(0, limit)
    .map((p) => ({
      program: p.program, chain: p.chain || "Arbitrum One", status: p.status,
      expiresAt: p.expiresAt,
      daysLeft: Math.floor((Date.parse(p.expiresAt) - nowMs) / 86400000),
    }));
}

// Programs are not teams. The sender of the latest activation
// transaction groups programs by who activated them, which is the
// outreach and screening list size. A sender is not proof of a team:
// one team can use many wallets and one wallet can activate for
// others, so counts are always labelled activation senders.
const ADDRESS_RE = /^0x[0-9a-f]{40}$/;
export const validSender = (s) =>
  typeof s === "string" && ADDRESS_RE.test(s.toLowerCase()) ? s.toLowerCase() : null;

export function senderSummary(programs) {
  const count = (list) => new Set(list.map((p) => validSender(p.activationSender)).filter(Boolean)).size;
  const active = programs.filter((p) => ["active", "warning", "critical"].includes(p.status));
  const needsUpgrade = programs.filter((p) => p.status === "needs upgrade");
  const bySender = new Map();
  for (const p of programs) {
    const sender = validSender(p.activationSender);
    if (sender) bySender.set(sender, (bySender.get(sender) || 0) + 1);
  }
  return {
    senderCount: count(programs),
    activeSenderCount: count(active),
    needsUpgradeSenderCount: count(needsUpgrade),
    unknownSenderCount: programs.filter((p) => !validSender(p.activationSender)).length,
    largestSenderPrograms: bySender.size ? Math.max(...bySender.values()) : 0,
  };
}

// Sender per activation transaction, cached in the checkpoint file.
// A transaction sender never changes, so each hash is fetched once
// ever; the daily scan then makes no extra RPC calls while
// activations are paused. Batch size 5: larger transaction batches
// were truncated by the public RPC on 21 Dec 2026. A failed batch
// leaves those senders unknown for this run and retries next run;
// unknown is published as unknown, never guessed, and a sender
// lookup failure must not break the expiry scan itself.
export async function activationSenders(chain, txHashes, cache = {}, batchFn) {
  const senders = { ...cache };
  const missing = [...new Set(txHashes.filter((h) => typeof h === "string" && h && !validSender(senders[h])))];
  const call = batchFn || ((calls) => rpcBatch(chain, calls));
  let failedBatches = 0;
  for (let i = 0; i < missing.length; i += 5) {
    const chunk = missing.slice(i, i + 5);
    try {
      const out = await call(chunk.map((h) => ["eth_getTransactionByHash", [h]]));
      for (const item of out) {
        const sender = validSender(item?.result?.from);
        const hash = chunk[item.id];
        // Accept only when the returned transaction hash matches the
        // requested one. A batch response with a wrong or duplicated
        // id must leave the sender unknown, never misassign it.
        if (sender && hash && item.result.hash?.toLowerCase() === hash.toLowerCase()) {
          senders[hash] = sender;
        }
      }
      failedBatches = 0;
    } catch (e) {
      failedBatches++;
      console.log(`activationSenders ${chain.id} batch at ${i} failed, senders stay unknown this run: ${e.message}`);
      // Circuit breaker: a dead RPC must not stall the expiry scan
      // through hundreds of retrying batches. The rest stay unknown
      // and are retried on the next daily run.
      if (failedBatches >= 3) break;
    }
  }
  return senders;
}

// Stale guard: daily scan data older than 48 hours is not fresh.
export function isStale(generatedAt, nowMs = Date.now()) {
  const t = Date.parse(generatedAt || "");
  return !Number.isFinite(t) || nowMs - t > 48 * 3600000;
}

// Verified name from Sourcify, free and no key. Checked for top programs only.
export async function verifiedNames(chain, programs, limit = 50) {
  const top = rankPrograms(programs).slice(0, limit);
  for (const p of top) {
    try {
      const res = await fetch(
        `https://sourcify.dev/server/v2/contract/${chain.chainId}/${p.program}?fields=compilation`,
        { headers: { "user-agent": "stylus-guardian" }, signal: AbortSignal.timeout(15000) });
      const json = await res.json();
      p.verifiedName = json?.compilation?.name || null;
    } catch { p.verifiedName = null; }
  }
  return programs;
}

export async function ethPriceUsd() {
  try {
    const res = await fetch("https://api.coinbase.com/v2/prices/ETH-USD/spot",
      { headers: { "user-agent": "stylus-guardian" }, signal: AbortSignal.timeout(15000) });
    const json = await res.json();
    return Number(json?.data?.amount) || null;
  } catch { return null; }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const generatedAt = new Date().toISOString();
  const price = await ethPriceUsd();
  const chainResults = [];
  const allPrograms = [];
  for (const chain of CHAINS) {
    const checkpointPath = new URL(`../data/checkpoint-${chain.id}.json`, import.meta.url).pathname;
    // Migrate the original One checkpoint on first multi-chain run.
    const legacy = new URL("../data/checkpoint.json", import.meta.url).pathname;
    if (chain.id === "one" && !existsSync(checkpointPath) && existsSync(legacy)) {
      writeFileSync(checkpointPath, readFileSync(legacy));
    }
    const scanned = await scanChain(chain, {
      checkpointPath,
      onProgress: (id, hi, lat, n) => console.log(`${id} block ${hi}/${lat} activations ${n}`),
    });
    const { activations, extensions, latest } = scanned;
    const [stylusVersion, expiryDays, keepaliveDays] = await Promise.all([
      callUint(chain, SELECTORS.stylusVersion),
      callUint(chain, SELECTORS.expiryDays),
      callUint(chain, SELECTORS.keepaliveDays),
    ]);
    let programs = await enrich(chain, activations);
    const senders = await activationSenders(chain, programs.map((p) => p.txHash), scanned.senders || {});
    for (const p of programs) p.activationSender = validSender(senders[p.txHash]);
    // Persist the sender cache in the checkpoint the workflow commits.
    const { latest: _latest, ...checkpointState } = scanned;
    writeFileSync(checkpointPath, JSON.stringify({ ...checkpointState, senders }));
    programs = await keepaliveFees(chain, programs);
    programs = await usage30d(chain, programs, latest);
    programs = await verifiedNames(chain, programs);
    const ranked = rankPrograms(programs);
    ranked.forEach((p, i) => { p.usageRank = i + 1; });
    const summary = summarize(programs, extensions.length);
    chainResults.push({
      id: chain.id, name: chain.name, chainId: chain.chainId, explorer: chain.explorer,
      latestBlock: latest, stylusVersion, expiryDays, keepaliveDays,
      activationCount: activations.length, ...summary,
      senders: senderSummary(programs),
      keepaliveCost: keepaliveCost(programs, price),
      top10: ranked.slice(0, 10).map((p) => ({
        program: p.program, verifiedName: p.verifiedName, status: p.status,
        version: p.version, events30d: p.events30d, txs30d: p.txs30d,
        balanceEth: p.balanceEth, expiresAt: p.expiresAt,
      })),
    });
    allPrograms.push(...programs);
    console.log(`${chain.name}: ${programs.length} programs, ${summary.activeCount} active, ${summary.needsUpgradeCount} needs upgrade`);
  }
  const totalExtensions = chainResults.reduce((n, c) => n + c.extensionCount, 0);
  const one = chainResults.find((c) => c.id === "one");
  const payload = {
    generatedAt, ethPriceUsd: price,
    chain: "Arbitrum One", latestBlock: one.latestBlock,
    stylusVersion: one.stylusVersion, expiryDays: one.expiryDays, keepaliveDays: one.keepaliveDays,
    activationCount: chainResults.reduce((n, c) => n + c.activationCount, 0),
    ...summarize(allPrograms, totalExtensions),
    // Biggest risk: a stylusVersion bump flips every active program to
    // needs upgrade overnight, exactly like version 2 programs today.
    versionRisk: {
      currentVersion: one.stylusVersion,
      nextVersion: one.stylusVersion + 1,
      activeAtRisk: summarize(allPrograms, totalExtensions).activeCount,
      note: "Watch chain parameter changes and Arbitrum forum governance for any version bump.",
    },
    keepaliveCost: keepaliveCost(allPrograms, price),
    senders: senderSummary(allPrograms),
    nextExpiries: nextExpiries(allPrograms),
    chains: chainResults,
    programs: allPrograms,
  };
  // Sanity gate: never overwrite good data with empty, partial or
  // malformed data. The workflow repeats this check before committing.
  const outPath = new URL("../public/data.json", import.meta.url).pathname;
  const previous = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : null;
  const problems = validatePayload(payload, previous);
  if (problems.length) throw new Error("refusing to publish, data check failed:\n- " + problems.join("\n- "));
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  // Machine readable verdict per program for teams and bots.
  const api = writeProgramApi(payload);
  console.log(`wrote ${outPath}: ${allPrograms.length} programs, ETH ${price}; program api ${api.total} files, ${api.written} changed, ${api.removed} removed`);
}
