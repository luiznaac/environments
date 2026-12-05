// Vendored copy marker: salgadinhos dependabot auto-merge decision tests.
//
// Colocated test for the Dependabot auto-merge decision (decide-auto-merge.mjs): the pure policy
// that turns fetch-metadata plus the repository's check state into a merge/hold decision with a
// reason, and the thin CLI the workflow runs. Check aggregation lives in `checks.test.mjs`; the
// policy is iac#577.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifySecurity, decideAutoMerge, main, parseArgs } from "./decide-auto-merge.mjs";

function meta(overrides = {}) {
  return {
    updateType: "version-update:semver-patch",
    dependencyType: "direct:production",
    isSecurity: false,
    checksState: "success",
    requiredChecks: 1,
    ...overrides,
  };
}

function capture(run) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    run();
  } finally {
    console.log = original;
  }
  return lines;
}

test("a production patch update merges", () => {
  assert.deepEqual(decideAutoMerge(meta()), { decision: "merge", reason: "patch update" });
});

test("a production minor update merges", () => {
  assert.deepEqual(decideAutoMerge(meta({ updateType: "version-update:semver-minor" })), {
    decision: "merge",
    reason: "minor update",
  });
});

test("a dev-dependency patch update merges", () => {
  assert.equal(decideAutoMerge(meta({ dependencyType: "direct:development" })).decision, "merge");
});

test("a dev-dependency minor update merges", () => {
  assert.equal(
    decideAutoMerge(meta({ dependencyType: "direct:development", updateType: "version-update:semver-minor" }))
      .decision,
    "merge",
  );
});

test("an indirect patch update merges", () => {
  assert.equal(decideAutoMerge(meta({ dependencyType: "indirect" })).decision, "merge");
});

test("a major update is held", () => {
  assert.deepEqual(decideAutoMerge(meta({ updateType: "version-update:semver-major" })), {
    decision: "hold",
    reason: "major update",
  });
});

test("a major dev-dependency update is held", () => {
  assert.equal(
    decideAutoMerge(meta({ dependencyType: "direct:development", updateType: "version-update:semver-major" }))
      .decision,
    "hold",
  );
});

test("a security update is held even when patch and green", () => {
  assert.deepEqual(decideAutoMerge(meta({ isSecurity: true })), {
    decision: "hold",
    reason: "security update",
  });
});

test("an unresolved security classification holds", () => {
  assert.equal(decideAutoMerge(meta({ isSecurity: "unknown" })).decision, "hold");
  assert.equal(decideAutoMerge(meta({ isSecurity: undefined })).decision, "hold");
});

test("classifySecurity reads the family security group", () => {
  assert.equal(classifySecurity({ dependencyGroup: "security-updates" }), true);
  assert.equal(classifySecurity({ dependencyGroup: "non-major" }), false);
  assert.equal(classifySecurity({ dependencyGroup: "dev" }), false);
});

test("classifySecurity fails closed on an ungrouped non-major update", () => {
  assert.equal(classifySecurity({ dependencyGroup: "" }), "unknown");
  assert.equal(classifySecurity({ dependencyGroup: undefined }), "unknown");
  assert.equal(classifySecurity({ dependencyGroup: "", updateType: "version-update:semver-patch" }), "unknown");
});

test("classifySecurity lets an ungrouped major through to the major hold", () => {
  assert.equal(classifySecurity({ dependencyGroup: "", updateType: "version-update:semver-major" }), false);
});

test("unknown update metadata holds", () => {
  assert.equal(decideAutoMerge(meta({ updateType: "version-update:semver-unknown" })).decision, "hold");
  assert.equal(decideAutoMerge(meta({ updateType: undefined })).decision, "hold");
  assert.equal(decideAutoMerge(meta({ dependencyType: "direct:peer" })).decision, "hold");
  assert.equal(decideAutoMerge(meta({ dependencyType: undefined })).decision, "hold");
});

test("a failing check holds", () => {
  assert.deepEqual(decideAutoMerge(meta({ checksState: "failure" })), {
    decision: "hold",
    reason: "checks failing",
  });
});

test("a check read error holds", () => {
  assert.deepEqual(decideAutoMerge(meta({ checksState: "error" })), {
    decision: "hold",
    reason: "check error",
  });
});

