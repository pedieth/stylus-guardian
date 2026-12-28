// Regression tests for the CI and publishing pipeline. Each guards a
// failure that happened or would break silently.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const wf = (name) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
const ci = wf("ci.yml"), daily = wf("daily-scan.yml"), live = wf("live-check.yml");

// main requires "test" and "lint-security". Check runs from a
// dispatched run do not count, so on 28 Dec 2026 the daily data push
// was rejected with GH013. The dispatched run must relay its result
// as commit statuses, and only after both jobs passed.
test("dispatched CI relays required checks as commit statuses after both jobs pass", () => {
  assert.match(ci, /^\s{2}test:/m);
  assert.match(ci, /^\s{2}lint-security:/m);
  const job = ci.slice(ci.indexOf("dispatch-status:"));
  assert.match(job, /if: github\.event_name == 'workflow_dispatch'/);
  assert.match(job, /needs: \[test, lint-security\]/);
  assert.match(job, /statuses: write/);
  assert.match(job, /for ctx in test lint-security/);
  assert.match(job, /state=success/);
});

test("daily scan publishes to main only a commit whose dispatched CI passed", () => {
  const watch = daily.indexOf("gh run watch");
  const pushMain = daily.indexOf('refs/heads/main"');
  assert.ok(watch > 0 && pushMain > watch, "push to main must come after waiting for CI");
  assert.match(daily, /gh run watch "\$run_id" .*--exit-status/);
  assert.match(daily, /gh workflow run ci\.yml .*--ref bot\/daily-scan/);
  assert.match(daily, /select\(\.headSha == \\"\$sha\\"\)/, "must wait for the run on this exact commit");
  assert.match(daily, /set -euo pipefail/);
});

test("every action is pinned to a full commit SHA", () => {
  for (const name of readdirSync(new URL("../.github/workflows/", import.meta.url))) {
    for (const [, ref] of wf(name).matchAll(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/gm)) {
      assert.match(ref, /@[0-9a-f]{40}$/, `${name}: ${ref} is not pinned to a SHA`);
    }
  }
});

test("CI runs on pull requests and the quality gates stay in place", () => {
  assert.match(ci, /pull_request:/);
  for (const step of ["npm test", "npm run smoke", "npm run lint", "npm audit --audit-level", "actionlint", "zizmor", "gitleaks", "lychee-action"]) {
    assert.ok(ci.includes(step), `CI lost: ${step}`);
  }
  assert.ok(!/continue-on-error:\s*true/.test(ci), "CI failures must not be swallowed");
});

test("weekly live check stays scheduled", () => {
  assert.match(live, /schedule:\s*\n\s*- cron:/);
  assert.match(live, /npm run live/);
});
