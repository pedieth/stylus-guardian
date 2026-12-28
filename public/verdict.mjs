// "Is my program affected?" verdicts, one source of truth for the
// dashboard checker (browser) and the static per-program JSON files
// the daily scan writes to public/api/v1/program/<address>.json.
// Pure functions over data.json, no network.

export const ARBWASM = "0x0000000000000000000000000000000000000071";
export const AIP_URL = "https://forum.arbitrum.foundation/t/constitutional-aip-stylus-activation-contract/31605";
export const ACTIVATIONS_EMAIL = "activations@arbitrum.foundation";
export const SCHEMA = "stylus-guardian/program-verdict/v1";
const RPC = { "Arbitrum One": "https://arb1.arbitrum.io/rpc", "Arbitrum Nova": "https://nova.arbitrum.io/rpc" };
const EXPLORER = { "Arbitrum One": "https://arbiscan.io/address/", "Arbitrum Nova": "https://nova.arbiscan.io/address/" };
const LIVE = ["active", "warning", "critical"];
const ADDRESS = /^0x[0-9a-f]{40}$/;

export function normalizeAddress(input) {
  const s = String(input || "").trim().toLowerCase().replace(/^#/, "");
  return ADDRESS.test(s) ? s : null;
}

// Round to the hour so a daily rescan does not rewrite files for the
// seconds of jitter in expiresAt (it is now plus programTimeLeft, read
// a few seconds apart). The dashboard shows the unrounded time.
export function stableExpiry(iso) {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? new Date(Math.round(t / 3600000) * 3600000).toISOString() : null;
}

export function daysLeft(iso, nowMs = Date.now()) {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? Math.max(0, Math.floor((t - nowMs) / 86400000)) : null;
}

// Value to send with a keepalive: the fee plus a 20 percent buffer,
// rounded up to two significant digits so the published command does
// not change with every small drift of the fee. The precompile refunds
// everything above the fee in the same transaction.
export function keepaliveValueWei(feeWei) {
  let fee;
  try { fee = BigInt(feeWei ?? ""); } catch { return null; }
  if (fee <= 0n) return null;
  const v = (fee * 6n + 4n) / 5n;
  const digits = v.toString().length;
  if (digits <= 2) return v.toString();
  const unit = 10n ** BigInt(digits - 2);
  return (((v + unit - 1n) / unit) * unit).toString();
}

const feeEth = (wei) => {
  try { const n = Number(BigInt(wei || "0")) / 1e18; return n > 0 ? n : null; } catch { return null; }
};

function reactivationSteps(p) {
  if (p.chain === "Arbitrum Nova") {
    return {
      available: false,
      summary: "No announced path back on Arbitrum Nova. Activations are paused on Nova too, and the Stylus Activation Contract AIP covers Arbitrum One only because Nova is minimized.",
      steps: [],
    };
  }
  return {
    available: false,
    summary: "Re-activation is the only way back, and new activations are paused since 2 October 2026. The Stylus Activation Contract AIP proposes a gated path; it is not enacted yet.",
    steps: [
      `Send the program source and build configuration to ${ACTIVATIONS_EMAIL}.`,
      `An Arbitrum Security Program auditor rebuilds it with cargo stylus from your commit and checks it matches codehash ${p.codeHash}.`,
      "After a passing result is posted on the Arbitrum forum, the Arbitrum Foundation gives you an activation signature.",
      "You activate the program through the Stylus Activation Contract and pay the activation data fee.",
    ],
    source: AIP_URL,
  };
}

// One verdict per program record. chainVersion is the chain's current
// stylusVersion from data.json; keepaliveDays its minimum age.
export function programVerdict(p, { chainVersion = null, keepaliveDays = 31, expiryDays = 365 } = {}) {
  const fee = feeEth(p.dataFeeWei);
  const rpc = RPC[p.chain] || RPC["Arbitrum One"];
  const base = {
    program: p.program,
    chain: p.chain,
    chainId: p.chainId ?? (p.chain === "Arbitrum Nova" ? 42170 : 42161),
    codeHash: p.codeHash,
    programVersion: p.version,
    chainStylusVersion: chainVersion,
    status: p.status,
    expiresAt: LIVE.includes(p.status) ? stableExpiry(p.expiresAt) : null,
    lastActivationDataFeeEth: fee,
    activationSender: p.activationSender || null,
    explorer: (EXPLORER[p.chain] || EXPLORER["Arbitrum One"]) + p.program,
    verify: `cast call ${ARBWASM} "programTimeLeft(address)(uint64)" ${p.program} --rpc-url ${rpc}`,
  };
  if (p.status === "needs upgrade") {
    return {
      ...base, affected: true, running: false, keepaliveHelps: false,
      headline: "Affected: off now",
      reason: `This program is on Stylus version ${p.version} while the chain runs version ${chainVersion ?? "newer"}. Every call to it reverts with ProgramNeedsUpgrade(${p.version}, ${chainVersion ?? "?"}). Keepalive cannot help.`,
      reactivation: reactivationSteps(p),
    };
  }
  if (p.status === "expired") {
    return {
      ...base, affected: true, running: false, keepaliveHelps: false,
      headline: "Affected: expired",
      reason: "Its activation window has passed, so it no longer executes. Keepalive cannot revive an expired program.",
      reactivation: reactivationSteps(p),
    };
  }
  if (p.status === "deactivated") {
    return {
      ...base, affected: true, running: false, keepaliveHelps: false,
      headline: "Affected: deactivated",
      reason: "Its codehash was deactivated on chain by an authorized deactivator (DeactivateCodehash, ArbOS 70 and later), so ArbWasm reports ProgramNotActivated and it no longer executes. Keepalive cannot help.",
      reactivation: reactivationSteps(p),
    };
  }
  if (LIVE.includes(p.status)) {
    const urgent = p.status === "critical" ? " It expires within 30 days: call keepalive now." : p.status === "warning" ? " It expires within 90 days: plan a keepalive." : "";
    return {
      ...base, affected: false, running: true, keepaliveHelps: true,
      headline: p.status === "active" ? "Not affected: running" : "Running, expiring soon",
      reason: `Running on the current Stylus version ${p.version}.${urgent} Keepalive resets its expiry to a full ${expiryDays} days from the moment it is called (calling early does not stack time), for the current data fee, and anyone can call it once the program, or its last keepalive, is ${keepaliveDays} days old. If the chain moves to Stylus version ${(chainVersion ?? p.version) + 1}, it would stop like the version 2 programs did.`,
      keepalive: keepaliveInfo(p, rpc, fee),
    };
  }
  return {
    ...base, affected: null, running: null, keepaliveHelps: null,
    headline: "Unknown in the last scan",
    reason: "The last scan could not read this program's state. Run the verify command to check it directly.",
  };
}

// Keepalive command for a live program. With the current fee from the
// scan (keepaliveFeeWei) the command carries a ready value; without it
// the shape stays as before and the caller fills in the fee.
function keepaliveInfo(p, rpc, lastFeeEth) {
  const value = keepaliveValueWei(p.keepaliveFeeWei);
  if (!value) {
    return {
      call: `cast send ${ARBWASM} "codehashKeepalive(bytes32)" ${p.codeHash} --value <data fee> --rpc-url ${rpc}`,
      approxFeeEth: lastFeeEth,
    };
  }
  return {
    call: `cast send ${ARBWASM} "codehashKeepalive(bytes32)" ${p.codeHash} --value ${value} --rpc-url ${rpc}`,
    valueWei: value,
    approxFeeEth: Number((Number(p.keepaliveFeeWei) / 1e18).toPrecision(2)),
    note: "The value is the current keepalive fee plus about 20 percent, rounded up. The precompile refunds the excess in the same transaction.",
  };
}

// Lookup for the checker: a program address (one result per chain),
// else an activation sender (every program it activated), else none.
function contextFor(data, p) {
  const chain = (data.chains || []).find((c) => c.name === p.chain);
  return {
    chainVersion: chain?.stylusVersion ?? data.stylusVersion ?? null,
    keepaliveDays: chain?.keepaliveDays ?? data.keepaliveDays ?? 31,
    expiryDays: chain?.expiryDays ?? data.expiryDays ?? 365,
  };
}

export function lookup(data, input) {
  const address = normalizeAddress(input);
  if (!address) return { kind: "invalid", address: null, results: [] };
  const programs = data.programs || [];
  const own = programs.filter((p) => p.program === address);
  if (own.length) return { kind: "program", address, results: own.map((p) => programVerdict(p, contextFor(data, p))) };
  const sent = programs.filter((p) => (p.activationSender || "").toLowerCase() === address);
  if (sent.length) return { kind: "sender", address, results: sent.map((p) => programVerdict(p, contextFor(data, p))) };
  return { kind: "none", address, results: [] };
}

// Static per-program file contents, keyed by address. A program on
// both chains gets one file with both results.
export function programFiles(data) {
  const files = new Map();
  for (const p of data.programs || []) {
    const v = programVerdict(p, contextFor(data, p));
    const f = files.get(p.program) || { schema: SCHEMA, address: p.program, affected: false, results: [] };
    f.results.push(v);
    f.affected = f.results.some((r) => r.affected === true);
    files.set(p.program, f);
  }
  return files;
}
