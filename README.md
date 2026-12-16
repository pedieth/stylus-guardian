# Stylus Guardian

Public expiry watch for Arbitrum Stylus programs.

## Thesis

New Stylus activations on Arbitrum One and Nova were paused on 2 October 2026 by the Security Council because hand-crafted WASM could be used for denial of service. Already activated programs keep running until they expire, 365 days after activation or last keepalive. When activation reopens it will be permissioned, with auditor review before the Foundation multisig permits a program.

Live scan on 16 December 2026: 482 programs, 480 unique codehashes. 416 programs are on Stylus version 2 while the chain runs version 3, so needs upgrade means they are not running now. Keepalive cannot save them, and they have no path back until permissioned activation reopens and they pass the review gate. The 66 active version 3 programs cover 64 unique codehashes, and the earliest active expiry is 20 August 2027 UTC, about 248 days out, so keepalive for active programs is not urgent yet. Only 1 lifetime extension has ever been recorded on chain: almost nobody calls keepalive.

That creates two concrete needs nobody is serving yet:

1. The immediate customers are the 416 version 2 programs, not the 66 active ones. They must pass the review gate, so a screening evidence pack for known WASM denial of service patterns is the first paid layer. Screening is triage for auditors, never a claim that a program is safe.
2. Teams with live Stylus programs need to know exactly when each program expires and extend it in time. An expired program stops executing, but the first active expiry is months away.

Stylus Guardian starts with the free public scanner and dashboard, grouped by codehash to show the real team count, with all dates in UTC. Paid layers, only if teams ask, are gate screening packs plus keepalive alerts and automation. The payer is the Stylus team, not the DAO.

## How it works

- Scanner (`src/scan.mjs`) reads `ProgramActivated` and `ProgramLifetimeExtended` events from the ArbWasm precompile at `0x0000000000000000000000000000000000000071` on Arbitrum One through a public RPC, in resumable chunks with a checkpoint file.
- For each program it reads live `programTimeLeft` and `programVersion`, plus chain parameters `stylusVersion`, `expiryDays` and `keepaliveDays`.
- Dashboard (`public/index.html`) is a static page over `public/data.json`: stats including unique codehashes and lifetime extensions ever, address or codehash search, program view and codehash group view, status, UTC expiry date and countdown. No account, no tracking.
- Keepalive: once a program is at least 31 days old, anyone can call `codehashKeepalive` with the data fee to extend it. It only helps programs on the current Stylus version.

Run it:

```bash
node src/scan.mjs
node --test test/scan.test.mjs
```

## Demand test plan

1. Publish the free expiry list with the version 2 explanation and codehash grouping.
2. Contact 10 version 2 teams on the list through clean doors only: public email or GitHub. No X or Telegram outreach.
3. Success means 3 teams reply asking for gate screening or keepalive alerts, or 1 team pays. Zero replies may mean timing, since the earliest active expiry is 20 August 2027, so retest closer to activation reopening before calling the idea dead.

## Sources

- Arbitrum docs, Stylus activation and pause notice: https://docs.arbitrum.io/stylus/concepts/activation
- Arbitrum docs, precompiles: https://docs.arbitrum.io/arbitrum-essentials/precompiles
- Nitro ArbWasm implementation: https://github.com/OffchainLabs/nitro/blob/master/precompiles/ArbWasm.go
