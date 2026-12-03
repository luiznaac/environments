// Pure scanner for a native date input in TSX source — no React and no filesystem access, so it is
// unit-tested like any other lib helper and reused by the source-scanning guard test.

const NATIVE_DATE_INPUT = /\btype\s*=\s*(["'])date\1/;

// Comment lines legitimately mention the forbidden input in prose; strip them before scanning so a
// note does not fail the guard. The `[^:]` guard keeps a `https://` URL intact.
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

// Every source line that declares a native date input, trimmed for a readable failure message.
export function findNativeDateInputs(source: string): string[] {
  return stripComments(source)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => NATIVE_DATE_INPUT.test(line));
}
