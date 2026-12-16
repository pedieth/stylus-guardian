// Proof census: are the version 2 Stylus programs on Arbitrum One off now?
// Read only. Uses public RPC only, no keys, no transactions sent.
// ArbWasm precompile: 0x0000000000000000000000000000000000000071
// Selectors verified against the Nitro ArbWasm interface:
//   programTimeLeft(address) 0xc775a62a
//   programVersion(address) 0xcc8f4e88
//   codehashVersion(bytes32) 0xd70c0ca7
//   codehashKeepalive(bytes32) 0xc689bad5
//   stylusVersion() 0xa996e0c2
//   ProgramNeedsUpgrade(uint16,uint16) 0x637d968f
//   ProgramExpired(uint64) 0xc9b12e52
import { readFileSync, writeFileSync } from "node:fs";

export const ARBWASM = "0x0000000000000000000000000000000000000071";
export const UPGRADE_BLOCK = 496578581; // first block with stylusVersion 3
export const SELECTORS = {
  programTimeLeft: "0xc775a62a",
  programVersion: "0xcc8f4e88",
  codehashVersion: "0xd70c0ca7",
  codehashKeepalive: "0xc689bad5",
  stylusVersion: "0xa996e0c2",
};
export const ERROR_SELECTORS = {
  "0x637d968f": "ProgramNeedsUpgrade",
  "0xc9b12e52": "ProgramExpired",
  "0x6f809c4e": "ProgramNotActivated",
  "0x16bd0cf8": "ProgramKeepaliveTooSoon",
  "0x09781ab7": "ProgramInsufficientValue",
  "0xcc944bf2": "ProgramUpToDate",
};

const RPC = process.env.ARB_RPC_URL || "https://arbitrum-one.public.blastapi.io";
const LOG_RPC = process.env.ARB_LOG_RPC_URL || "https://arb1.arbitrum.io/rpc";
const ARCHIVE_RPC =
  process.env.ARB_ARCHIVE_RPC_URL || "https://arbitrum-one.public.blastapi.io";

export function decodeRevert(error) {
  if (!error) return null;
  const data = typeof error.data === "string" ? error.data : "";
  const selector = data.slice(0, 10).toLowerCase();
  const name = ERROR_SELECTORS[selector];
  if (name === "ProgramNeedsUpgrade" && data.length >= 138) {
    const version = Number(BigInt("0x" + data.slice(10, 74)));
    const stylusVersion = Number(BigInt("0x" + data.slice(74, 138)));
    return { name, version, stylusVersion, selector };
  }
  if (name) return { name, selector };
  // Direct calls to a WASM program surface the precompile error in the
  // message only, with no revert data.
  const match = /ProgramNeedsUpgrade\((\d+),\s*(\d+)\)/.exec(error.message || "");
  if (match) {
    return {
      name: "ProgramNeedsUpgrade",
      version: Number(match[1]),
      stylusVersion: Number(match[2]),
      selector: null,
    };
  }
  if (/ProgramExpired/.test(error.message || "")) {
    return { name: "ProgramExpired", selector: null };
  }
  return { name: "other revert", selector: selector || null, message: error.message };
}

export function classifyExpiry(activatedAtSeconds, upgradeSeconds, nowSeconds) {
  const expiresAt = activatedAtSeconds + 365 * 86400;
  if (expiresAt <= upgradeSeconds) return "expired before upgrade";
  if (expiresAt <= nowSeconds) return "alive at upgrade, expired since";
  return "alive at upgrade, would still be unexpired today";
}

async function rpcBatch(url, calls) {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "stylus-guardian-proof" },
        body: JSON.stringify(
          calls.map((c, i) => ({ jsonrpc: "2.0", id: i, method: c[0], params: c[1] })),
        ),
      });
      const out = await res.json();
      if (Array.isArray(out)) return out.sort((a, b) => a.id - b.id);
    } catch {}
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
  }
  throw new Error("rpc batch failed: " + url);
}

