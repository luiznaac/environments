// Pure check for a Biome config that turns linting off without saying so. Biome 2's `biome migrate`
// rewrites `linter.rules.recommended: true` to `"preset": "none"` — a no-op rule set — so a project
// that trusts the migrator would pass CI with lint fully disabled (see issue #151). No filesystem
// access, so it is unit-tested on fabricated configs and reused by the guard test that reads the
// scaffold's biome.json.

interface LinterConfig {
  enabled?: boolean;
  rules?: {
    recommended?: boolean;
    preset?: string;
  };
}

function linterOf(config: unknown): LinterConfig | undefined {
  if (typeof config !== "object" || config === null) return undefined;
  const linter = (config as { linter?: unknown }).linter;
  if (typeof linter !== "object" || linter === null) return undefined;
  return linter as LinterConfig;
}

// The reason linting is off, or null when the config leaves it on — including no `linter` block at
// all, since Biome's default is lint-on.
export function lintDisabledReason(config: unknown): string | null {
  const linter = linterOf(config);
  if (linter === undefined) return null;
  if (linter.enabled === false) return "linter.enabled is false";
  const rules = linter.rules;
  if (typeof rules !== "object" || rules === null) return null;
  if (rules.recommended === false) return "linter.rules.recommended is false";
  if (rules.preset === "none") return 'linter.rules.preset is "none"';
  return null;
}
