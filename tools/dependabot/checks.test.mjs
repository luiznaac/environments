// Vendored copy marker: salgadinhos dependabot auto-merge checks tests.
//
// Colocated test for the auto-merge check readers (checks.mjs): turn the GitHub rules and status
// rollup payloads into the `requiredChecks` count and the `checksState` the decision consumes.
// Kept separate from `decide-auto-merge.test.mjs` so the aggregation is judged on its own.

import { test } from "node:test";
import assert from "node:assert/strict";
import { countChecks, excludeChecks, requiredChecksFromRules, summarizeRollup } from "./checks.mjs";

test("requiredChecksFromRules sums every required-status-checks context", () => {
  const rules = [
    { type: "pull_request", parameters: { required_approving_review_count: 0 } },
    {
      type: "required_status_checks",
      parameters: { required_status_checks: [{ context: "backend" }, { context: "frontend" }] },
    },
  ];
  assert.equal(requiredChecksFromRules(rules), 2);
});

test("required-status-checks rules across a list are summed", () => {
  assert.equal(
    requiredChecksFromRules([
      { type: "required_status_checks", parameters: { required_status_checks: [{ context: "a" }] } },
      { type: "required_status_checks", parameters: { required_status_checks: [{ context: "b" }] } },
    ]),
    2,
  );
});

test("no required-status-checks rule is zero", () => {
  assert.equal(requiredChecksFromRules([]), 0);
  assert.equal(requiredChecksFromRules(undefined), 0);
  assert.equal(requiredChecksFromRules({ nope: true }), 0);
  assert.equal(requiredChecksFromRules([{ type: "pull_request" }]), 0);
});

test("a malformed required-status-checks rule contributes nothing", () => {
  assert.equal(
    requiredChecksFromRules([{ type: "required_status_checks", parameters: { required_status_checks: "backend" } }]),
    0,
  );
});

test("all completed successful checks summarize as success", () => {
  assert.equal(
    summarizeRollup([
      { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
      { __typename: "StatusContext", state: "SUCCESS" },
    ]),
    "success",
  );
});

test("neutral and skipped conclusions are not failures", () => {
  assert.equal(
    summarizeRollup([
      { __typename: "CheckRun", status: "COMPLETED", conclusion: "NEUTRAL" },
      { __typename: "CheckRun", status: "COMPLETED", conclusion: "SKIPPED" },
    ]),
    "success",
  );
});

test("a failing conclusion summarizes as failure", () => {
  assert.equal(
    summarizeRollup([
      { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
      { __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE" },
    ]),
    "failure",
  );
});

test("a cancelled check summarizes as failure", () => {
  assert.equal(
    summarizeRollup([{ __typename: "CheckRun", status: "COMPLETED", conclusion: "CANCELLED" }]),
    "failure",
  );
});

test("an errored status context summarizes as error", () => {
  assert.equal(
    summarizeRollup([{ __typename: "StatusContext", state: "ERROR" }]),
    "error",
  );
});

test("an in-progress or queued check summarizes as pending", () => {
  assert.equal(summarizeRollup([{ __typename: "CheckRun", status: "IN_PROGRESS", conclusion: null }]), "pending");
  assert.equal(summarizeRollup([{ __typename: "CheckRun", status: "QUEUED", conclusion: null }]), "pending");
  assert.equal(summarizeRollup([{ __typename: "StatusContext", state: "PENDING" }]), "pending");
});

test("an empty rollup is pending, not success", () => {
  assert.equal(summarizeRollup([]), "pending");
});

test("the gh pr view envelope is unwrapped", () => {
  assert.equal(
    summarizeRollup({ statusCheckRollup: [{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" }] }),
    "success",
  );
});

test("a malformed rollup fails closed as error", () => {
  assert.equal(summarizeRollup(undefined), "error");
  assert.equal(summarizeRollup("nope"), "error");
  assert.equal(summarizeRollup([null]), "error");
});

test("an unknown conclusion fails closed as error", () => {
  assert.equal(
    summarizeRollup([{ __typename: "CheckRun", status: "COMPLETED", conclusion: "MYSTERY" }]),
    "error",
  );
});

test("countChecks counts the rollup entries and unwraps the gh envelope", () => {
  assert.equal(countChecks([]), 0);
  assert.equal(countChecks(undefined), 0);
  assert.equal(countChecks("nope"), 0);
  assert.equal(countChecks([{ __typename: "CheckRun" }]), 1);
  assert.equal(
    countChecks({ statusCheckRollup: [{ __typename: "CheckRun" }, { __typename: "StatusContext" }] }),
    2,
  );
});

test("excludeChecks drops the named check by name, context or workflow and keeps the rest", () => {
  const rollup = [
    { __typename: "CheckRun", name: "auto-merge", status: "IN_PROGRESS", conclusion: null },
    { __typename: "CheckRun", name: "backend", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "CheckRun", name: "other", workflowName: "dependabot-auto-merge", status: "COMPLETED" },
    { __typename: "StatusContext", context: "ci", state: "SUCCESS" },
  ];
  assert.deepEqual(excludeChecks(rollup, ["auto-merge", "dependabot-auto-merge"]), [
    { __typename: "CheckRun", name: "backend", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "StatusContext", context: "ci", state: "SUCCESS" },
  ]);
});

test("excludeChecks unwraps the envelope and fails open on an unreadable rollup", () => {
  assert.deepEqual(excludeChecks({ statusCheckRollup: [{ name: "keep" }, { name: "drop" }] }, ["drop"]), [
    { name: "keep" },
  ]);
  assert.equal(excludeChecks(undefined, ["auto-merge"]), null);
  assert.deepEqual(excludeChecks([{ name: "keep" }], []), [{ name: "keep" }]);
});
