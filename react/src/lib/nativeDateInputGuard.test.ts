import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findNativeDateInputs } from "./nativeDateInput.ts";

// The day-first convention guard: a native `<input type="date">` formats by browser/OS locale, not
// the page `lang`, so it leaks the month-first US order into an app whose text dates are day-first.
// Every scaffold UI module must render the value through `DateField`, which wraps a hidden native
// picker on purpose — that one primitive is the only allowed native date input. Like the theme and
// DTO-mirror guards, this reads source as a build-time invariant, not component-render coverage.

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRIMITIVE = "DateField.tsx";

function uiFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return uiFiles(path);
    return /\.tsx$/.test(entry.name) && entry.name !== PRIMITIVE ? [path] : [];
  });
}

function offendersIn(files: string[]): string[] {
  return files.flatMap((file) =>
    findNativeDateInputs(readFileSync(file, "utf8")).map((line) => `${file}: ${line}`),
  );
}

const files = [join(SRC, "components"), join(SRC, "pages")].flatMap(uiFiles);

describe("native date input guard", () => {
  it("scans the scaffold's UI source", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it("declares no native date input outside the DateField primitive", () => {
    expect(offendersIn(files)).toEqual([]);
  });

  it("flags a violating module and skips the DateField primitive", () => {
    const dir = mkdtempSync(join(tmpdir(), "date-guard-"));
    try {
      writeFileSync(join(dir, "Probe.tsx"), '<input type="date" />');
      writeFileSync(join(dir, PRIMITIVE), '<input type="date" />');
      const offenders = offendersIn(uiFiles(dir));
      expect(offenders).toHaveLength(1);
      expect(offenders[0]).toContain("Probe.tsx");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
