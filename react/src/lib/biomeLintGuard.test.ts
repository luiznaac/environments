import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { lintDisabledReason } from "./biomeLintGuard.ts";

// The lint-off guard: the scaffold's Biome lint must stay on. Biome 2's `biome migrate` rewrites
// `linter.rules.recommended: true` to `"preset": "none"` (issue #151), silently turning every
// recommended rule off, so a migrated project would go green with lint disabled. Like the theme and
// native-date guards, this reads config as a build-time invariant, not runtime behavior.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("lintDisabledReason", () => {
  it("accepts the scaffold's lint-on shape", () => {
    const config = { linter: { enabled: true, rules: { recommended: true } } };
    expect(lintDisabledReason(config)).toBeNull();
  });

  it("accepts a config with no linter block (Biome defaults to lint-on)", () => {
    expect(lintDisabledReason({ formatter: { enabled: true } })).toBeNull();
  });

  it("accepts an explicit non-none preset", () => {
    expect(lintDisabledReason({ linter: { rules: { preset: "recommended" } } })).toBeNull();
  });

  it("flags linter.enabled: false", () => {
    expect(lintDisabledReason({ linter: { enabled: false } })).not.toBeNull();
  });

  it('flags the Biome 2 migration no-op, linter.rules.preset: "none"', () => {
    const config = { linter: { enabled: true, rules: { preset: "none" } } };
    expect(lintDisabledReason(config)).not.toBeNull();
  });

  it("flags linter.rules.recommended: false", () => {
    expect(lintDisabledReason({ linter: { rules: { recommended: false } } })).not.toBeNull();
  });
});

describe("react scaffold biome.json", () => {
  it("keeps lint enabled and non-empty", () => {
    const configPath = join(ROOT, "biome.json");
    // A lane on Biome's JSONC config (or no config at all) falls back to Biome's lint-on default;
    // this guard only inspects the scaffold's `biome.json`, which is present here.
    if (!existsSync(configPath)) return;
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    expect(lintDisabledReason(config)).toBeNull();
  });
});
