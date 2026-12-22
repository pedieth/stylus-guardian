<p align="center"><img src="public/logo.png" width="120" alt="Stylus Guardian logo"></p>

# Stylus Guardian

Public expiry watch for Arbitrum Stylus programs.

Live dashboard: https://pedieth.github.io/stylus-guardian/public/ (data refreshed daily). Method and on-chain proof: [PROOF.md](PROOF.md).

## Thesis

New Stylus activations on Arbitrum One and Nova were paused on 2 October 2026 by the Security Council because hand-crafted WASM could be used for denial of service. Already activated programs keep running until they expire, 365 days after activation or last keepalive. When activation reopens it will be permissioned, with auditor review before the Foundation multisig permits a program.

Live scan on 16 December 2026, Arbitrum One plus Nova: 485 programs. Arbitrum One has 482 programs and 480 unique codehashes; Nova has only 3 programs, all version 2 and off. 419 programs are on Stylus version 2 while both chains run version 3, so needs upgrade means they are not running now. Keepalive cannot save them, and they have no path back until permissioned activation reopens and they pass the review gate. The 66 active version 3 programs cover 64 unique codehashes, and the earliest active expiry is 20 August 2027 UTC, so keepalive for active programs is not urgent yet. Only 1 lifetime extension has ever been recorded on chain: almost nobody calls keepalive.

Programs are not teams, sender census 21 December 2026: the 485 programs were activated by only 82 distinct activation senders, meaning the sender address of each program latest activation transaction. The 66 active programs came from 12 senders, and the two largest senders account for 47 of the 66. The 419 needs upgrade programs came from 73 senders. So the screening and outreach list is 73 addresses, not 419 programs. A sender is not proof of a team, since one team can use many wallets and one wallet can activate for others, so the dashboard always says activation senders, never teams. Search accepts a sender address and lists every program it activated.

Usage ranking, verified the same day: only 1 of 485 programs emitted any events in the last 30 days (36 events, 36 transactions, program 0x382ede30fc954bf36e0d23f7125ebf9d0f486602 on Arbitrum One, also the earliest active expiry). Only 2 programs hold any ETH, dust amounts. No top program has a verified name on Sourcify. So the top 10 list in data.json is honest but thin: real usage is near zero, which is itself the ecosystem story. A busy program that is dying would be news; right now there is almost no busy program.

Biggest risk: if stylusVersion moves to 4, all 66 active programs become needs upgrade overnight and stop running, exactly like the version 2 programs today. Watch chain parameter changes and Arbitrum forum governance for any version bump.

Keepalive cost on 16 December 2026: median data fee 0.000087 ETH, about 12.3 cents at an ETH price of $1,408 (Coinbase spot, free, no key). The dashboard shows the current figure. At a few cents there is no reason for a team to wait.

Proof, 16 December 2026, full census in PROOF.md: all 416 version 2 programs on Arbitrum One revert ProgramNeedsUpgrade(2, 3) on every direct call, programTimeLeft, programVersion and simulated keepalive, with zero logs emitted by any of them since the version 3 upgrade at block 496578581 on 20 August 2026. The honest correction matters: 120 had already expired before the upgrade, 85 would have expired by today anyway, and only 211 would still be inside their expiry window now. The 419 needs upgrade count above is these 416 on Arbitrum One plus 3 on Nova. In the 30 days before the upgrade only 6 of the 416 emitted any logs. Most look like tests or abandoned deployments, not live products.

## Who pays, rethought

With 66 live programs and near zero usage, team subscription revenue is too thin to be the plan. The two realistic payers are different:

1. Public goods funding from the Arbitrum ecosystem. A free, open, verifiable census of Stylus program health is ecosystem infrastructure: it tells the DAO, the Foundation and every team exactly what is alive, what is off, and what expires next, with cast commands so nobody has to trust the dashboard. Note the honest constraint: the D.A.O. Grant Program closed in March 2026 and no general builder grant is open right now, so this is a when-it-reopens or forum-proposal path, not money today. A Stylus Manager grant already funded caching, activation and tracking for contract owners, so Guardian must not rebuild that. The gap it leaves is the public, independent, all-programs view plus version and gate readiness, which an owner tool does not publish.
2. Auditors at the activation gate. When permissioned activation reopens, Arbitrum Security Program auditors must run limited audits on each program, checking standard toolchain builds and hand-crafted WASM denial of service risk. A screening evidence pack that pre-checks known WASM denial of service patterns, codehash and source matching, and expiry state saves auditor time on every submission. Screening is triage for auditors, never a claim that a program is safe, and the auditor still decides.

Teams still matter as users, not as the revenue base: the Keepalive button in the dashboard lets anyone, including a project's users, pay the few-cent fee to extend a live program, with no backend. Version 2 rows show the cast verification command only, because keepalive cannot help them.

## How it works

