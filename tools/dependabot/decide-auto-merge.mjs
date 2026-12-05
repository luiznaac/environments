#!/usr/bin/env node
// Vendored copy marker: salgadinhos dependabot auto-merge decision.
//
// The Dependabot auto-merge policy (iac#577): a pure decision over the metadata
// `dependabot/fetch-metadata` reports plus the repository's check state. Patch, minor and
// dev-dependency updates merge on green required checks; a major, a security update, unknown
// metadata, a failing check, a check-read error and zero required checks hold. A repository with
// no branch rules (a private repo on the free plan) has no required-check list to read, so the
// workflow runs this in fallback mode: the rollup's own checks become the gate and a pending or
// absent rollup holds until it settles green (`--fallback`). It imports only
// Node builtins so the vendored copy runs standalone; the check readers are `checks.mjs` and the
// tests are the sibling `decide-auto-merge.test.mjs` and `checks.test.mjs`.
//
// CLI (the workflow calls this; it prints `decision=` / `reason=` lines for GITHUB_OUTPUT):
//   node tools/dependabot/decide-auto-merge.mjs \
//     --update-type <type> --dependency-type <type> --dependency-group <name> \
//     [--required-checks <n> | --rules-file <path> | --fallback] \
//     [--checks-state <state> | --rollup-file <path>] [--json]
//   node tools/dependabot/decide-auto-merge.mjs --state-only --rollup-file <path>

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { countChecks, excludeChecks, requiredChecksFromRules, summarizeRollup } from "./checks.mjs";

function isEntryPoint() {
  return process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
}

export const MERGE = "merge";
export const HOLD = "hold";

const UPDATE_TYPES = new Set([
  "version-update:semver-patch",
  "version-update:semver-minor",
  "version-update:semver-major",
]);

const DEPENDENCY_TYPES = new Set(["direct:production", "direct:development", "indirect"]);

export const SECURITY_GROUP = "security-updates";

// The family groups every security update as `security-updates` (#576), so the group name is the
// security signal without needing a token that can read Dependabot alerts. A non-empty group is a
// known version update; an empty group on a non-major update cannot be classified and holds.
export function classifySecurity({ dependencyGroup, updateType } = {}) {
  if (typeof dependencyGroup !== "string") return "unknown";
  if (dependencyGroup === SECURITY_GROUP) return true;
  if (dependencyGroup !== "") return false;
  if (updateType === "version-update:semver-major") return false;
  return "unknown";
}

function decide(decision, reason) {
  return { decision, reason };
}

export function decideAutoMerge(meta = {}) {
  const { updateType, dependencyType, isSecurity, checksState, requiredChecks, requireGreen } = meta ?? {};

  // Metadata that cannot be classified holds: a boolean security flag, a known update type and a
  // known dependency type are all required before the safe classes are considered.
  if (typeof isSecurity !== "boolean") return decide(HOLD, "unknown metadata");
  if (isSecurity) return decide(HOLD, "security update");
  if (!UPDATE_TYPES.has(updateType)) return decide(HOLD, "unknown metadata");
  if (!DEPENDENCY_TYPES.has(dependencyType)) return decide(HOLD, "unknown metadata");
  if (!Number.isInteger(requiredChecks)) return decide(HOLD, "unknown metadata");
  if (requiredChecks < 1) return decide(HOLD, "no required status checks");

  // A check error is a read failure; a failure is red CI. Pending is safe when the repository has
  // required checks, because `gh pr merge --auto` only merges once they pass. Without branch
  // rules there is nothing for auto-merge to wait on, so the fallback sets `requireGreen`: the
  // caller waits for the rollup itself and only a settled green state may merge.
  if (checksState === "error") return decide(HOLD, "check error");
  if (checksState === "failure") return decide(HOLD, "checks failing");
  if (checksState !== "success" && checksState !== "pending") return decide(HOLD, "check state unknown");
  if (checksState === "pending" && requireGreen) return decide(HOLD, "checks pending");

  if (updateType === "version-update:semver-major") return decide(HOLD, "major update");
  if (updateType === "version-update:semver-patch") return decide(MERGE, "patch update");
  return decide(MERGE, "minor update");
}

