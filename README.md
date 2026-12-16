# Stylus Guardian

Public expiry watch for Arbitrum Stylus programs.

## Thesis

New Stylus activations on Arbitrum One and Nova were paused on 2 October 2026 by the Security Council because hand-crafted WASM could be used for denial of service. Already activated programs keep running until they expire, 365 days after activation or last keepalive. When activation reopens it will be permissioned, with auditor review before the Foundation multisig permits a program.

That creates two concrete needs nobody is serving yet:

1. Teams with live Stylus programs need to know exactly when each program expires and extend it in time. An expired program stops executing.
2. New builders will need an evidence pack for the activation gate. Screening for known WASM denial of service patterns is triage for auditors, never a claim that a program is safe.

Stylus Guardian starts with the free public scanner and dashboard. Paid layers, only if teams ask, are keepalive alerts and automation plus gate screening packs. The payer is the Stylus team, not the DAO.

## How it works

- Scanner (`src/scan.mjs`) reads `ProgramActivated` and `ProgramLifetimeExtended` events from the ArbWasm precompile at `0x0000000000000000000000000000000000000071` on Arbitrum One through a public RPC, in resumable chunks with a checkpoint file.
- For each program it reads live `programTimeLeft` and `programVersion`, plus chain parameters `stylusVersion`, `expiryDays` and `keepaliveDays`.
- Dashboard (`public/index.html`) is a static page over `public/data.json`: stats, address search, status, expiry date and countdown. No account, no tracking.
- Keepalive: once a program is at least 31 days old, anyone can call `codehashKeepalive` with the data fee to extend it.

Run it:

```bash
node src/scan.mjs
node --test test/scan.test.mjs
```

## Demand test plan

1. Publish the free expiry list.
2. Contact 10 teams on the list through clean doors only: public email or GitHub. No X or Telegram outreach.
3. Success means 3 teams reply asking for keepalive alerts or screening, or 1 team pays. Zero replies means the idea is dead and we stop.

## Sources

- Arbitrum docs, Stylus activation and pause notice: https://docs.arbitrum.io/stylus/concepts/activation
- Arbitrum docs, precompiles: https://docs.arbitrum.io/arbitrum-essentials/precompiles
- Nitro ArbWasm implementation: https://github.com/OffchainLabs/nitro/blob/master/precompiles/ArbWasm.go
