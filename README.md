<p align="center"><img src="public/logo.png" width="120" alt="Stylus Guardian logo"></p>

# Stylus Guardian

Public expiry watch for Arbitrum Stylus programs.

Live dashboard: https://pedieth.github.io/stylus-guardian/public/ (data refreshed daily). Method and on-chain proof: [PROOF.md](PROOF.md).

## Thesis

New Stylus activations on Arbitrum One and Nova were paused on 2 October 2026 by the Security Council because hand-crafted WASM could be used for denial of service. Already activated programs keep running until they expire, 365 days after activation or last keepalive. When activation reopens it will be permissioned, with auditor review before the Foundation multisig permits a program.

Live scan on 16 December 2026, Arbitrum One plus Nova: 485 programs. Arbitrum One has 482 programs and 480 unique codehashes; Nova has only 3 programs, all version 2 and off. 419 programs are on Stylus version 2 while both chains run version 3, so needs upgrade means they are not running now. Keepalive cannot save them, and they have no path back until permissioned activation reopens and they pass the review gate. The 66 active version 3 programs cover 64 unique codehashes, and the earliest active expiry is 20 August 2027 UTC, so keepalive for active programs is not urgent yet. Only 1 lifetime extension has ever been recorded on chain: almost nobody calls keepalive.

Programs are not teams, sender census 21 December 2026: the 485 programs were activated by only 82 distinct activation senders, meaning the sender address of each program latest activation transaction. The 66 active programs came from 12 senders, and the two largest senders account for 47 of the 66. The 419 needs upgrade programs came from 73 senders. So the set of teams likely to need review is closer to 73 addresses than 419 programs. A sender is not proof of a team, since one team can use many wallets and one wallet can activate for others, so the dashboard always says activation senders, never teams. Search accepts a sender address and lists every program it activated.

Usage ranking, verified the same day: only 1 of 485 programs emitted any events in the last 30 days (36 events, 36 transactions, program 0x382ede30fc954bf36e0d23f7125ebf9d0f486602 on Arbitrum One, also the earliest active expiry). Only 2 programs hold any ETH, dust amounts. No top program has a verified name on Sourcify. So the top 10 list in data.json is honest but thin: real usage is near zero, which is itself the ecosystem story. A busy program that is dying would be news; right now there is almost no busy program.

Biggest risk: if stylusVersion moves to 4, all 66 active programs become needs upgrade overnight and stop running, exactly like the version 2 programs today. Watch chain parameter changes and Arbitrum forum governance for any version bump.

Keepalive cost on 16 December 2026: median data fee 0.000087 ETH, about 12.3 cents at an ETH price of $1,408 (Coinbase spot, free, no key). The dashboard shows the current figure. At a few cents there is no reason for a team to wait.

Proof, 16 December 2026, full census in PROOF.md: all 416 version 2 programs on Arbitrum One revert ProgramNeedsUpgrade(2, 3) on every direct call, programTimeLeft, programVersion and simulated keepalive, with zero logs emitted by any of them since the version 3 upgrade at block 496578581 on 20 August 2026. The honest correction matters: 120 had already expired before the upgrade, 85 would have expired by today anyway, and only 211 would still be inside their expiry window now. The 419 needs upgrade count above is these 416 on Arbitrum One plus 3 on Nova. In the 30 days before the upgrade only 6 of the 416 emitted any logs. Most look like tests or abandoned deployments, not live products.

## Is my program affected?

Paste a program address, or the address that activated your programs, into the checker at the top of the dashboard. It answers from the latest scan: running or off, program and chain Stylus version, expiry date in UTC with live days left, the keepalive command for live programs, and for version 2 or expired programs the path back under the Stylus Activation Contract AIP (submit to activations@arbitrum.foundation, auditor rebuilds with cargo stylus and matches your codehash, Foundation activation signature, activate through the Stylus Activation Contract), with the last activation data fee as a cost guide. Every answer ends with the cast command to verify it yourself.

