import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseYamlLite } from "./template-check.mjs";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMPLATE = join(REPO_ROOT, "project-template");
const WORKFLOW = join(TEMPLATE, ".github", "workflows", "docker-publish.yml");
const RELEASE_YML = join(TEMPLATE, ".github", "release.yml");
const SCRIPT = join(TEMPLATE, "scripts", "release.sh");

const loadWorkflow = () => parseYamlLite(readFileSync(WORKFLOW, "utf8"));

test("the release template no longer ships a release script - the create-release skill owns it (#146)", () => {
  assert.ok(!existsSync(SCRIPT), "no release script is seeded from the project template");
});

const findStep = (workflow, action) => workflow.jobs.publish.steps.find((step) => step.uses?.startsWith(action));

const tagLines = (workflow) => {
  const meta = findStep(workflow, "docker/metadata-action");
  assert.ok(meta, "the publish workflow has a docker/metadata-action step");
  return String(meta.with.tags)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
};

// ---------------------------------------------------------------------------
// Publish workflow: tag-driven publish, PR-only build, PR-only cancellation
// ---------------------------------------------------------------------------

test("publish workflow: a v* tag publishes, a PR validates, and dispatch allows a re-publish", () => {
  const workflow = loadWorkflow();

  assert.deepEqual(workflow.on.push.tags, ["v*"], "publishes on a v* tag push");
  assert.ok("pull_request" in workflow.on, "validates the image on pull requests");
  assert.ok("workflow_dispatch" in workflow.on, "a manual dispatch re-publishes a release");
});

test("publish workflow: tags semver, major.minor and short SHA, with latest only on a release", () => {
  const workflow = loadWorkflow();
  const meta = findStep(workflow, "docker/metadata-action");
  const lines = tagLines(workflow);

  assert.ok(lines.includes("type=semver,pattern={{version}}"), "semver tag");
  assert.ok(lines.includes("type=semver,pattern={{major}}.{{minor}}"), "major.minor tag");
  assert.ok(lines.includes("type=sha,format=short"), "short SHA tag");
  assert.ok(
    lines.includes("type=raw,value=latest,enable=${{ startsWith(github.ref, 'refs/tags/v') }}"),
    "latest moves only on a v* release tag",
  );
  assert.equal(String(meta.with.flavor).trim(), "latest=false", "the only latest tag is the guarded one");
});

test("publish workflow: never tags an image with github.run_number", () => {
  const lines = tagLines(loadWorkflow());
  assert.ok(lines.every((line) => !line.includes("run_number")), "no tag derives from run_number");
});

test("publish workflow: the build pushes only on a release tag, never on a PR", () => {
  const workflow = loadWorkflow();
  const build = findStep(workflow, "docker/build-push-action");
  assert.ok(build, "the publish workflow has a docker/build-push-action step");
  assert.equal(build.with.push, "${{ startsWith(github.ref, 'refs/tags/v') }}");
});

test("publish workflow: superseded PR runs cancel, publish runs do not", () => {
  const workflow = loadWorkflow();

  assert.match(workflow.concurrency.group, /github\.ref/, "a per-ref concurrency group");
  assert.equal(workflow.concurrency["cancel-in-progress"], "${{ github.event_name == 'pull_request' }}");
});

// ---------------------------------------------------------------------------
// Release notes categories
// ---------------------------------------------------------------------------

test("release.yml: generated notes group changes into categories with a catch-all", () => {
  const config = parseYamlLite(readFileSync(RELEASE_YML, "utf8"));
  const categories = config.changelog?.categories;
  assert.ok(Array.isArray(categories) && categories.length > 0, "changelog.categories is a non-empty list");

  const labels = categories.flatMap((category) => category.labels ?? []);
  assert.ok(labels.includes("*"), "an uncategorised change still lands somewhere");
  assert.ok(categories.every((category) => typeof category.title === "string" && category.title.length > 0));
});

test("release.yml: automated noise is excluded from the notes", () => {
  const config = parseYamlLite(readFileSync(RELEASE_YML, "utf8"));
  assert.ok(Array.isArray(config.changelog?.exclude?.labels));
  assert.ok(Array.isArray(config.changelog?.exclude?.authors));
});
