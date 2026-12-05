// Vendored copy marker: salgadinhos dependabot auto-merge checks.
//
// Reads the two GitHub payloads the auto-merge workflow needs and turns them into the decision
// inputs, so the policy module stays pure and the workflow stays thin. `requiredChecksFromRules`
// counts the contexts a branch's active rules require (the rulesets API, readable without
// administration); `summarizeRollup` collapses `gh pr view --json statusCheckRollup` into one of
// `success`, `pending`, `failure` or `error`. Anything it cannot read fails closed as `error`.
// The decision itself is `decide-auto-merge.mjs`.

const FAILURE_CONCLUSIONS = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);
const SUCCESS_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);
const PENDING_STATUSES = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);

export function requiredChecksFromRules(input) {
  const rules = Array.isArray(input) ? input : [];
  let count = 0;
  for (const rule of rules) {
    if (!rule || rule.type !== "required_status_checks") continue;
    const checks = rule.parameters?.required_status_checks;
    if (Array.isArray(checks)) count += checks.length;
  }
  return count;
}

function rollupOf(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === "object" && Array.isArray(input.statusCheckRollup)) return input.statusCheckRollup;
  return null;
}

// The number of checks the rollup reports. The fallback path treats every check a pull request
// actually ran as required, so zero checks must stay zero and hold rather than merge.
export function countChecks(input) {
  const rollup = rollupOf(input);
  return rollup ? rollup.length : 0;
}

// Drop the named checks before summarizing. The auto-merge job runs on `pull_request_target` and
// its own check run sits on the pull request, so without this the wait loop would see itself as
// forever in progress. A CheckRun matches by `name` or `workflowName`, a StatusContext by
// `context`; an unreadable rollup stays unreadable (null) so the caller still fails closed.
export function excludeChecks(input, names) {
  const rollup = rollupOf(input);
  if (!rollup) return null;
  const ignored = new Set(Array.isArray(names) ? names : []);
  if (ignored.size === 0) return rollup;
  return rollup.filter((check) => {
    if (!check || typeof check !== "object") return true;
    return ![check.name, check.context, check.workflowName].some((value) => ignored.has(value));
  });
}

export function summarizeRollup(input) {
  const rollup = rollupOf(input);
  if (!rollup) return "error";
  if (rollup.length === 0) return "pending";
  let pending = false;
  for (const check of rollup) {
    if (!check || typeof check !== "object") return "error";
    if (check.__typename === "StatusContext") {
      const state = String(check.state ?? "").toLowerCase();
      if (state === "error") return "error";
      if (state === "failure") return "failure";
      if (state === "pending" || state === "expected" || state === "") pending = true;
      continue;
    }
    const status = String(check.status ?? "").toLowerCase();
    const conclusion = String(check.conclusion ?? "").toLowerCase();
    if (FAILURE_CONCLUSIONS.has(conclusion)) return "failure";
    if (SUCCESS_CONCLUSIONS.has(conclusion)) continue;
    if (conclusion === "" && (status === "" || PENDING_STATUSES.has(status))) {
      pending = true;
      continue;
    }
    return "error";
  }
  return pending ? "pending" : "success";
}