const USAGE = [
  "usage: node tools/dependabot/decide-auto-merge.mjs [flags]",
  "",
  "  --update-type <type>      fetch-metadata update-type (version-update:semver-*)",
  "  --dependency-type <type>  fetch-metadata dependency-type (direct:production, direct:development, indirect)",
  "  --dependency-group <name> fetch-metadata dependency-group; security-updates is a security update",
  "  --security <true|false>   the security flag directly, instead of --dependency-group",
  "  --required-checks <n>     the repository's required status-check count",
  "  --rules-file <path>       the rulesets API JSON, read for --required-checks",
  "  --checks-state <state>    success | pending | failure | error",
  "  --rollup-file <path>      the gh pr view --json statusCheckRollup output",
  "  --fallback                no branch rules: count the rollup's checks as required and require green",
  "  --state-only              print checks=<state> for the rollup, then exit",
  "  --ignore-check <name>     drop a check (name, context or workflow) before summarizing; repeatable",
  "  --json                    print one JSON object instead of key=value lines",
  "  --help                    show this help",
].join("\n");

export function parseArgs(argv = []) {
  const args = {
    updateType: undefined,
    dependencyType: undefined,
    dependencyGroup: undefined,
    security: undefined,
    checksState: undefined,
    requiredChecks: undefined,
    rulesFile: undefined,
    rollupFile: undefined,
    fallback: false,
    stateOnly: false,
    ignoreChecks: [],
    json: false,
    help: false,
  };
  const valueFlags = {
    "--update-type": "updateType",
    "--dependency-type": "dependencyType",
    "--dependency-group": "dependencyGroup",
    "--security": "security",
    "--checks-state": "checksState",
    "--required-checks": "requiredChecks",
    "--rules-file": "rulesFile",
    "--rollup-file": "rollupFile",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--json") {
      args.json = true;
    } else if (flag === "--fallback") {
      args.fallback = true;
    } else if (flag === "--state-only") {
      args.stateOnly = true;
    } else if (flag === "--ignore-check") {
      index += 1;
      if (index >= argv.length) throw new Error("--ignore-check needs a value");
      args.ignoreChecks.push(argv[index]);
    } else if (flag === "--help" || flag === "-h") {
      args.help = true;
    } else if (Object.hasOwn(valueFlags, flag)) {
      index += 1;
      if (index >= argv.length) throw new Error(`${flag} needs a value`);
      const key = valueFlags[flag];
      args[key] = key === "requiredChecks" ? Number(argv[index]) : argv[index];
    } else {
      throw new Error(`unknown argument: ${flag}`);
    }
  }
  return args;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    console.error(USAGE);
    return 2;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }

  const readRollup = (path) => excludeChecks(readJson(path), args.ignoreChecks);

  // The fallback wait loop reads the rollup's state without needing the metadata.
  if (args.stateOnly) {
    if (args.rollupFile === undefined) {
      console.log("checks=error");
      return 0;
    }
    try {
      console.log(`checks=${summarizeRollup(readRollup(args.rollupFile))}`);
    } catch {
      console.log("checks=error");
    }
    return 0;
  }

  let isSecurity;
  if (args.security === "true") {
    isSecurity = true;
  } else if (args.security === "false") {
    isSecurity = false;
  } else if (args.security !== undefined) {
    isSecurity = args.security;
  } else if (args.dependencyGroup !== undefined) {
    isSecurity = classifySecurity({ dependencyGroup: args.dependencyGroup, updateType: args.updateType });
  }

  let requiredChecks = args.requiredChecks;
  if (args.fallback) {
    // No branch rules: every check the pull request actually ran is the gate, so the rollup's
    // own count is the required count and zero checks holds.
    if (args.rollupFile !== undefined) {
      try {
        requiredChecks = countChecks(readRollup(args.rollupFile));
      } catch {
        requiredChecks = undefined;
      }
    }
  } else if (args.rulesFile !== undefined) {
    try {
      requiredChecks = requiredChecksFromRules(readJson(args.rulesFile));
    } catch {
      requiredChecks = undefined;
    }
  }

  let checksState = args.checksState;
  if (args.rollupFile !== undefined) {
    try {
      checksState = summarizeRollup(readRollup(args.rollupFile));
    } catch {
      checksState = "error";
    }
  } else if (checksState === undefined) {
    checksState = "error";
  }

  const { decision, reason } = decideAutoMerge({
    updateType: args.updateType,
    dependencyType: args.dependencyType,
    isSecurity,
    checksState,
    requiredChecks,
    requireGreen: args.fallback,
  });

  if (args.json) {
    console.log(JSON.stringify({ decision, reason }));
  } else {
    console.log(`decision=${decision}`);
    console.log(`reason=${reason}`);
  }
  return 0;
}

if (isEntryPoint()) {
  process.exit(main());
}
