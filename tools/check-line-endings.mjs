#!/usr/bin/env node
// Fails when a tracked file is stored in a form its `.gitattributes` normalization rejects.
//
// The check re-applies the clean filter to each blob already committed at HEAD: `git hash-object
// --path <p>` normalises the stored bytes exactly as `git add` would, so a differing hash means the
// blob was committed against the attributes. A stored CRLF `*.bat` (whose `text eol=crlf` checkout
// is CRLF by design) is the case issue #152 reports — it leaves every derived worktree perpetually
// dirty, so `git rebase` and the OpenCode worktree guard refuse to move. Reading the blobs rather
// than the working tree keeps a pending edit from masquerading as drift, and keeps a mis-stored
// blob (which makes a checkout look dirty) from masquerading as a pending edit.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function checkLineEndings(cwd = process.cwd()) {
  const listing = execFileSync("git", ["ls-tree", "-r", "-z", "HEAD"], { cwd, encoding: "utf8" });
  const drift = [];
  for (const entry of listing.split("\0")) {
    if (!entry) continue;
    const match = entry.match(/^\d+ blob ([0-9a-f]+)\t(.+)$/s);
    if (!match) continue;
    const [, blob, file] = match;
    const stored = execFileSync("git", ["cat-file", "blob", blob], { cwd });
    const normalized = execFileSync("git", ["hash-object", `--path=${file}`, "--stdin"], {
      cwd,
      input: stored,
      encoding: "utf8",
    }).trim();
    if (normalized !== blob) drift.push(file);
  }
  return { ok: drift.length === 0, files: drift };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { ok, files } = checkLineEndings();
  if (ok) {
    console.log("Tracked files are stored in normalized form.");
    process.exit(0);
  }
  console.error(
    "::error::Tracked files are not stored in normalized form. Run `git add --renormalize .` and commit the result.",
  );
  for (const file of files) console.error(`  ${file}`);
  process.exit(1);
}