- Scanner (`src/scan.mjs`) reads `ProgramActivated` and `ProgramLifetimeExtended` events from the ArbWasm precompile at `0x0000000000000000000000000000000000000071` on Arbitrum One and Nova through public RPCs, in resumable chunks with per-chain checkpoint files. Nova official RPC caps log search at 2000 blocks, so Nova uses a public RPC with a 50000 block range.
- For each program it reads live `programTimeLeft` and `programVersion`, plus chain parameters `stylusVersion`, `expiryDays` and `keepaliveDays`.
- Activation sender: the sender of each program latest activation transaction, fetched once per transaction hash in batches of five and cached in the checkpoint files, so the daily scan makes no extra RPC calls while activations are paused. A failed lookup stays unknown in the data and retries next run; it never blocks the expiry scan and is never guessed. Sender counts per status are published as `senders` in data.json.
- Usage: events emitted by each program in the last 30 days plus ETH balance held, ranked in the Most used view and as top10 per chain in data.json. Caller contracts are not visible in public logs and Arbiscan API needs a key now, so events and balance are the honest free signals. Verified names come from Sourcify, free and no key, checked for the top 50 per chain.
- Alerts without an account: the Calendar and RSS buttons in each row generate that program .ics calendar file and .rss feed in the browser from data.json, so new programs work automatically after each scan. The scanner also writes static copies to `public/alerts/` for direct links.
- Dashboard (`public/index.html`) is a static page over `public/data.json`: version risk banner, stats, keepalive cost in cents, last updated time, address or codehash search, program, codehash group and most used views, chain, events, balance, UTC expiry and alert links. No account, no tracking.
- Keepalive button per live program: connects the visitor wallet, switches to the right chain, simulates codehashKeepalive to read the exact fee from the ProgramInsufficientValue revert, then sends with a 20 percent buffer. The precompile refunds any excess in the same transaction. Every row also shows the cast command to verify programTimeLeft, and for live programs the cast send keepalive command, so the dashboard never has to be trusted.
- Proof (`src/proof.mjs`, report in PROOF.md; running it writes the raw evidence to `data/proof.json`, which is not committed): full census of all Arbitrum One programs, direct calls, ArbWasm views, simulated keepalive, codehash match, log scan before and after the version 3 upgrade block, and before/after archive calls. Read only, public RPC, no keys.
- Auto update: `.github/workflows/daily-scan.yml` runs the scanner and its tests every day at 05:17 UTC and commits fresh data, which GitHub Pages then serves. The dashboard shows a stale data banner if the data is more than 48 hours old.
- Keepalive: once a program is at least 31 days old, anyone can call `codehashKeepalive` with the data fee to extend it. It only helps programs on the current Stylus version.

Run it:

```bash
node src/scan.mjs
node src/proof.mjs
node --test test/scan.test.mjs test/proof.test.mjs
```

Browser smoke and accessibility test for the dashboard (fixture data, no network):

```bash
npm i --no-save playwright axe-core && npx playwright install chromium
node test/smoke.mjs
```

## Demand test plan

1. Publish the free expiry list with the version 2 explanation, codehash grouping and the PROOF.md census. The data report is the credibility asset for both payer paths.
2. Teams: contact 10 through clean doors only, public email or GitHub. Start with the one program with real usage, then version 2 teams that were alive at the upgrade. No X or Telegram outreach. A stylusVersion bump announcement is the best contact trigger.
3. Auditors: offer the screening evidence pack to Arbitrum Security Program firms through their public contact doors, framed as pre-audit triage that saves review time when the gate reopens. Success means 2 firms reply asking for a sample pack, or 1 firm agrees to trial it on a submission.
4. Public goods: when a general Arbitrum grant program reopens, or through a forum proposal if the census gains traction, apply with the live dashboard, the proof report and download counts as usage evidence. Do not apply to closed programs.
5. Overall success means any one payer path produces a reply that asks for more, a trial, or payment. Zero replies may mean timing, since the earliest active expiry is 20 August 2027 and the activation gate is still closed, so retest closer to reopening before calling the idea dead.

## Sources

- Arbitrum docs, Stylus activation and pause notice: https://docs.arbitrum.io/stylus/concepts/activation
- Arbitrum docs, precompiles: https://docs.arbitrum.io/arbitrum-essentials/precompiles
- Nitro ArbWasm implementation: https://github.com/OffchainLabs/nitro/blob/master/precompiles/ArbWasm.go
- Nitro programs logic, getActiveProgram and CallProgram: https://github.com/OffchainLabs/nitro/blob/master/arbos/programs/programs.go
- Stylus activation pause notice: https://docs.arbitrum.io/notices/stylus-activation-pause-notice
- Stylus Activation Contract proposal: https://forum.arbitrum.foundation/t/constitutional-aip-stylus-activation-contract/31605
- Arbitrum Security Program: https://forum.arbitrum.foundation/t/arbitrum-security-program/31207
- Stylus Manager grant final report, the funded owner tool Guardian complements: https://forum.arbitrum.foundation/t/stylus-manager-final-report-grant-completion/31524
