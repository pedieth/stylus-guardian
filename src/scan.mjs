// Stylus Guardian scanner: enumerates Arbitrum Stylus program activations
// from ArbWasm precompile events and reads live expiry state.
// ArbWasm: 0x0000000000000000000000000000000000000071
// Events (OffchainLabs/nitro precompiles/ArbWasm.go):
//   ProgramActivated(bytes32 codeHash, bytes32 moduleHash, address program, uint256 dataFee, uint16 version)
//   ProgramLifetimeExtended(bytes32 codeHash, uint256 dataFee)
// Views: programTimeLeft(address) uint64, programVersion(address) uint16,
//        stylusVersion() uint16, expiryDays() uint16, keepaliveDays() uint16
import { readFileSync, writeFileSync, existsSync } from "node:fs";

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
const RPC = process.env.ARB_RPC_URL || "https://arb1.arbitrum.io/rpc";

export function decodeActivatedLog(log) {
  const data = log.data.slice(2);
  const word = (i) => data.slice(i * 64, i * 64 + 64);
  // Indexed fields may live in topics; handle both layouts.
  let codeHash, moduleHash, program, dataFee, version;
  if (log.topics.length >= 2) {
    // Live layout verified on Arbitrum One: codeHash indexed in topic 1,
    // data holds moduleHash, program, dataFee, version.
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

// Summary facts the dashboard leads with. Needs upgrade programs are version 2
// while the chain runs a newer Stylus version: they are not running now and
// keepalive cannot save them. Grouping by codeHash approximates team count.
export function summarize(programs, extensionCount = 0) {
  const unique = (list) => new Set(list.map((p) => (p.codeHash || "").toLowerCase())).size;
  const needsUpgrade = programs.filter((p) => p.status === "needs upgrade");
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
    extensionCount,
    earliestActiveExpiry,
  };
}

export function statusFor(timeLeftSeconds, nowSeconds) {
  if (timeLeftSeconds === null) return "unknown";
  if (timeLeftSeconds <= 0) return "expired";
  const days = timeLeftSeconds / 86400;
  if (days <= 30) return "critical";
  if (days <= 90) return "warning";
  return "active";
}

async function rpc(method, params, tries = 6) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(RPC, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "stylus-guardian" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const json = await res.json();
      if (json.error) throw new Error(json.error.message || "rpc error");
      return json.result;
    } catch (e) {
      if (i === tries - 1) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
}

const callUint = async (selector, argAddress) => {
  const data = argAddress ? selector + argAddress.slice(2).padStart(64, "0") : selector;
  const out = await rpc("eth_call", [{ to: ARBWASM, data }, "latest"]);
  return Number(BigInt(out));
};

export async function scan({ fromBlock, toBlock, chunk = 2000000, checkpointPath, onProgress } = {}) {
  const latest = toBlock ?? Number(BigInt(await rpc("eth_blockNumber", [])));
  // Stylus mainnet launched Sep 2024; default lookback covers it with margin.
  const start = fromBlock ?? Math.max(0, latest - 220000000);
  let state = { nextBlock: start, activations: [], extensions: [] };
  if (checkpointPath && existsSync(checkpointPath)) {
    state = JSON.parse(readFileSync(checkpointPath, "utf8"));
  }
  for (let end = Math.max(state.nextBlock, start); end <= latest; end += chunk) {
    const lo = end;
    const hi = Math.min(end + chunk - 1, latest);
    for (const [topic, key] of [[TOPIC_ACTIVATED, "activations"], [TOPIC_EXTENDED, "extensions"]]) {
      const logs = await rpc("eth_getLogs", [{
        address: ARBWASM, topics: [topic],
        fromBlock: "0x" + lo.toString(16), toBlock: "0x" + hi.toString(16),
      }]);
      for (const log of logs) {
        if (key === "activations") state.activations.push(decodeActivatedLog(log));
        else state.extensions.push({ blockNumber: Number(BigInt(log.blockNumber)), txHash: log.transactionHash, topics: log.topics, data: log.data });
      }
    }
    state.nextBlock = hi + 1;
    if (checkpointPath) writeFileSync(checkpointPath, JSON.stringify(state));
    onProgress?.(hi, latest, state.activations.length);
    if (hi >= latest) break;
  }
  return { ...state, latest };
}

export async function enrich(activations) {
  const byProgram = new Map();
  for (const a of activations) byProgram.set(a.program, a);
  const now = Math.floor(Date.now() / 1000);
  const list = [...byProgram.values()];
  const values = new Map();
  for (let i = 0; i < list.length; i += 10) {
    const slice = list.slice(i, i + 10);
    const batch = [];
    slice.forEach((a, j) => {
      batch.push({ jsonrpc: "2.0", id: j * 2, method: "eth_call", params: [{ to: ARBWASM, data: SELECTORS.programTimeLeft + a.program.slice(2).padStart(64, "0") }, "latest"] });
      batch.push({ jsonrpc: "2.0", id: j * 2 + 1, method: "eth_call", params: [{ to: ARBWASM, data: SELECTORS.programVersion + a.program.slice(2).padStart(64, "0") }, "latest"] });
    });
    let out = [];
    for (let t = 0; t < 6; t++) {
      try {
        const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json", "user-agent": "stylus-guardian" }, body: JSON.stringify(batch) });
        out = await res.json();
        if (Array.isArray(out)) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 2000 * (t + 1)));
    }
    for (const item of (Array.isArray(out) ? out : [])) {
      const a = slice[Math.floor(item.id / 2)];
      if (!a) continue;
      if (item.error || !item.result) { const e = values.get(a.program) || {}; if (item.id % 2 === 0) e.error = item.error?.message || "reverted"; values.set(a.program, e); continue; }
      const entry = values.get(a.program) || {};
      if (item.error && item.id % 2 === 0) entry.error = item.error.message || "reverted";
      if (item.id % 2 === 0) entry.timeLeft = Number(BigInt(item.result));
      else entry.version = Number(BigInt(item.result));
      values.set(a.program, entry);
    }
  }
  const programs = list.map((a) => {
    const v = values.get(a.program) || {};
    const timeLeft = v.timeLeft ?? null;
    return {
      ...a, version: v.version ?? a.version, timeLeftSeconds: timeLeft,
      expiresAt: timeLeft === null ? null : new Date((now + timeLeft) * 1000).toISOString(),
      status: v.error?.includes("ProgramNeedsUpgrade") ? "needs upgrade" : v.error?.includes("ProgramExpired") ? "expired" : statusFor(timeLeft, now),
    };
  });
  programs.sort((x, y) => (x.timeLeftSeconds ?? 1e18) - (y.timeLeftSeconds ?? 1e18));
  return programs;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const checkpointPath = new URL("../data/checkpoint.json", import.meta.url).pathname;
  const outPath = new URL("../public/data.json", import.meta.url).pathname;
  const { activations, extensions, latest } = await scan({
    checkpointPath,
    onProgress: (hi, lat, n) => console.log(`block ${hi}/${lat} activations ${n}`),
  });
  const [stylusVersion, expiryDays, keepaliveDays] = await Promise.all([
    callUint(SELECTORS.stylusVersion), callUint(SELECTORS.expiryDays), callUint(SELECTORS.keepaliveDays),
  ]);
  const programs = await enrich(activations);
  const payload = {
    generatedAt: new Date().toISOString(), chain: "Arbitrum One", latestBlock: latest,
    stylusVersion, expiryDays, keepaliveDays,
    activationCount: activations.length, extensionCount: extensions.length,
    ...summarize(programs, extensions.length),
    programs,
  };
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  console.log(`wrote ${outPath}: ${programs.length} programs`);
}