test("an unknown check state holds", () => {
  assert.equal(decideAutoMerge(meta({ checksState: "weird" })).decision, "hold");
  assert.equal(decideAutoMerge(meta({ checksState: undefined })).decision, "hold");
});

test("pending checks merge, because auto-merge waits for green", () => {
  assert.equal(decideAutoMerge(meta({ checksState: "pending" })).decision, "merge");
});

test("require-green holds a pending check instead of merging", () => {
  assert.deepEqual(decideAutoMerge(meta({ checksState: "pending", requireGreen: true })), {
    decision: "hold",
    reason: "checks pending",
  });
});

test("require-green still merges a green update", () => {
  assert.equal(decideAutoMerge(meta({ checksState: "success", requireGreen: true })).decision, "merge");
});

test("zero required checks holds", () => {
  assert.deepEqual(decideAutoMerge(meta({ requiredChecks: 0 })), {
    decision: "hold",
    reason: "no required status checks",
  });
});

test("a missing or non-integer required-checks count holds", () => {
  assert.equal(decideAutoMerge(meta({ requiredChecks: undefined })).decision, "hold");
  assert.equal(decideAutoMerge(meta({ requiredChecks: Number.NaN })).decision, "hold");
});

test("parseArgs reads every flag", () => {
  assert.deepEqual(
    parseArgs([
      "--update-type",
      "version-update:semver-patch",
      "--dependency-type",
      "direct:development",
      "--security",
      "false",
      "--checks-state",
      "success",
      "--required-checks",
      "2",
      "--json",
    ]),
    {
      updateType: "version-update:semver-patch",
      dependencyType: "direct:development",
      dependencyGroup: undefined,
      security: "false",
      checksState: "success",
      requiredChecks: 2,
      rulesFile: undefined,
      rollupFile: undefined,
      fallback: false,
      stateOnly: false,
      ignoreChecks: [],
      json: true,
      help: false,
    },
  );
});

test("parseArgs reads --fallback and --state-only", () => {
  const args = parseArgs(["--fallback", "--state-only"]);
  assert.equal(args.fallback, true);
  assert.equal(args.stateOnly, true);
});

test("parseArgs collects repeated --ignore-check names", () => {
  assert.deepEqual(parseArgs(["--ignore-check", "auto-merge", "--ignore-check", "dependabot-auto-merge"]).ignoreChecks, [
    "auto-merge",
    "dependabot-auto-merge",
  ]);
});

test("parseArgs reads --dependency-group", () => {
  assert.equal(parseArgs(["--dependency-group", "security-updates"]).dependencyGroup, "security-updates");
});

test("parseArgs rejects an unknown flag and a flag without a value", () => {
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
  assert.throws(() => parseArgs(["--update-type"]), /--update-type needs a value/);
});

test("main prints key=value lines the workflow can append to GITHUB_OUTPUT", () => {
  const lines = capture(() => {
    assert.equal(
      main([
        "--update-type",
        "version-update:semver-patch",
        "--dependency-type",
        "direct:production",
        "--security",
        "false",
        "--checks-state",
        "success",
        "--required-checks",
        "1",
      ]),
      0,
    );
  });
  assert.deepEqual(lines, ["decision=merge", "reason=patch update"]);
});

test("main classifies the dependency group itself", () => {
  const lines = capture(() => {
    assert.equal(
      main([
        "--update-type",
        "version-update:semver-patch",
        "--dependency-type",
        "direct:production",
        "--dependency-group",
        "security-updates",
        "--checks-state",
        "success",
        "--required-checks",
        "1",
      ]),
      0,
    );
  });
  assert.deepEqual(lines, ["decision=hold", "reason=security update"]);
});