async function rpc(url, method, params) {
  const [item] = await rpcBatch(url, [[method, params]]);
  if (item.error) throw new Error(item.error.message || "rpc error");
  return item.result;
}

const padAddress = (a) => a.slice(2).padStart(64, "0");
const hexBlock = (b) => "0x" + b.toString(16);

async function census(programs) {
  const results = new Map();
  const perProgram = 7;
  for (let i = 0; i < programs.length; i += 4) {
    const slice = programs.slice(i, i + 4);
    const calls = [];
    for (const p of slice) {
      calls.push(["eth_call", [{ to: ARBWASM, data: SELECTORS.programTimeLeft + padAddress(p.program) }, "latest"]]);
      calls.push(["eth_call", [{ to: ARBWASM, data: SELECTORS.programVersion + padAddress(p.program) }, "latest"]]);
      calls.push(["eth_call", [{ to: ARBWASM, data: SELECTORS.codehashVersion + p.codeHash.slice(2) }, "latest"]]);
      calls.push(["eth_call", [{ to: ARBWASM, data: SELECTORS.codehashKeepalive + p.codeHash.slice(2), value: "0x0" }, "latest"]]);
      calls.push(["eth_call", [{ to: p.program, data: "0x" }, "latest"]]);
      calls.push(["eth_call", [{ to: p.program, data: "0x12345678" }, "latest"]]);
      calls.push(["eth_getProof", [p.program, [], "latest"]]);
    }
    const out = await rpcBatch(RPC, calls);
    for (const item of out) {
      const p = slice[Math.floor(item.id / perProgram)];
      if (!p) continue;
      const entry = results.get(p.program) || { program: p.program, version: p.version, status: p.status };
      const kind = item.id % perProgram;
      const label = ["timeLeft", "programVersion", "codehashVersion", "keepaliveSim", "directEmpty", "directSelector", "proof"][kind];
      if (label === "proof") {
        entry.currentCodeHash = item.result?.codeHash?.toLowerCase() ?? null;
        entry.codeHashMatches = entry.currentCodeHash === p.codeHash.toLowerCase();
      } else if (item.error) {
        entry[label] = { revert: decodeRevert(item.error) };
      } else {
        entry[label] = { result: item.result };
      }
      results.set(p.program, entry);
    }
    if (i % 40 === 0) console.log(`census ${i}/${programs.length}`);
    await new Promise((r) => setTimeout(r, 600));
  }
  return [...results.values()];
}

async function blockTimestamps(blockNumbers) {
  const unique = [...new Set(blockNumbers)];
  const out = new Map();
  for (let i = 0; i < unique.length; i += 25) {
    const slice = unique.slice(i, i + 25);
    const items = await rpcBatch(
      RPC,
      slice.map((b) => ["eth_getBlockByNumber", [hexBlock(b), false]]),
    );
    for (const item of items) {
      if (item.result) out.set(slice[item.id], Number(BigInt(item.result.timestamp)));
    }
  }
  for (const b of unique) {
    if (!out.has(b)) {
      const block = await rpc(RPC, "eth_getBlockByNumber", [hexBlock(b), false]);
      out.set(b, Number(BigInt(block.timestamp)));
    }
  }
  if (out.size !== unique.length) throw new Error("missing block timestamps");
  return out;
}

