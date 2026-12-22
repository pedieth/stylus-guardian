# Proof: are the 416 version 2 Stylus programs on Arbitrum One off?

Date: 16 December 2026. Method: full census, not a sample. Every program in
the scanner list was called directly on chain. Raw evidence is
written to `data/proof.json` by `src/proof.mjs` using public RPC only; the
file is not committed, so rerun the script to reproduce it (see below).
No transactions were sent.

## Verdict: proven, with a headline correction

All 416 version 2 programs found on Arbitrum One are off now. Every direct
call to every one of them reverts before their code runs.

The correction: 416 is not the number of live contracts the version upgrade
killed. Of the 416, 120 had already expired before the upgrade, and 85 more
were alive at the upgrade but would have expired by today anyway. Only 211
would still be inside their 365 day expiry window today if the version had
never moved. Usage was also thin: in the 30 days before the upgrade, only 6
of the 416 emitted any logs, 21 logs in total. Most of the 416 look like
tests or abandoned deployments, not live products.

Honest headline: 416 version 2 Stylus programs cannot execute on Arbitrum
One today. 296 of them were still inside their expiry window when the chain
moved to version 3, and 211 would still be inside it now.

## The upgrade moment

- First block with `stylusVersion` 3: 496578581, 20 August 2026 17:00:00 UTC.
- Block 496578580 returns `stylusVersion` 2, block 496578581 returns 3,
  read on an archive RPC.
- Activation events agree: the last version 2 activation is at block
  496527542 (20 August 2026 13:27 UTC, transaction
  0xeb3a03142dbc3c632c0a5d88020508a2779173b8d13d8c1ff505c6b7ffb3332c) and
  the first version 3 activation is at block 496612484 (20 August 2026
  19:21 UTC, transaction
  0x0856b2b5f8dddeeaf49a5307a6a34c8364c67914df49eff92eb7774bbf150e3c).
- Census block: 533753251, 16 December 2026 05:35 UTC. Chain
  `stylusVersion` is 3.

## Census results, all 416 version 2 programs

Every one of the 416, with no exceptions:

- `programTimeLeft(address)` on ArbWasm reverts `ProgramNeedsUpgrade(2, 3)`.
- `programVersion(address)` reverts `ProgramNeedsUpgrade(2, 3)`.
- `codehashVersion(bytes32)` reverts `ProgramNeedsUpgrade(2, 3)`.
- Simulated `codehashKeepalive(bytes32)` reverts
  `ProgramNeedsUpgrade(2, 3)`, so keepalive cannot rescue them.
- Direct `eth_call` to the program address with empty calldata reverts
  `ProgramNeedsUpgrade(2, 3)`.
- Direct `eth_call` with a random selector (0x12345678) reverts the same.
- The current on-chain codehash of every address still matches the scanner
  record (checked with `eth_getProof`), so none of them quietly became a
  different contract.

Why this is conclusive: in Nitro, `CallProgram` calls `getActiveProgram`
before executing any WASM, and `getActiveProgram` reverts
`ProgramNeedsUpgrade` when the stored program version differs from the chain
Stylus version. The version check also runs before the expiry check, which
is why even long-expired version 2 programs report needs upgrade today.
Source: OffchainLabs/nitro, `arbos/programs/programs.go`,
`getActiveProgram` and `CallProgram`.

## Controls, all 66 version 3 programs

- `programTimeLeft`, `programVersion` and `codehashVersion` succeed for
  all 66.
- Simulated keepalive reverts `ProgramInsufficientValue` for all 66, which
  is the fee gate only. With the fee attached it would proceed.
- Direct empty calls reach the program code: 13 succeed and 53 revert with
  the program's own errors, never `ProgramNeedsUpgrade`.

## Before and after the upgrade block

Sample: the 10 version 2 programs with the latest activation that were
alive at the upgrade, plus 5 that had already expired as a control.

Alive sample, direct call at block 496578580 (version 2): the call reaches
the program. Three succeed, seven revert with the program's own errors,
including Rust panics such as `assertion failed:
ok_senders.contains(&msg_sender())`. `programTimeLeft` returns a positive
value for all 10. Same call at block 496578581 (version 3): all 10 revert
`ProgramNeedsUpgrade(2, 3)`.

Expired control sample: at block 496578580 they already revert
`ProgramExpired`, and `programTimeLeft` reverts `ProgramExpired`
(selector 0xc9b12e52). At block 496578581 the error becomes
`ProgramNeedsUpgrade(2, 3)`, because the version check now fires first.

Example rows, full list in `data/proof.json`:

- 0xf1903dfbf26b3f4c298c2dc7f525246cea2a807e: direct call succeeds before
  the upgrade, reverts `ProgramNeedsUpgrade(2, 3)` at the upgrade block.
- 0x2e5d89a229cbd17efb0a731d26232f88c3746aa9: last version 2 program by
  activation order in the alive sample, same flip.
- 0x3a9eeabf4c248f5d11a84ae0a7bc24b8c41b84a6: already `ProgramExpired`
  before the upgrade, `ProgramNeedsUpgrade(2, 3)` after.

## Successful transactions after the upgrade

Log scan over all 416 addresses from block 496578581 to 533753251, in
100000 block chunks: 0 logs. A log emitted by a program address means its
code executed, so none of the 416 executed in any transaction after the
upgrade. Precision note: a transaction that calls a version 2 program
through another contract and catches the failure can still succeed overall,
but the version 2 program itself does not run. The census direct calls
prove the program side reverts every time.

In the 30 days before the upgrade the same scan found 21 logs from 6
programs. Top emitter 0x78072889ee4d7fe1a100c25296aabbea32e92bea with 7
logs. Sample transaction hashes from that window:

- 0x9dd2cb6f750146d28eff0bbd21fb208cfb781fa45ecebbce8f9f0059c38b2ec1
- 0x015909b8a992575bdd285950a350cee1a99189b96c99a4512e223a89ca030c41
- 0xd842c5faedc5f6666191c2e007865f85ec847ba1444d7b07f8090c8adb2a4b00
- 0x75b515588733663062a705625449e840e220701cb621ddb663857ff6027b4423

## Expiry classification of the 416

Activation time is the block timestamp of each program's latest activation
event. Expiry is activation plus 365 days, with hour granularity in ArbOS,
so boundary cases can shift by under a day.

- 120 expired before the upgrade on 20 August 2026.
- 85 were alive at the upgrade but would have expired by 16 December 2026.
- 211 were alive at the upgrade and would still be unexpired today.

## Scope and limits

- The 416 are the version 2 programs the scanner found from
  `ProgramActivated` events on Arbitrum One. Activation is per codehash, so
  another address sharing an activated codehash could exist without its own
  activation event and would not be counted. The count is a floor for
  addresses, exact for the programs listed.
- Nova is separate: the scanner found 3 programs there, all version 2 and
  off, not part of this census.
- This proof says nothing about funds at risk. Balances are dust. It also
  does not claim the teams are active. The usage numbers say most are not.

## Reproduce it yourself

Any one program, for example the first version 2 program found:

```bash
cast call 0x0000000000000000000000000000000000000071 "programTimeLeft(address)(uint64)" 0xbf3790ea84817a889d75fbd61acfcac998b77143 --rpc-url https://arb1.arbitrum.io/rpc
cast call 0xbf3790ea84817a889d75fbd61acfcac998b77143 --rpc-url https://arb1.arbitrum.io/rpc
```

Both revert with `ProgramNeedsUpgrade(2, 3)`. Full census:

```bash
node src/proof.mjs
```

That rewrites `data/proof.json` from live chain state. It sends no
transactions and needs no keys.