- Share a verdict: `https://pedieth.github.io/stylus-guardian/public/#<address>` opens the dashboard with that answer.
- For bots and CI: `https://pedieth.github.io/stylus-guardian/public/api/v1/program/<address>.json` (lowercase address). It has `affected`, `running`, `status`, `programVersion`, `chainStylusVersion`, `expiresAt` (UTC, rounded to the hour), `reactivation` steps or the `keepalive` call, and the `verify` command, one result per chain. A 404 means the address is not a Stylus program on Arbitrum One or Nova. Files are rebuilt by the daily scan and only change when a verdict changes.

```bash
curl -s https://pedieth.github.io/stylus-guardian/public/api/v1/program/0x382ede30fc954bf36e0d23f7125ebf9d0f486602.json | jq '.affected, .results[0].expiresAt'
```

## How it works

- Scanner (`src/scan.mjs`) reads `ProgramActivated` and `ProgramLifetimeExtended` events from the ArbWasm precompile at `0x0000000000000000000000000000000000000071` on Arbitrum One and Nova through public RPCs, in resumable chunks with per-chain checkpoint files. Nova official RPC caps log search at 2000 blocks, so Nova uses a public RPC with a 50000 block range.
- For each program it reads live `programTimeLeft` and `programVersion`, plus chain parameters `stylusVersion`, `expiryDays` and `keepaliveDays`.
- Current keepalive fee: for each live codehash the scan simulates `codehashKeepalive` with zero value (read only, no transaction), which reverts with `ProgramInsufficientValue(0, fee)`, and publishes that exact fee as `keepaliveFeeWei`. The fee follows the chain data pricer, so it drifts from the last activation fee; the keepalive commands on the dashboard and in the program API send this fee plus about 20 percent, rounded up, and the precompile refunds the excess. Status comes from the ArbWasm error selector in the revert data, with the decoded message only as a fallback.
- Activation sender: the sender of each program latest activation transaction, fetched once per transaction hash in batches of five and cached in the checkpoint files, so the daily scan makes no extra RPC calls while activations are paused. A failed lookup stays unknown in the data and retries next run; it never blocks the expiry scan and is never guessed. Sender counts per status are published as `senders` in data.json.
- Usage: events emitted by each program in the last 30 days plus ETH balance held, ranked in the Most used view and as top10 per chain in data.json. Caller contracts are not visible in public logs and Arbiscan API needs a key now, so events and balance are the honest free signals. Verified names come from Sourcify, free and no key, checked for the top 50 per chain.
- Alerts without an account: the Calendar and RSS buttons in each row generate that program .ics calendar file and .rss feed in the browser from data.json, so new programs work automatically after each scan.
- Dashboard (`public/index.html`) is a static page over `public/data.json`: version risk banner, stats, keepalive cost in cents, last updated time, address or codehash search, program, codehash group and most used views, chain, events, balance, UTC expiry and alert links. No account, no tracking.
- Keepalive button per live program: connects the visitor wallet, switches to the right chain, simulates codehashKeepalive to read the exact fee from the ProgramInsufficientValue revert, then sends with a 20 percent buffer. The precompile refunds any excess in the same transaction. Every row also shows the cast command to verify programTimeLeft, and for live programs the cast send keepalive command, so the dashboard never has to be trusted.
- Proof (`src/proof.mjs`, report in PROOF.md; running it writes the raw evidence to `data/proof.json`, which is not committed): full census of all Arbitrum One programs, direct calls, ArbWasm views, simulated keepalive, codehash match, log scan before and after the version 3 upgrade block, and before/after archive calls. Read only, public RPC, no keys.
- Auto update: `.github/workflows/daily-scan.yml` runs the scanner and its tests every day at 05:17 UTC. The data commit goes to a `bot/daily-scan` branch, the full CI is dispatched on it, and only a commit whose CI passed is fast-forwarded to `main` (the dispatched run relays its result as `test` and `lint-security` commit statuses, because GitHub does not count dispatched check runs toward required checks), which GitHub Pages then serves. The dashboard shows a stale data banner if the data is more than 48 hours old.
- Robust daily scan: every RPC call retries with exponential backoff across fallback public endpoints per chain, log queries halve their block range when an endpoint refuses a wide one, and batches are resent in smaller slices to endpoints that cap batch size (the free drpc plan allows 3 calls per batch). A sanity gate (`src/validate.mjs`) checks schema, that headline counts match the program list, that the program count is in range and never falls (activations are append only), that the block height and checkpoints never go backwards, and that unknown statuses stay under 10 percent. The scanner refuses to write data that fails it, and the workflow runs it again against the last committed data before committing, so a failed run fails loudly and never publishes empty or partial data.
- CI (`.github/workflows/ci.yml`) runs on every pull request, every push to main and every daily data commit, and its two jobs are the required checks for `main`. `test`: unit, regression, proof and robustness tests, the data gate on committed data, and the browser smoke test with axe accessibility checks, mobile widths 320 to 390 px, root redirect and a no console errors check. `lint-security`: ESLint (scanner, verdict module, the dashboard's inline scripts, tests), `npm audit`, `npm audit signatures`, actionlint, zizmor (workflow security), gitleaks (secrets in code and full history) and an offline link and anchor check with lychee. All actions are pinned to commit SHAs; Dependabot proposes weekly updates for actions and the dev tools.
- CodeQL (`.github/workflows/codeql.yml`) analyses the JavaScript and the workflows on every pull request and weekly.
- Weekly live check (`.github/workflows/live-check.yml`, `npm run live`): the live site and API files, data freshness (fails if the daily scan stopped publishing), the gate on published data, sampled expiries against `programTimeLeft` on chain, needs upgrade programs still reverting, the published keepalive value simulated with `eth_call` and a balance state override so no ETH is spent, the dashboard rendered in Chromium with no console errors, every external link, and `npm audit` against current advisories. Chain changes that are news rather than bugs (a Stylus version bump, ArbOS 70 deactivation) are reported as warnings.
- Deactivation: from ArbOS 70 an authorized deactivator can remove a codehash (`DeactivateCodehash`), after which ArbWasm answers `ProgramNotActivated`. Those programs are published as `deactivated` (affected, off, keepalive cannot help) rather than unknown.
- Keepalive: once a program is at least 31 days old, anyone can call `codehashKeepalive` with the data fee to extend it. It only helps programs on the current Stylus version.

Run it:

```bash
node src/scan.mjs
node src/proof.mjs
node --test test/*.test.mjs
node src/validate.mjs public/data.json
```

Browser smoke and accessibility test for the dashboard (fixture data, no network):

```bash
npm ci && npx playwright install chromium
npm run smoke
npm run lint
npm run live   # read only checks against the live site and Arbitrum RPC
```

## Sources

- Arbitrum docs, Stylus activation and pause notice: https://docs.arbitrum.io/stylus/concepts/activation
- Arbitrum docs, precompiles: https://docs.arbitrum.io/arbitrum-essentials/precompiles
- Nitro ArbWasm implementation: https://github.com/OffchainLabs/nitro/blob/master/precompiles/ArbWasm.go
- Nitro programs logic, getActiveProgram and CallProgram: https://github.com/OffchainLabs/nitro/blob/master/arbos/programs/programs.go
- Stylus activation pause notice: https://docs.arbitrum.io/notices/stylus-activation-pause-notice
- Stylus Activation Contract proposal: https://forum.arbitrum.foundation/t/constitutional-aip-stylus-activation-contract/31605
- Arbitrum Security Program: https://forum.arbitrum.foundation/t/arbitrum-security-program/31207
- Stylus Manager grant final report, the funded owner tool Guardian complements: https://forum.arbitrum.foundation/t/stylus-manager-final-report-grant-completion/31524