async function logsFrom(addresses, fromBlock, toBlock, chunk = 100000) {
  // arb1 caps eth_getLogs at 100000 blocks when many addresses are given.
  const ranges = [];
  for (let lo = fromBlock; lo <= toBlock; lo += chunk) {
    ranges.push([lo, Math.min(lo + chunk - 1, toBlock)]);
  }
  const logs = [];
  for (let i = 0; i < ranges.length; i += 5) {
    const slice = ranges.slice(i, i + 5);
    const items = await rpcBatch(
      LOG_RPC,
      slice.map(([lo, hi]) => ["eth_getLogs", [{
        address: addresses,
        fromBlock: hexBlock(lo),
        toBlock: hexBlock(hi),
      }]]),
    );
    for (const item of items) {
      if (item.error) {
        const [lo, hi] = slice[item.id];
        let found = null;
        for (let attempt = 0; attempt < 5 && found === null; attempt++) {
          await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
          try {
            found = await rpc(LOG_RPC, "eth_getLogs", [{
              address: addresses,
              fromBlock: hexBlock(lo),
              toBlock: hexBlock(hi),
            }]);
          } catch {}
        }
        if (found === null) throw new Error("getLogs failed for " + lo + "-" + hi);
        logs.push(...found);
      } else {
        logs.push(...item.result);
      }
    }
    if (i % 50 === 0) console.log(`logs chunks ${i}/${ranges.length} found ${logs.length}`);
    await new Promise((r) => setTimeout(r, 400));
  }
  return logs;
}

