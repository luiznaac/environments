import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { checkLineEndings } from "./check-line-endings.mjs";

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

// A repo whose `*.bat` files are stored per `.gitattributes` (`text eol=crlf`): the blob is LF and
// a checkout writes CRLF. `crlfBlob` instead commits CRLF bytes with `--no-filters`, reproducing
// the mis-normalized blob issue #152 reports.
function makeRepo({ crlfBlob }) {
  const dir = mkdtempSync(join(tmpdir(), "check-line-endings-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  writeFileSync(join(dir, ".gitattributes"), "*.bat text eol=crlf\n");
  writeFileSync(join(dir, "a.bat"), "@rem\r\nline2\r\n");
  if (crlfBlob) {
    const blob = git(dir, ["hash-object", "-w", "--no-filters", "a.bat"]).trim();
    git(dir, ["add", ".gitattributes"]);
    git(dir, ["update-index", "--add", "--cacheinfo", `100644,${blob},a.bat`]);
  } else {
    git(dir, ["add", ".gitattributes", "a.bat"]);
  }
  git(dir, ["commit", "-q", "-m", "init"]);
  return dir;
}

test("flags a file stored against its eol normalisation", (t) => {
  const dir = makeRepo({ crlfBlob: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const result = checkLineEndings(dir);

  assert.equal(result.ok, false);
  assert.deepEqual(result.files, ["a.bat"]);
});

test("passes when every blob matches its eol normalisation", (t) => {
  const dir = makeRepo({ crlfBlob: false });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const result = checkLineEndings(dir);

  assert.equal(result.ok, true);
  assert.deepEqual(result.files, []);
});

test("a pending working-tree edit is not drift", (t) => {
  const dir = makeRepo({ crlfBlob: false });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "a.bat"), "@rem\r\nedited\r\n");

  const result = checkLineEndings(dir);

  assert.equal(result.ok, true);
  assert.deepEqual(result.files, []);
});