test("main reads the rules and rollup files the workflow fetched", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-auto-merge-"));
  try {
    const rules = join(dir, "rules.json");
    const rollup = join(dir, "rollup.json");
    writeFileSync(
      rules,
      JSON.stringify([{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "ci" }] } }]),
    );
    writeFileSync(
      rollup,
      JSON.stringify({ statusCheckRollup: [{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" }] }),
    );
    const lines = capture(() => {
      assert.equal(
        main([
          "--update-type",
          "version-update:semver-minor",
          "--dependency-type",
          "direct:production",
          "--security",
          "false",
          "--rules-file",
          rules,
          "--rollup-file",
          rollup,
        ]),
        0,
      );
    });
    assert.deepEqual(lines, ["decision=merge", "reason=minor update"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main holds when the rules or rollup files are missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-auto-merge-"));
  try {
    const lines = capture(() => {
      assert.equal(
        main([
          "--update-type",
          "version-update:semver-patch",
          "--dependency-type",
          "direct:production",
          "--security",
          "false",
          "--rules-file",
          join(dir, "absent-rules.json"),
          "--rollup-file",
          join(dir, "absent-rollup.json"),
        ]),
        0,
      );
    });
    assert.equal(lines[0], "decision=hold");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main prints JSON on --json and exits 2 on a bad flag", () => {
  const lines = capture(() => {
    assert.equal(
      main([
        "--update-type",
        "version-update:semver-major",
        "--dependency-type",
        "direct:production",
        "--security",
        "false",
        "--checks-state",
        "success",
        "--required-checks",
        "1",
        "--json",
      ]),
      0,
    );
  });
  assert.deepEqual(JSON.parse(lines[0]), { decision: "hold", reason: "major update" });
  assert.equal(main(["--bogus"]), 2);
});

function fallbackRollup(rollup) {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-fallback-"));
  const path = join(dir, "rollup.json");
  writeFileSync(path, JSON.stringify({ statusCheckRollup: rollup }));
  return { dir, path };
}

function fallbackArgs(rollupPath) {
  return [
    "--update-type",
    "version-update:semver-patch",
    "--dependency-type",
    "direct:production",
    "--security",
    "false",
    "--fallback",
    "--rollup-file",
    rollupPath,
  ];
}

test("main --fallback merges only a green rollup with at least one check", () => {
  const { dir, path } = fallbackRollup([{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" }]);
  try {
    const lines = capture(() => assert.equal(main(fallbackArgs(path)), 0));
    assert.deepEqual(lines, ["decision=merge", "reason=patch update"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main --fallback ignores this workflow's own in-progress check", () => {
  const { dir, path } = fallbackRollup([
    { __typename: "CheckRun", name: "auto-merge", status: "IN_PROGRESS", conclusion: null },
    { __typename: "CheckRun", name: "backend", status: "COMPLETED", conclusion: "SUCCESS" },
  ]);
  try {
    const args = [...fallbackArgs(path), "--ignore-check", "auto-merge"];
    const lines = capture(() => assert.equal(main(args), 0));
    assert.deepEqual(lines, ["decision=merge", "reason=patch update"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main --state-only ignores the named check", () => {
  const { dir, path } = fallbackRollup([
    { __typename: "CheckRun", name: "auto-merge", status: "IN_PROGRESS", conclusion: null },
    { __typename: "CheckRun", name: "backend", status: "COMPLETED", conclusion: "SUCCESS" },
  ]);
  try {
    const args = ["--state-only", "--rollup-file", path, "--ignore-check", "auto-merge"];
    const lines = capture(() => assert.equal(main(args), 0));
    assert.deepEqual(lines, ["checks=success"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main --fallback holds a pending rollup, because no required checks gate it", () => {
  const { dir, path } = fallbackRollup([{ __typename: "CheckRun", status: "IN_PROGRESS", conclusion: null }]);
  try {
    const lines = capture(() => assert.equal(main(fallbackArgs(path)), 0));
    assert.deepEqual(lines, ["decision=hold", "reason=checks pending"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main --fallback holds an empty rollup as no required checks", () => {
  const { dir, path } = fallbackRollup([]);
  try {
    const lines = capture(() => assert.equal(main(fallbackArgs(path)), 0));
    assert.deepEqual(lines, ["decision=hold", "reason=no required status checks"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main --state-only prints the summarized state for the wait loop", () => {
  const { dir, path } = fallbackRollup([
    { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
  ]);
  try {
    const lines = capture(() => assert.equal(main(["--state-only", "--rollup-file", path]), 0));
    assert.deepEqual(lines, ["checks=success"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