async function archiveCall(to, data, block) {
  const [item] = await rpcBatch(ARCHIVE_RPC, [
    ["eth_call", [{ to, data }, hexBlock(block)]],
  ]);
  if (item.error) return { revert: decodeRevert(item.error) };
  return { result: item.result };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const data = JSON.parse(
    readFileSync(new URL("../public/data.json", import.meta.url), "utf8"),
  );
  const programs = data.programs.filter(
    (p) => !p.chain || p.chain === "Arbitrum One",
  );
  const latest = Number(BigInt(await rpc(RPC, "eth_blockNumber", [])));
  const latestBlock = await rpc(RPC, "eth_getBlockByNumber", [hexBlock(latest), false]);
  const nowSeconds = Number(BigInt(latestBlock.timestamp));
  const stylusVersion = Number(
    BigInt(await rpc(RPC, "eth_call", [{ to: ARBWASM, data: SELECTORS.stylusVersion }, "latest"])),
  );
  console.log(`latest block ${latest} stylusVersion ${stylusVersion} programs ${programs.length}`);

  // Verify the upgrade boundary on an archive RPC.
  const versionBefore = await archiveCall(ARBWASM, SELECTORS.stylusVersion, UPGRADE_BLOCK - 1);
  const versionAt = await archiveCall(ARBWASM, SELECTORS.stylusVersion, UPGRADE_BLOCK);
  const upgradeBlockInfo = await rpc(RPC, "eth_getBlockByNumber", [hexBlock(UPGRADE_BLOCK), false]);
  const upgradeSeconds = Number(BigInt(upgradeBlockInfo.timestamp));
  console.log("version before/at upgrade", versionBefore, versionAt, new Date(upgradeSeconds * 1000).toISOString());

  const censusResults = await census(programs);

  // Activation timestamps and expiry classification for version 2 programs.
  const v2 = programs.filter((p) => p.version === 2);
  const v3 = programs.filter((p) => p.version === 3);
  const timestamps = await blockTimestamps(v2.map((p) => p.blockNumber));
  const expiryClasses = {};
  const v2WithExpiry = v2.map((p) => {
    const activatedAt = timestamps.get(p.blockNumber);
    const cls = classifyExpiry(activatedAt, upgradeSeconds, nowSeconds);
    expiryClasses[cls] = (expiryClasses[cls] || 0) + 1;
    return { ...p, activatedAt, expiryClass: cls };
  });
  console.log("expiry classes", expiryClasses);

  // Logs emitted by version 2 programs after the upgrade, and in the
  // 30 days before it. A log from a program address means its code ran.
  const v2Addresses = v2.map((p) => p.program);
  const logsAfter = await logsFrom(v2Addresses, UPGRADE_BLOCK, latest);
  const blocksPerDay = 345600;
  const logsBefore = await logsFrom(
    v2Addresses,
    UPGRADE_BLOCK - blocksPerDay * 30,
    UPGRADE_BLOCK - 1,
  );
  const beforeByAddress = {};
  for (const log of logsBefore) {
    const a = log.address.toLowerCase();
    beforeByAddress[a] = (beforeByAddress[a] || 0) + 1;
  }
  console.log(`logs after upgrade ${logsAfter.length}, 30d before ${logsBefore.length}`);

  // Before/after direct calls on a deterministic sample: the 10 version 2
  // programs with the latest activation that were alive at the upgrade,
  // plus 5 that had already expired before it as a control.
  const aliveSample = v2WithExpiry
    .filter((p) => p.expiryClass !== "expired before upgrade")
    .sort((a, b) => b.blockNumber - a.blockNumber)
    .slice(0, 10);
  const expiredSample = v2WithExpiry
    .filter((p) => p.expiryClass === "expired before upgrade")
    .sort((a, b) => b.blockNumber - a.blockNumber)
    .slice(0, 5);
  const beforeAfter = [];
  for (const p of [...aliveSample, ...expiredSample]) {
    beforeAfter.push({
      program: p.program,
      expiryClass: p.expiryClass,
      activationBlock: p.blockNumber,
      activationTx: p.txHash,
      directCallBeforeUpgrade: await archiveCall(p.program, "0x", UPGRADE_BLOCK - 1),
      directCallAtUpgrade: await archiveCall(p.program, "0x", UPGRADE_BLOCK),
      timeLeftBeforeUpgrade: await archiveCall(
        ARBWASM,
        SELECTORS.programTimeLeft + padAddress(p.program),
        UPGRADE_BLOCK - 1,
      ),
    });
    console.log("before/after", p.program, p.expiryClass);
  }

  const summary = (list) => {
    const counts = {};
    for (const entry of list) {
      for (const label of ["timeLeft", "programVersion", "codehashVersion", "keepaliveSim", "directEmpty", "directSelector"]) {
        const outcome = entry[label]?.revert
          ? entry[label].revert.name +
            (entry[label].revert.version !== undefined
              ? `(${entry[label].revert.version},${entry[label].revert.stylusVersion})`
              : "")
          : "ok";
        counts[label] = counts[label] || {};
        counts[label][outcome] = (counts[label][outcome] || 0) + 1;
      }
      counts.codeHashMatches = counts.codeHashMatches || {};
      const key = String(entry.codeHashMatches);
      counts.codeHashMatches[key] = (counts.codeHashMatches[key] || 0) + 1;
    }
    return counts;
  };

  const proof = {
    generatedAt: new Date().toISOString(),
    rpc: RPC,
    archiveRpc: ARCHIVE_RPC,
    latestBlock: latest,
    latestBlockTime: new Date(nowSeconds * 1000).toISOString(),
    stylusVersion,
    upgradeBlock: UPGRADE_BLOCK,
    upgradeTime: new Date(upgradeSeconds * 1000).toISOString(),
    versionBeforeUpgrade: versionBefore,
    versionAtUpgrade: versionAt,
    programCount: programs.length,
    v2Count: v2.length,
    v3Count: v3.length,
    v2Summary: summary(censusResults.filter((e) => e.version === 2)),
    v3Summary: summary(censusResults.filter((e) => e.version === 3)),
    expiryClasses,
    logsAfterUpgrade: {
      count: logsAfter.length,
      sample: logsAfter.slice(0, 10).map((l) => ({
        address: l.address,
        blockNumber: Number(BigInt(l.blockNumber)),
        txHash: l.transactionHash,
      })),
    },
    logs30dBeforeUpgrade: {
      count: logsBefore.length,
      distinctPrograms: Object.keys(beforeByAddress).length,
      top: Object.entries(beforeByAddress)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([address, count]) => ({ address, count })),
      sampleTxHashes: [...new Set(logsBefore.map((l) => l.transactionHash))].slice(0, 10),
    },
    beforeAfter,
    census: censusResults,
  };
  const outPath = new URL("../data/proof.json", import.meta.url).pathname;
  writeFileSync(outPath, JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ ...proof, census: undefined }, null, 2));
  console.log("wrote", outPath);
}
