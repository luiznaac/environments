import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { ConfigError, laneSidePath, loadManifest, parseYamlLite, resolveRoots } from "./template-check.mjs";
import {
  allocateBlock,
  applyValueOverrides,
  blockForBase,
  blocksInUse,
  composeRootDockerfile,
  fillValue,
  findTokenLeftovers,
  fragmentStageName,
  imageReference,
  isDependencyLockfile,
  parseDockerPorts,
  parseNetstatListeners,
  parseProcNetTcp,
  portsFromText,
  replaceJsonTokenValues,
  resolveCheckCommand,
  rewriteProjectManifest,
  scanRepoLiterals,
  sentinelText,
} from "./new-project.mjs";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(REPO_ROOT, "tools", "new-project.mjs");

function makeTree(files) {
  const root = mkdtempSync(join(tmpdir(), "new-project-"));
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}

function manifest(text) {
  const root = makeTree({ "manifest.yml": text });
  return join(root, "manifest.yml");
}

// ---------------------------------------------------------------------------
// Manifest: the instantiate section
// ---------------------------------------------------------------------------

test("loadManifest: reads lane, check, keep and value overrides from instantiate", () => {
  const path = manifest(`
entries:
  vite.config.ts: owned
instantiate:
  name: template
  lane: frontend
  check: npm run check
  keep:
    - AGENTS.md
  values:
    basePath:
      replacements:
        vite.config.ts:
          - /template/
`);
  const { instantiate } = loadManifest(path);
  assert.equal(instantiate.name, "template");
  assert.equal(instantiate.lane, "frontend");
  assert.equal(instantiate.check, "npm run check");
  assert.deepEqual(instantiate.keep, ["AGENTS.md"]);
  assert.deepEqual(instantiate.values, {
    basePath: { replacements: { "vite.config.ts": ["/template/"] } },
  });
});

test("loadManifest: instantiate defaults to nulls and empty lists when absent", () => {
  const path = manifest("entries:\n  biome.json: owned\ninstantiate:\n  name: template\n");
  const { instantiate } = loadManifest(path);
  assert.deepEqual(instantiate, { name: "template", lane: null, check: null, dockerfile: null, runtime: null, keep: [], values: {} });
});

test("loadManifest: reads instantiate.dockerfile as the creation-only fragment path", () => {
  const path = manifest(`
entries:
  Dockerfile: judgment
instantiate:
  name: template
  lane: backend
  dockerfile: Dockerfile
`);
  assert.equal(loadManifest(path).instantiate.dockerfile, "Dockerfile");
});

test("loadManifest: reads instantiate.runtime as the root-image runtime recipe", () => {
  const path = manifest(`
instantiate:
  name: template
  runtime:
    base: eclipse-temurin:21-jre
    workdir: /opt/app
    copy:
      - "/app/application/build/install/application/ /opt/app/"
    command: /opt/app/bin/application
    port: "8080"
    port_env: KTOR_PORT
    system_packages:
      - nginx
`);
  assert.deepEqual(loadManifest(path).instantiate.runtime, {
    base: "eclipse-temurin:21-jre",
    workdir: "/opt/app",
    copy: ["/app/application/build/install/application/ /opt/app/"],
    command: "/opt/app/bin/application",
    migrate: null,
    port: "8080",
    portEnv: "KTOR_PORT",
    systemPackages: ["nginx"],
  });
});

test("loadManifest: reads instantiate.runtime.migrate as the optional pre-serve command", () => {
  const path = manifest(`
instantiate:
  name: template
  runtime:
    base: uv
    workdir: /app
    copy:
      - "/app/.venv /app/.venv"
    command: .venv/bin/python -m template.application.boot
    migrate: .venv/bin/alembic upgrade head
    port: "8080"
    port_env: HTTP_PORT
`);
  assert.equal(loadManifest(path).instantiate.runtime.migrate, ".venv/bin/alembic upgrade head");
});

test("loadManifest: instantiate.runtime is validated", () => {
  const cases = [
    ["runtime: [a]", /'instantiate\.runtime' must be a map/],
    ["runtime:\n    copy:\n      - x", /'instantiate\.runtime' needs 'base'/],
    ["runtime:\n    base: x\n    copy: []", /'instantiate\.runtime\.copy' must be a non-empty list of strings/],
    ["runtime:\n    base: x\n    copy: [a]\n    system_packages: nginx", /'instantiate\.runtime\.system_packages' must be a list of strings/],
  ];
  for (const [body, pattern] of cases) {
    const path = manifest(`instantiate:\n  name: template\n  ${body}\n`);
    assert.throws(
      () => loadManifest(path),
      (error) => error instanceof ConfigError && pattern.test(error.message),
      `expected ${JSON.stringify(body)} to fail with ${pattern}`,
    );
  }
});

test("fragmentStageName: reads the stage a build fragment declares", () => {
  assert.equal(fragmentStageName("FROM eclipse-temurin:21-jdk AS backend\nWORKDIR /app\n"), "backend");
  assert.equal(fragmentStageName("# comment\nFROM node:22-slim AS frontend\n"), "frontend");
  assert.equal(fragmentStageName("WORKDIR /app\n"), null);
});

test("loadManifest: value defaults and styles are kept as declared", () => {
  const path = manifest(`
instantiate:
  name: template
  values:
    port:
      default: "8080"
      replacements:
        application.yaml:
          - "8080"
    image:
      style: whole
      replacements:
        .github/workflows/docker-publish.yml:
          - luiznaac/template
`);
  const { values } = loadManifest(path).instantiate;
  assert.deepEqual(values.port, { default: "8080", replacements: { "application.yaml": ["8080"] } });
  assert.deepEqual(values.image, {
    style: "whole",
    replacements: { ".github/workflows/docker-publish.yml": ["luiznaac/template"] },
  });
});

test("loadManifest: php-style instantiate with only a null name still loads", () => {
  const path = manifest("entries: {}\ninstantiate:\n  name: null\n  lane: null\n");
  const { instantiate } = loadManifest(path);
  assert.deepEqual(instantiate, { name: null, lane: null, check: null, dockerfile: null, runtime: null, keep: [], values: {} });
});

test("loadManifest: malformed instantiate fields are config errors", () => {
  const cases = [
    ["lane: [a]", /'instantiate\.lane' must be a string/],
    ["check:\n    - x", /'instantiate\.check' must be a string/],
    ["dockerfile: [a]", /'instantiate\.dockerfile' must be a string/],
    ["keep:\n    key: value", /'instantiate\.keep' must be a list/],
    ["keep:\n    - key: value", /'instantiate\.keep' must be a list of strings/],
    ["values: [a]", /'instantiate\.values' must be a map/],
    ["values:\n    port: [a]", /'instantiate\.values\.port' must be a map/],
    ["values:\n    port:\n      replacements: x", /'instantiate\.values\.port\.replacements' must be a map/],
    ["values:\n    port:\n      default: [a]", /'instantiate\.values\.port\.default' must be a string/],
    ["values:\n    port:\n      style: magic\n      replacements:\n        app.yaml:\n          - x", /'instantiate\.values\.port\.style' must be 'token' or 'whole'/],
    ["values:\n    port:\n      replacements:\n        app.yaml: x", /'instantiate\.values\.port\.replacements\.app\.yaml' must be a list of strings/],
    ["values:\n    port:\n      replacements:\n        app.yaml:\n          - key: value", /'instantiate\.values\.port\.replacements\.app\.yaml' must be a list of strings/],
    ["values:\n    port:\n      default: '8080'", /'instantiate\.values\.port' needs 'replacements'/],
    ["values:\n    port:\n      replacements: {}", /'instantiate\.values\.port' needs 'replacements'/],
    [
      "values:\n    mysqlPort:\n      replacements:\n        app.yaml:\n          - '{{value}}:3306'",
      /'instantiate\.values\.mysqlPort' uses '\{\{value\}\}' but declares no 'default'/,
    ],
  ];
  for (const [body, pattern] of cases) {
    const path = manifest(`instantiate:\n  name: template\n  ${body}\n`);
    assert.throws(
      () => loadManifest(path),
      (error) => error instanceof ConfigError && pattern.test(error.message),
      `expected ${JSON.stringify(body)} to fail with ${pattern}`,
    );
  }
});

// ---------------------------------------------------------------------------
// Rewrites: the token in text, in JSON values, and the value overrides
// ---------------------------------------------------------------------------

test("replaceJsonTokenValues: renames package-name values, leaves scoped dependency metadata", () => {
  const value = {
    name: "template-fe",
    version: "0.1.0",
    packages: {
      "": { name: "template-fe", version: "0.1.0" },
      "node_modules/@babel/template": {
        name: "@babel/template",
        resolved: "https://registry.npmjs.org/@babel/template/-/template-7.29.7.tgz",
      },
      "node_modules/@types/babel__template": { name: "@types/babel__template" },
      "node_modules/react": { name: "react" },
    },
  };
  const { value: out, changed } = replaceJsonTokenValues(value, "template", "widget");
  assert.equal(changed, true);
  assert.equal(out.name, "widget-fe");
  assert.equal(out.packages[""].name, "widget-fe");
  assert.equal(out.packages["node_modules/@babel/template"].name, "@babel/template");
  assert.equal(
    out.packages["node_modules/@babel/template"].resolved,
    "https://registry.npmjs.org/@babel/template/-/template-7.29.7.tgz",
  );
  assert.equal(out.packages["node_modules/@types/babel__template"].name, "@types/babel__template");
  assert.ok("node_modules/@babel/template" in out.packages, "keys are never rewritten");
});

test("replaceJsonTokenValues: an exact token value is a package name too", () => {
  const { value: out, changed } = replaceJsonTokenValues({ name: "template" }, "template", "widget");
  assert.equal(changed, true);
  assert.equal(out.name, "widget");
});

test("replaceJsonTokenValues: reports when nothing changed", () => {
  const input = { dependencies: { react: "^19.0.0" } };
  const { changed } = replaceJsonTokenValues(input, "template", "widget");
  assert.equal(changed, false);
});

test("resolveCheckCommand: Windows runs ./gradlew through PATHEXT, POSIX keeps it", () => {
  assert.equal(resolveCheckCommand("./gradlew clean build", "win32"), "gradlew clean build");
  assert.equal(resolveCheckCommand("cd x && ./gradlew test", "win32"), "cd x && gradlew test");
  assert.equal(resolveCheckCommand("./gradlew clean build", "linux"), "./gradlew clean build");
  assert.equal(resolveCheckCommand("uv run poe check", "win32"), "uv run poe check");
});

test("findTokenLeftovers: word hits in text, package metadata in JSON, keeps are exempt", () => {
  const root = makeTree({
    "src/template/app.py": "import template.util\n",
    "db/schema.sql": "USE template;\n",
    "package-lock.json": JSON.stringify(
      {
        name: "template-fe",
        packages: { "node_modules/@babel/template": { name: "@babel/template" } },
      },
      null,
      2,
    ),
    "AGENTS.md": "this file keeps the template word on purpose\n",
  });
  const leftovers = findTokenLeftovers(root, { token: "template", keep: ["AGENTS.md"] });
  assert.deepEqual(
    leftovers.map((hit) => `${hit.file}:${hit.line}`),
    ["db/schema.sql:1", "package-lock.json:2", "src/template/app.py:1"],
  );
  assert.match(leftovers[1].text, /template-fe/);
});

test("findTokenLeftovers: a clean tree reports nothing", () => {
  const root = makeTree({
    "src/widget/app.py": "import widget.util\n",
    "package-lock.json": JSON.stringify({ name: "widget-fe", packages: { "@babel/template": { name: "@babel/template" } } }),
  });
  assert.deepEqual(findTokenLeftovers(root, { token: "template", keep: [] }), []);
});

test("applyValueOverrides: swaps declared literals per file and leaves undeclared files alone", () => {
  const root = makeTree({
    "application.yaml": "ktor:\n  port: 8080\n",
    "docker-compose.yml": "- MYSQL_DATABASE=template\n",
    "uv.lock": 'url = "https://example.test/8080806c.whl"\n',
  });
  const applied = applyValueOverrides(root, {
    token: "template",
    values: {
      port: { default: "8080", replacements: { "application.yaml": ["8080"] } },
      db: { replacements: { "docker-compose.yml": ["MYSQL_DATABASE=template"] } },
    },
    overrides: { port: "9000", db: "widget_db" },
  });
  assert.deepEqual(applied, ["port", "db"]);
  assert.equal(readFileSync(join(root, "application.yaml"), "utf8"), "ktor:\n  port: 9000\n");
  assert.equal(readFileSync(join(root, "docker-compose.yml"), "utf8"), "- MYSQL_DATABASE=widget_db\n");
  assert.equal(readFileSync(join(root, "uv.lock"), "utf8"), 'url = "https://example.test/8080806c.whl"\n');
});

test("applyValueOverrides: no overrides means no writes", () => {
  const root = makeTree({ "application.yaml": "ktor:\n  port: 8080\n" });
  const applied = applyValueOverrides(root, {
    token: "template",
    values: { port: { default: "8080", replacements: { "application.yaml": ["8080"] } } },
    overrides: {},
  });
  assert.deepEqual(applied, []);
  assert.equal(readFileSync(join(root, "application.yaml"), "utf8"), "ktor:\n  port: 8080\n");
});

test("applyValueOverrides: {{value}} in a literal keeps the surrounding context", () => {
  const root = makeTree({ "docker-compose.yml": 'services:\n  mysql:\n    ports:\n      - "3306:3306"\n' });
  const applied = applyValueOverrides(root, {
    token: "template",
    values: { mysqlPort: { default: "3306", replacements: { "docker-compose.yml": ['"{{value}}:3306"'] } } },
    overrides: { mysqlPort: "8112" },
  });
  assert.deepEqual(applied, ["mysqlPort"]);
  assert.equal(
    readFileSync(join(root, "docker-compose.yml"), "utf8"),
    'services:\n  mysql:\n    ports:\n      - "8112:3306"\n',
  );
});

test("applyValueOverrides: a literal without {{value}} still replaces wholesale", () => {
  const root = makeTree({ "app.env": "API=8080\nPROXY=http://localhost:8080\n" });
  applyValueOverrides(root, {
    token: "template",
    values: { port: { default: "8080", replacements: { "app.env": ["8080"] } } },
    overrides: { port: "8110" },
  });
  assert.equal(readFileSync(join(root, "app.env"), "utf8"), "API=8110\nPROXY=http://localhost:8110\n");
});

test("applyValueOverrides: port values run before the other values", () => {
  const root = makeTree({ "migration.kt": "jdbc:mysql://localhost:3306/template\n" });
  applyValueOverrides(root, {
    token: "template",
    values: {
      db: { replacements: { "migration.kt": ["/template"] } },
      mysqlPort: { default: "3306", replacements: { "migration.kt": ["{{value}}/template"] } },
    },
    overrides: { db: "widget_db", mysqlPort: "8112" },
  });
  assert.equal(readFileSync(join(root, "migration.kt"), "utf8"), "jdbc:mysql://localhost:8112/widget_db\n");
});

test("applyValueOverrides: whole-style values replace the literal entirely", () => {
  const root = makeTree({ "docker-publish.yml": "images: luiznaac/template\n" });
  const applied = applyValueOverrides(root, {
    token: "template",
    values: { image: { style: "whole", replacements: { "docker-publish.yml": ["luiznaac/template"] } } },
    overrides: { image: "luiznaac/custom" },
  });
  assert.deepEqual(applied, ["image"]);
  assert.equal(readFileSync(join(root, "docker-publish.yml"), "utf8"), "images: luiznaac/custom\n");
});

// ---------------------------------------------------------------------------
// Manifest copy and sentinel
// ---------------------------------------------------------------------------

test("rewriteProjectManifest: keeps entries, drops instantiate, never leaves the token", () => {
  const entries = {
    "biome.json": { file: "biome.json", class: "owned" },
    "package.json": { file: "package.json", class: "pinned", pins: ["react", "@tanstack/react-query"] },
    "pyproject.toml": { file: "pyproject.toml", class: "merge", sections: ["tool.ruff", "tool.mypy"] },
  };
  const text = rewriteProjectManifest({ entries });
  const path = join(makeTree({ "manifest.yml": text }), "manifest.yml");
  assert.deepEqual(loadManifest(path).entries, entries);
  assert.doesNotMatch(text, /instantiate/);
  assert.doesNotMatch(text, /\btemplate\b/);
});

test("rewriteProjectManifest: substitutes the token in token-bearing entry paths", () => {
  const entries = {
    "src/template/application/telemetry.py": { file: "src/template/application/telemetry.py", class: "owned" },
    "pyproject.toml": { file: "pyproject.toml", class: "merge", sections: ["tool.ruff"] },
  };
  const text = rewriteProjectManifest({ entries, token: "template", name: "shop" });
  const path = join(makeTree({ "manifest.yml": text }), "manifest.yml");
  const written = loadManifest(path).entries;
  assert.deepEqual(written, {
    "src/shop/application/telemetry.py": { file: "src/shop/application/telemetry.py", class: "owned" },
    "pyproject.toml": { file: "pyproject.toml", class: "merge", sections: ["tool.ruff"] },
  });
  assert.doesNotMatch(text, /\btemplate\b/);
});

test("sentinelText: stamps source, lane and the creation revision with the scaffold sha", () => {
  const parsed = parseYamlLite(sentinelText({ source: "kotlin", lane: "backend", scaffoldSha: "9f3c1ab" }));
  assert.equal(parsed.source, "kotlin");
  assert.equal(parsed.lane, "backend");
  assert.equal(parsed.applied.revision, "1");
  assert.equal(parsed.applied.scaffold_sha, "9f3c1ab");
  assert.deepEqual(parsed.allow, []);
});

// ---------------------------------------------------------------------------
// Port block allocator: the pure range seam
// ---------------------------------------------------------------------------

test("blockForBase: the four roles are base+0..+3", () => {
  assert.deepEqual(blockForBase(8110), { api: 8110, web: 8111, mysql: 8112, frontendDev: 8113 });
});

test("allocateBlock: the lowest fully free base wins", () => {
  assert.deepEqual(allocateBlock(new Set()), blockForBase(8100));
  assert.deepEqual(allocateBlock(new Set([8100, 8101, 8102])), blockForBase(8110));
});

test("allocateBlock: any of the ten offsets occupies the whole block", () => {
  for (let offset = 0; offset < 10; offset++) {
    assert.deepEqual(allocateBlock(new Set([8100 + offset])), blockForBase(8110), `offset ${offset}`);
  }
  assert.deepEqual(allocateBlock(new Set([8109])), blockForBase(8110), "a reserved offset still occupies the block");
  assert.deepEqual(allocateBlock(new Set([8104])), blockForBase(8110), "a reserved offset still occupies the block");
});

test("allocateBlock: exhaustion returns null and blocksInUse names every occupied base", () => {
  const everything = new Set();
  for (let port = 8100; port <= 8299; port++) everything.add(port);
  assert.equal(allocateBlock(everything), null);
  const bases = blocksInUse(everything);
  assert.equal(bases.length, 20);
  assert.deepEqual(bases.slice(0, 3), [8100, 8110, 8120]);
  assert.deepEqual(bases.slice(-1), [8290]);
});

test("portsFromText: only integer tokens inside 8100-8299 are occupancy", () => {
  const ports = portsFromText("Ktor 8100 and 8299, also 8099, 8300, 18100 and 8100.5\n");
  assert.deepEqual([...ports].sort((a, b) => a - b), [8100, 8299]);
  assert.deepEqual([...portsFromText("PORT_8100 PORT_8300")], [8100], "an underscore-adjacent literal still counts");
});

test("isDependencyLockfile: classifies dependency lockfile names", () => {
  for (const file of [
    "package-lock.json",
    "frontend/package-lock.json",
    "npm-shrinkwrap.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "bun.lock",
    "bun.lockb",
    "uv.lock",
    "backend/uv.lock",
    "poetry.lock",
    "Pipfile.lock",
    "Cargo.lock",
    "go.sum",
    "Gemfile.lock",
    "composer.lock",
    "gradle.lockfile",
    "backend/runtimeClasspath-gradle.lockfile",
    ".terraform.lock.hcl",
  ]) {
    assert.equal(isDependencyLockfile(file), true, file);
  }
  for (const file of ["docs/README.md", "src/app.ts", "docker-compose.yml", ".env.example", "locks/app.lock"]) {
    assert.equal(isDependencyLockfile(file), false, file);
  }
});

test("scanRepoLiterals: lockfile hashes are skipped while docs and source still count", () => {
  const root = makeTree({
    "src/app.ts": "const port = 8150\n",
    "docs/runbook.md": "boot on 8160\n",
    "package-lock.json": '{"integrity":"sha512-abc8192def"}\n',
    "backend/uv.lock": "hash = sha256:dead8223beef\n",
  });
  initGit(root);
  const ports = scanRepoLiterals(root);
  assert.deepEqual([...ports].sort((a, b) => a - b), [8150, 8160]);
});

test("parseProcNetTcp: only LISTEN sockets in the hex local address count", () => {
  const text = [
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    "   0: 00000000:1FA4 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12345 1",
    "   1: 0100007F:1FB0 0100007F:D431 01 00000000:00000000 00:00000000 00000000 1000        0 23456 1",
  ].join("\n");
  assert.deepEqual([...parseProcNetTcp(text)], [8100]);
});

test("parseNetstatListeners: reads the local address of each LISTEN row, macOS and Windows shapes", () => {
  const mac = [
    "tcp4       0      0  127.0.0.1.8100         *.*                    LISTEN",
    "tcp6       0      0  ::1.8110               *.*                    LISTEN",
    "tcp4       0      0  10.0.0.1.5273          10.0.0.2.55555         ESTABLISHED",
  ].join("\n");
  assert.deepEqual([...parseNetstatListeners(mac)].sort((a, b) => a - b), [8100, 8110]);
  const windows = [
    "  TCP    0.0.0.0:8100           0.0.0.0:0              LISTENING       4",
    "  TCP    [::]:8110              [::]:0                 LISTENING       4",
    "  TCP    10.0.0.1:5273          10.0.0.2:55555         ESTABLISHED     9",
  ].join("\n");
  assert.deepEqual([...parseNetstatListeners(windows)].sort((a, b) => a - b), [8100, 8110]);
});

test("parseDockerPorts: the published side of each mapping is occupancy", () => {
  const text = "0.0.0.0:8100->8080/tcp, :::8100->8080/tcp, 0.0.0.0:8122->3306/tcp\n";
  assert.deepEqual([...parseDockerPorts(text)].sort((a, b) => a - b), [8100, 8122]);
});

// ---------------------------------------------------------------------------
// CLI: creation end to end (fixture stack)
// ---------------------------------------------------------------------------

const MINI_MANIFEST = `
entries:
  src/app.py: owned
  package.json: pinned
instantiate:
  name: template
  lane: backend
  check: node -e "require('fs').writeFileSync('check-ran.txt', process.cwd())"
  keep:
    - gradlew
  values:
    db:
      replacements:
        db.txt:
          - MYSQL_DATABASE=template
    port:
      default: "8080"
      replacements:
        port.txt:
          - "8080"
    mysqlPort:
      default: "3306"
      replacements:
        mysql.txt:
          - "mysql {{value}}"
    frontendDevPort:
      default: "5273"
      replacements:
        fdev.txt:
          - "fdev {{value}}"
`;

const MINI_FILES = {
  "src/template/app.py": "package template.app\n",
  "src/template/util/helper.py": "helper for template\n",
  "db.txt": "MYSQL_DATABASE=template\n",
  "port.txt": "port 8080\n",
  "mysql.txt": "mysql 3306\n",
  "fdev.txt": "fdev 5273\n",
  "gradlew": "generated from the Groovy template\n",
  "package.json": JSON.stringify(
    { name: "template-fe", dependencies: { "@babel/template": "^7.29.7", react: "^19.0.0" } },
    null,
    2,
  ),
  "AGENTS.md": "the scaffold doc mentions template in prose\n",
};

function git(dir, args) {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function initGit(dir) {
  git(dir, ["init", "-q", "-b", "master"]);
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "-q", "-m", "init"]);
  return git(dir, ["rev-parse", "HEAD"]);
}

// A self-contained code root: environments/mini scaffold, optional sibling project composes and
// an optional fake salgadinhos installer. The environments tree is a real git repo so the
// sentinel can pin its HEAD.
function miniCodeRoot({ manifest: manifestText = MINI_MANIFEST, files = MINI_FILES, siblings = {}, installer = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "new-project-"));
  const write = (rel, content) => {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  write("environments/mini/.salgadinhos/manifest.yml", manifestText);
  for (const [rel, content] of Object.entries(files)) write(`environments/mini/${rel}`, content);
  for (const [name, content] of Object.entries(siblings)) {
    write(`${name}/docker-compose.yml`, content);
    initGit(join(root, name));
  }
  if (installer !== null) write("salgadinhos/adapters/install.mjs", installer);
  return { root, sha: initGit(join(root, "environments")) };
}

function runCli(codeRoot, args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: codeRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@example.test",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@example.test",
    },
  });
}

const createArgs = (fix, extra = []) => ["--code-root", fix.root, "--stack", "mini", "--name", "widget", ...extra];

test("cli: creates the lane, renaming paths, contents and JSON package names", () => {
  const fix = miniCodeRoot();
  const result = runCli(fix.root, createArgs(fix, ["--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 0, result.stderr);
  const lane = join(fix.root, "widget", "backend");
  assert.ok(existsSync(join(lane, "src", "widget", "util", "helper.py")), "directories carrying the token are renamed");
  assert.equal(readFileSync(join(lane, "src", "widget", "app.py"), "utf8"), "package widget.app\n");
  assert.equal(readFileSync(join(lane, "db.txt"), "utf8"), "MYSQL_DATABASE=widget\n");
  assert.equal(readFileSync(join(lane, "gradlew"), "utf8"), "generated from the Groovy template\n", "keep files are untouched");
  assert.equal(readFileSync(join(lane, "AGENTS.md"), "utf8"), "the scaffold doc mentions widget in prose\n");
  const pkg = JSON.parse(readFileSync(join(lane, "package.json"), "utf8"));
  assert.equal(pkg.name, "widget-fe");
  assert.equal(pkg.dependencies["@babel/template"], "^7.29.7", "scoped dependency metadata is not a placeholder");
});

test("cli: a declared creation-only Dockerfile is not copied into the lane", () => {
  const fix = miniCodeRoot({
    manifest: `entries:\n  Dockerfile: judgment\ninstantiate:\n  name: template\n  lane: backend\n  dockerfile: Dockerfile\n  runtime:\n    base: scratch\n    workdir: /app\n    copy:\n      - "/app.txt /app.txt"\n    command: /app.txt\n`,
    files: {
      "Dockerfile": "FROM scratch AS backend\nCOPY backend/app.txt /app.txt\n",
      "app.txt": "artifact\n",
      "src/template/app.py": "package template.app\n",
    },
  });
  const result = runCli(fix.root, createArgs(fix, ["--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 0, result.stderr);
  const lane = join(fix.root, "widget", "backend");
  assert.ok(existsSync(join(lane, "src", "widget", "app.py")), "ordinary scaffold files are still copied");
  assert.ok(!existsSync(join(lane, "Dockerfile")), "the creation-only fragment stays out of the lane");
  assert.ok(
    !("Dockerfile" in loadManifest(join(lane, ".salgadinhos", "manifest.yml")).entries),
    "the creation-only entry is dropped from the lane manifest",
  );
});

test("cli: keeps an executable file's mode in the created lane", () => {
  const fix = miniCodeRoot();
  const environments = join(fix.root, "environments");
  git(environments, ["update-index", "--chmod=+x", "mini/gradlew"]);
  git(environments, ["-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "-q", "-m", "chmod gradlew"]);
  assert.equal(runCli(fix.root, createArgs(fix, ["--skip-check", "--skip-guard", "--skip-vendor"])).status, 0);
  if (process.platform !== "win32") {
    assert.match(git(join(fix.root, "widget", "backend"), ["ls-files", "-s", "--", "gradlew"]), /^100755 /);
  }
});

test("cli: the project manifest keeps the entries and drops instantiate", () => {
  const fix = miniCodeRoot();
  assert.equal(runCli(fix.root, createArgs(fix, ["--skip-check", "--skip-guard", "--skip-vendor"])).status, 0);
  const copied = loadManifest(join(fix.root, "widget", "backend", ".salgadinhos", "manifest.yml"));
  const original = loadManifest(join(fix.root, "environments", "mini", ".salgadinhos", "manifest.yml"));
  assert.deepEqual(copied.entries, original.entries);
  assert.deepEqual(copied.instantiate, { name: null, lane: null, check: null, dockerfile: null, runtime: null, keep: [], values: {} });
  assert.doesNotMatch(readFileSync(join(fix.root, "widget", "backend", ".salgadinhos", "manifest.yml"), "utf8"), /\btemplate\b/);
});

test("cli: stamps the lane sentinel with source, lane, revision 1 and the scaffold sha", () => {
  const fix = miniCodeRoot();
  assert.equal(runCli(fix.root, createArgs(fix, ["--skip-check", "--skip-guard", "--skip-vendor"])).status, 0);
  const parsed = parseYamlLite(readFileSync(join(fix.root, "widget", ".salgadinhos", "backend.yml"), "utf8"));
  assert.deepEqual(parsed, {
    source: "mini",
    lane: "backend",
    name: "widget",
    applied: { revision: "1", scaffold_sha: fix.sha },
    allow: [],
  });
});

test("cli: commits the created project as the first commit on master", () => {
  const fix = miniCodeRoot();
  assert.equal(runCli(fix.root, createArgs(fix, ["--skip-check", "--skip-guard", "--skip-vendor"])).status, 0);
  const project = join(fix.root, "widget");
  assert.equal(git(project, ["rev-list", "--count", "HEAD"]), "1");
  assert.equal(git(project, ["rev-parse", "--abbrev-ref", "HEAD"]), "master");
  assert.match(git(project, ["log", "-1", "--format=%s"]), /widget/);
});

test("cli: text files are copied LF-canonical and batch files keep their ending", () => {
  const fix = miniCodeRoot({ files: { ...MINI_FILES, "crlf.txt": "a\r\nb\r\n", "run.bat": "@echo off\r\necho template\r\n" } });
  assert.equal(runCli(fix.root, createArgs(fix, ["--skip-check", "--skip-guard", "--skip-vendor"])).status, 0);
  const lane = join(fix.root, "widget", "backend");
  assert.equal(readFileSync(join(lane, "crlf.txt"), "utf8"), "a\nb\n");
  assert.equal(readFileSync(join(lane, "run.bat"), "utf8"), "@echo off\r\necho widget\r\n");
});

test("cli: runs the fast check in the created lane", () => {
  const fix = miniCodeRoot();
  const result = runCli(fix.root, createArgs(fix, ["--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(fix.root, "widget", "backend", "check-ran.txt"), "utf8"), join(fix.root, "widget", "backend"));
});

test("cli: a failing fast check aborts creation before the first commit", () => {
  const fix = miniCodeRoot({ manifest: MINI_MANIFEST.replace(/check: .*/, 'check: node -e "process.exit(3)"') });
  const result = runCli(fix.root, createArgs(fix, ["--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fast check failed/);
  assert.ok(!existsSync(join(fix.root, "widget", ".git")), "nothing is committed when the check is not green");
});

test("cli: refuses an override the stack does not declare", () => {
  const fix = miniCodeRoot();
  const result = runCli(fix.root, createArgs(fix, ["--base-path", "/widget/", "--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /no 'basePath' value to override/);
});

test("cli: --lane overrides the manifest lane and names the sentinel after it", () => {
  const fix = miniCodeRoot();
  const result = runCli(fix.root, createArgs(fix, ["--lane", "apps/api", "--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(fix.root, "widget", "apps", "api", "db.txt")));
  const parsed = parseYamlLite(readFileSync(join(fix.root, "widget", ".salgadinhos", "apps-api.yml"), "utf8"));
  assert.equal(parsed.lane, "apps/api");
});

test("cli: refuses a stack without an instantiate name (php deferred)", () => {
  const scratch = mkdtempSync(join(tmpdir(), "new-project-"));
  const result = runCli(REPO_ROOT, ["--stack", "php", "--name", "widget", "--to", join(scratch, "widget"), "--skip-check", "--skip-guard", "--skip-vendor"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /no instantiate\.name/);
});

test("cli: refuses a non-empty target unless --force", () => {
  const fix = miniCodeRoot();
  mkdirSync(join(fix.root, "widget"), { recursive: true });
  writeFileSync(join(fix.root, "widget", "keep.txt"), "occupied\n");
  const refused = runCli(fix.root, createArgs(fix, ["--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /not empty/);
  const forced = runCli(fix.root, createArgs(fix, ["--skip-check", "--skip-guard", "--skip-vendor", "--force"]));
  assert.equal(forced.status, 0, forced.stderr);
  assert.ok(existsSync(join(fix.root, "widget", "backend", "db.txt")));
});

const readPorts = (root) => JSON.parse(readFileSync(join(root, "widget", ".salgadinhos", "ports.json"), "utf8"));

test("cli: allocation writes all four explicit numbers into ports.json and the scaffold literals", () => {
  const fix = miniCodeRoot();
  const result = runCli(fix.root, createArgs(fix, ["--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 0, result.stderr);
  const ports = readPorts(fix.root);
  assert.deepEqual(Object.keys(ports), ["api", "web", "mysql", "frontendDev"]);
  assert.equal(ports.web, ports.api + 1);
  assert.equal(ports.mysql, ports.api + 2);
  assert.equal(ports.frontendDev, ports.api + 3);
  assert.ok(ports.api >= 8100 && ports.api <= 8290, `base in range, got ${ports.api}`);
  const lane = join(fix.root, "widget", "backend");
  assert.equal(readFileSync(join(lane, "port.txt"), "utf8"), `port ${ports.api}\n`);
  assert.equal(readFileSync(join(lane, "mysql.txt"), "utf8"), `mysql ${ports.mysql}\n`);
  assert.equal(readFileSync(join(lane, "fdev.txt"), "utf8"), `fdev ${ports.frontendDev}\n`);
  assert.deepEqual(JSON.parse(git(join(fix.root, "widget"), ["show", "HEAD:.salgadinhos/ports.json"])), ports, "the record is committed");
});

test("cli: --base fills all four, and a role flag overrides its role", () => {
  const fix = miniCodeRoot();
  const result = runCli(fix.root, createArgs(fix, ["--base", "8220", "--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readPorts(fix.root), { api: 8220, web: 8221, mysql: 8222, frontendDev: 8223 });
  assert.equal(readFileSync(join(fix.root, "widget", "backend", "port.txt"), "utf8"), "port 8220\n");

  const overridden = miniCodeRoot();
  const mixed = runCli(
    overridden.root,
    createArgs(overridden, ["--base", "8230", "--web-port", "9000", "--mysql-port", "9001", "--frontend-dev-port", "9002", "--skip-check", "--skip-guard", "--skip-vendor"]),
  );
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.deepEqual(readPorts(overridden.root), { api: 8230, web: 9000, mysql: 9001, frontendDev: 9002 });
});

test("cli: --port stays the API port and the rest of its block follows", () => {
  const fix = miniCodeRoot();
  const result = runCli(fix.root, createArgs(fix, ["--port", "8210", "--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readPorts(fix.root), { api: 8210, web: 8211, mysql: 8212, frontendDev: 8213 });
});

test("cli: a later lane adopts ports.json and a contradictory explicit number refuses", () => {
  const fix = miniCodeRoot();
  assert.equal(runCli(fix.root, createArgs(fix, ["--base", "8240", "--skip-check", "--skip-guard", "--skip-vendor"])).status, 0);
  const adopted = runCli(fix.root, createArgs(fix, ["--lane", "frontend", "--force", "--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(adopted.status, 0, adopted.stderr);
  assert.deepEqual(readPorts(fix.root), { api: 8240, web: 8241, mysql: 8242, frontendDev: 8243 });
  assert.equal(readFileSync(join(fix.root, "widget", "frontend", "port.txt"), "utf8"), "port 8240\n");

  const refused = runCli(fix.root, createArgs(fix, ["--lane", "frontend", "--force", "--mysql-port", "9000", "--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /contradicts/);
  assert.match(refused.stderr, /ports\.json/);

  const matched = runCli(fix.root, createArgs(fix, ["--lane", "frontend", "--force", "--port", "8240", "--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(matched.status, 0, matched.stderr);
});

test("cli: --force never reallocates an already-recorded block", () => {
  const fix = miniCodeRoot();
  assert.equal(runCli(fix.root, createArgs(fix, ["--base", "8100", "--skip-check", "--skip-guard", "--skip-vendor"])).status, 0);
  // The block is now committed by a sibling, so a fresh allocation would have to move up.
  const other = join(fix.root, "other");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, "occupancy.txt"), "occupied: 8100 8101 8102 8103\n");
  initGit(other);
  const forced = runCli(fix.root, createArgs(fix, ["--force", "--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(forced.status, 0, forced.stderr);
  assert.deepEqual(readPorts(fix.root), { api: 8100, web: 8101, mysql: 8102, frontendDev: 8103 });
});

test("cli: exhaustion aborts naming the range, the blocks in use and the override flags", () => {
  const all = Array.from({ length: 200 }, (_, index) => 8100 + index).join(" ");
  const fix = miniCodeRoot({ siblings: { other: `occupancy: ${all}\n` } });
  const result = runCli(fix.root, createArgs(fix, ["--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /8100.{0,4}8299/);
  assert.match(result.stderr, /8100, 8110/);
  assert.match(result.stderr, /--base/);
  assert.match(result.stderr, /--port/);
  assert.ok(!existsSync(join(fix.root, "widget", ".salgadinhos", "ports.json")), "no record is written on exhaustion");
});

test("cli: an explicit number overlapping a committed block warns and proceeds", () => {
  const fix = miniCodeRoot({ siblings: { other: "occupancy: 8100 8101 8102 8103\n" } });
  const result = runCli(fix.root, createArgs(fix, ["--port", "8100", "--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 0, result.stderr);
  assert.match(`${result.stdout}${result.stderr}`, /8100/);
  assert.match(`${result.stdout}${result.stderr}`, /overlap/i);
  assert.deepEqual(readPorts(fix.root), { api: 8100, web: 8101, mysql: 8102, frontendDev: 8103 });
});

test("cli: a port literal carrying the token is substituted before the name pass", () => {
  const fix = miniCodeRoot({
    manifest: `
entries: {}
instantiate:
  name: template
  lane: backend
  values:
    db:
      replacements:
        conn.txt:
          - /template
    mysqlPort:
      default: "3306"
      replacements:
        conn.txt:
          - "{{value}}/template"
`,
    files: { "conn.txt": "jdbc:mysql://localhost:3306/template\n" },
  });
  const result = runCli(fix.root, createArgs(fix, ["--db", "widget_db", "--mysql-port", "8112", "--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    readFileSync(join(fix.root, "widget", "backend", "conn.txt"), "utf8"),
    "jdbc:mysql://localhost:8112/widget_db\n",
  );
});

test("cli: a non-numeric port role override is refused", () => {
  const fix = miniCodeRoot({
    manifest: `
entries: {}
instantiate:
  name: template
  lane: backend
  values:
    mysqlPort:
      default: "3306"
      replacements:
        conn.txt:
          - "{{value}}"
`,
    files: { "conn.txt": "3306\n" },
  });
  const result = runCli(fix.root, createArgs(fix, ["--mysql-port", "abc", "--skip-check", "--skip-guard", "--skip-vendor"]));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--mysql-port must be a number/);
});

test("cli: installs the master guard through salgadinhos' installer after the commit", () => {
  const installer = 'import { writeFileSync } from "node:fs";\nwriteFileSync("ran.txt", process.argv.slice(2).join(" "));\n';
  const fix = miniCodeRoot({ installer });
  const result = runCli(fix.root, createArgs(fix, ["--skip-check"]));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(fix.root, "salgadinhos", "ran.txt"), "utf8"), `--install-repo ${join(fix.root, "widget")}`);
});

test("cli: vendors the worktree sweep before the first commit with no uncommitted copy", () => {
  const vendor = [
    'import { mkdirSync, writeFileSync } from "node:fs";',
    'import { dirname, join, resolve } from "node:path";',
    "const args = process.argv.slice(2);",
    'const at = args.indexOf("--vendor-sweep");',
    "if (at !== -1) {",
    "  const root = args[at + 1];",
    '  const files = { "tools/worktree-sweep.mjs": "// sweep\\n", "tools/worktree-sweep.test.mjs": "// test\\n" };',
    "  for (const [rel, body] of Object.entries(files)) {",
    "    const path = join(root, rel);",
    "    mkdirSync(dirname(path), { recursive: true });",
    "    writeFileSync(path, body);",
    "  }",
    "}",
    "",
  ].join("\n");
  const fix = miniCodeRoot({ installer: vendor });
  const result = runCli(fix.root, createArgs(fix, ["--skip-check"]));
  assert.equal(result.status, 0, result.stderr);
  const project = join(fix.root, "widget");
  const tracked = git(project, ["ls-tree", "-r", "--name-only", "HEAD"]).split("\n");
  assert.ok(tracked.includes("tools/worktree-sweep.mjs"), "the sweep module lands in the first commit");
  assert.ok(tracked.includes("tools/worktree-sweep.test.mjs"), "its planner test lands in the first commit");
  assert.equal(git(project, ["rev-list", "--count", "HEAD"]), "1", "everything lands in the one bootstrap commit");
  assert.equal(git(project, ["status", "--porcelain"]), "", "no vendored copy is left uncommitted");
});

// ---------------------------------------------------------------------------
// Root image composition and the project-root release template
// ---------------------------------------------------------------------------

// A two-scaffold code root (a backend and a frontend) plus the real project-template, so
// composition, the release files and a plain `docker build` exercise the same code paths a real
// stack does — with `FROM scratch` stages, so the build needs no network.
const MINI_BACK_MANIFEST = `
entries:
  Dockerfile: judgment
instantiate:
  name: template
  lane: backend
  dockerfile: Dockerfile
  runtime:
    base: scratch
    workdir: /app
    copy:
      - "/app.txt /app.txt"
    command: /app.txt
    port: "8080"
    system_packages: []
`;

const MINI_FRONT_MANIFEST = `
entries:
  Dockerfile: judgment
instantiate:
  name: template
  lane: frontend
  dockerfile: Dockerfile
  runtime:
    base: scratch
    copy:
      - "/index.html /index.html"
    port: "80"
`;

function composeCodeRoot() {
  const root = mkdtempSync(join(tmpdir(), "new-project-compose-"));
  const write = (rel, content) => {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  write("environments/miniback/.salgadinhos/manifest.yml", MINI_BACK_MANIFEST);
  write("environments/miniback/Dockerfile", "FROM scratch AS backend\nCOPY backend/app.txt /app.txt\n");
  write("environments/miniback/app.txt", "backend artifact\n");
  write("environments/minifront/.salgadinhos/manifest.yml", MINI_FRONT_MANIFEST);
  write("environments/minifront/Dockerfile", "FROM scratch AS frontend\nCOPY frontend/index.html /index.html\n");
  write("environments/minifront/index.html", "<!doctype html><title>app</title>\n");
  cpSync(join(REPO_ROOT, "project-template"), join(root, "environments", "project-template"), { recursive: true });
  initGit(join(root, "environments"));
  return root;
}

const composeArgs = (root, stack, extra = []) => [
  "--code-root", root, "--stack", stack, "--name", "widget",
  "--skip-check", "--skip-guard", "--skip-vendor", ...extra,
];

const projectDockerfile = (root) => readFileSync(join(root, "widget", "Dockerfile"), "utf8").replace(/\r\n/g, "\n");

test("composeRootDockerfile: a backend-only project gets the backend stage and one runtime", () => {
  const result = composeRootDockerfile({
    sources: [{ source: "miniback", stage: "backend", fragment: "FROM scratch AS backend\n", manifest: { instantiate: { runtime: { base: "scratch", workdir: "/app", copy: ["/a /a"], command: "/a", port: "8080", portEnv: "APP_PORT", systemPackages: [] } } } }],
  });
  assert.equal(result.pair, false);
  assert.match(result.text, /^FROM scratch AS backend$/m);
  assert.match(result.text, /^FROM scratch AS runtime$/m);
  assert.match(result.text, /COPY --from=backend \/a \/a/);
  assert.match(result.text, /^ENV APP_PORT=8080$/m, "the app's listen port is pinned to the image port");
  assert.doesNotMatch(result.text, /AS frontend/);
});

test("composeRootDockerfile: a frontend-only project gets the frontend stage and a static runtime", () => {
  const result = composeRootDockerfile({
    sources: [{ source: "minifront", stage: "frontend", fragment: "FROM scratch AS frontend\n", manifest: { instantiate: { runtime: { base: "scratch", workdir: null, copy: ["/i /i"], command: null, port: "80", systemPackages: [] } } } }],
  });
  assert.equal(result.pair, false);
  assert.equal(result.frontend, true);
  assert.match(result.text, /^FROM scratch AS frontend$/m);
  assert.match(result.text, /COPY --from=frontend \/i \/i/);
  assert.match(result.text, /COPY deploy\/spa\.conf \/etc\/nginx\/conf\.d\/default\.conf/, "a SPA-fallback site is installed");
  assert.doesNotMatch(result.text, /^CMD /m, "a static runtime needs no command");
});

test("composeRootDockerfile: a pair installs the backend's packages and runs both", () => {
  const result = composeRootDockerfile({
    sources: [
      { source: "miniback", stage: "backend", fragment: "FROM scratch AS backend\n", manifest: { instantiate: { runtime: { base: "scratch", workdir: "/app", copy: ["/a /a"], command: "/a", port: "8080", portEnv: "APP_PORT", systemPackages: ["nginx"] } } } },
      { source: "minifront", stage: "frontend", fragment: "FROM scratch AS frontend\n", manifest: { instantiate: { runtime: { base: "scratch", workdir: null, copy: ["/i /i"], command: null, port: "80", systemPackages: [] } } } },
    ],
  });
  assert.equal(result.pair, true);
  assert.match(result.text, /apt-get install -y --no-install-recommends nginx/);
  assert.match(result.text, /rm -rf \/var\/lib\/apt\/lists\/\* \/etc\/nginx\/sites-enabled\/default/, "the stock site is removed so ours owns port 80");
  assert.match(result.text, /COPY --from=backend \/a \/a/);
  assert.match(result.text, /COPY --from=frontend \/i \/i/);
  assert.match(result.text, /COPY deploy\/nginx\.conf/);
  assert.match(result.text, /^ENV APP_PORT=8080$/m);
  assert.match(result.text, /ENV APP_CMD="\/a"/);
  assert.match(result.text, /EXPOSE 80 8080/);
});

test("composeRootDockerfile: a backend declaring migrate runs it through the entrypoint before the app", () => {
  const backendRuntime = {
    base: "scratch",
    workdir: "/app",
    copy: ["/a /a"],
    command: "/a",
    migrate: "/migrate",
    port: "8080",
    portEnv: "APP_PORT",
    systemPackages: ["nginx"],
  };
  const single = composeRootDockerfile({
    sources: [{ source: "miniback", stage: "backend", fragment: "FROM scratch AS backend\n", manifest: { instantiate: { runtime: backendRuntime } } }],
  });
  assert.equal(single.entrypoint, true);
  assert.match(single.text, /^COPY deploy\/entrypoint\.sh \/usr\/local\/bin\/entrypoint\.sh$/m);
  assert.match(single.text, /^ENV APP_CMD="\/a"$/m);
  assert.match(single.text, /^ENV MIGRATE_CMD="\/migrate"$/m);
  assert.match(single.text, /^ENTRYPOINT \["sh", "\/usr\/local\/bin\/entrypoint\.sh"\]$/m);
  assert.doesNotMatch(single.text, /^CMD /m, "the entrypoint owns the backend start");

  const pair = composeRootDockerfile({
    sources: [
      { source: "miniback", stage: "backend", fragment: "FROM scratch AS backend\n", manifest: { instantiate: { runtime: backendRuntime } } },
      { source: "minifront", stage: "frontend", fragment: "FROM scratch AS frontend\n", manifest: { instantiate: { runtime: { base: "scratch", workdir: null, copy: ["/i /i"], command: null, port: "80", systemPackages: [] } } } },
    ],
  });
  assert.equal(pair.entrypoint, true);
  assert.match(pair.text, /^ENV APP_CMD="\/a"$/m);
  assert.match(pair.text, /^ENV MIGRATE_CMD="\/migrate"$/m);
  assert.match(pair.text, /^ENV PAIR=1$/m);
});

test("project-template entrypoint: runs MIGRATE_CMD before APP_CMD under set -e", () => {
  const entrypoint = readFileSync(join(REPO_ROOT, "project-template", "deploy", "entrypoint.sh"), "utf8");
  assert.match(entrypoint, /^set -e$/m);
  const migrateAt = entrypoint.indexOf('if [ -n "${MIGRATE_CMD}" ]');
  const appAt = entrypoint.indexOf('exec sh -c "${APP_CMD}"');
  assert.ok(migrateAt !== -1, "the entrypoint runs a declared migration command");
  assert.ok(appAt > migrateAt, "migrations run before the app starts");
});

test("composeRootDockerfile: refuses two backends or an unknown stage", () => {
  const backend = { source: "b", stage: "backend", fragment: "", manifest: { instantiate: { runtime: { base: "x", workdir: null, copy: ["/a /a"], command: "/a", port: null, systemPackages: [] } } } };
  assert.throws(() => composeRootDockerfile({ sources: [backend, { ...backend, source: "b2" }] }), /only one backend/);
  assert.throws(() => composeRootDockerfile({ sources: [{ ...backend, stage: "weird" }] }), /unknown stage/);
});

test("imageReference: defaults to luiznaac/<project> and honours --image", () => {
  assert.equal(imageReference({ name: "widget" }), "luiznaac/widget");
  assert.equal(imageReference({ name: "widget", override: "acme/api" }), "acme/api");
});

test("cli: a backend lane composes a root Dockerfile and the root release template", () => {
  const root = composeCodeRoot();
  const result = runCli(root, composeArgs(root, "miniback"));
  assert.equal(result.status, 0, result.stderr);

  const df = projectDockerfile(root);
  assert.match(df, /^FROM scratch AS backend$/m);
  assert.match(df, /^FROM scratch AS runtime$/m);
  assert.match(df, /^CMD \["sh", "-c", "\/app\.txt"\]$/m);

  assert.ok(existsSync(join(root, "widget", ".github", "workflows", "docker-publish.yml")), "the publish workflow lands at the root");
  assert.ok(existsSync(join(root, "widget", ".github", "release.yml")), "the notes config lands at the root");
  assert.ok(!existsSync(join(root, "widget", "scripts", "release.sh")), "the release script is not seeded - the create-release skill owns it");
  const workflow = readFileSync(join(root, "widget", ".github", "workflows", "docker-publish.yml"), "utf8");
  assert.match(workflow, /images: luiznaac\/widget/, "the image override is applied at the root");
  assert.ok(!existsSync(join(root, "widget", "backend", ".github", "workflows", "docker-publish.yml")), "no lane-local publish workflow");
});

test("cli: --image rewrites the root publish workflow's image reference", () => {
  const root = composeCodeRoot();
  assert.equal(runCli(root, composeArgs(root, "miniback", ["--image", "acme/widget-api"])).status, 0);
  const workflow = readFileSync(join(root, "widget", ".github", "workflows", "docker-publish.yml"), "utf8");
  assert.match(workflow, /images: acme\/widget-api/);
  assert.doesNotMatch(workflow, /luiznaac\/template/);
});

test("cli: creating the frontend lane after the backend completes (not overwrites) the root file", () => {
  const root = composeCodeRoot();
  assert.equal(runCli(root, composeArgs(root, "miniback")).status, 0);
  assert.equal(runCli(root, composeArgs(root, "minifront", ["--force"])).status, 0);

  const df = projectDockerfile(root);
  assert.match(df, /^FROM scratch AS backend$/m, "the backend stage survives");
  assert.match(df, /^FROM scratch AS frontend$/m, "the frontend stage is added");
  assert.match(df, /^FROM scratch AS runtime$/m);
  assert.match(df, /COPY --from=frontend \/index\.html \/index\.html/);
  assert.ok(existsSync(join(root, "widget", "deploy", "nginx.conf")), "the paired runtime's nginx site is added");
  assert.ok(existsSync(join(root, "widget", "deploy", "entrypoint.sh")), "the paired runtime's entrypoint is added");

  const before = df;
  assert.equal(runCli(root, composeArgs(root, "minifront", ["--force"])).status, 0);
  assert.equal(projectDockerfile(root), before, "re-running the same lane is idempotent");
});

test("cli: the release template is not clobbered by a second lane", () => {
  const root = composeCodeRoot();
  assert.equal(runCli(root, composeArgs(root, "miniback")).status, 0);
  const workflowPath = join(root, "widget", ".github", "workflows", "docker-publish.yml");
  const edited = `${readFileSync(workflowPath, "utf8")}\n# project-local edit\n`;
  writeFileSync(workflowPath, edited);
  assert.equal(runCli(root, composeArgs(root, "minifront", ["--force"])).status, 0);
  assert.equal(readFileSync(workflowPath, "utf8"), edited, "a project-owned release file is left alone");
});

// The real scaffolds are read through a junction so the code root is a scratch dir with no
// siblings to collide with.
// ---------------------------------------------------------------------------
// Committed manifests and the real scaffolds
// ---------------------------------------------------------------------------

function realCodeRoot() {
  const root = mkdtempSync(join(tmpdir(), "new-project-real-"));
  symlinkSync(REPO_ROOT, join(root, "environments"), "junction");
  return root;
}

function assertCreatedDocs(lane, name) {
  assert.match(readFileSync(join(lane, "README.md"), "utf8"), new RegExp(`^# ${name}$`, "m"), "the README H1 is the project name");
  assert.ok(existsSync(join(lane, "CONTEXT.md")), "the domain-glossary stub is copied");
}

test("committed manifests: the live scaffolds declare the creation data", () => {
  const kotlin = loadManifest(join(REPO_ROOT, "kotlin", ".salgadinhos", "manifest.yml")).instantiate;
  assert.equal(kotlin.lane, "backend");
  assert.equal(kotlin.check, "./gradlew clean build");
  assert.equal(kotlin.dockerfile, "Dockerfile", "the creation-only fragment is declared");
  assert.equal(kotlin.runtime.base, "eclipse-temurin:21-jre", "the backend runtime base is declared");
  assert.equal(kotlin.runtime.command, "/opt/app/bin/application");
  assert.equal(kotlin.runtime.portEnv, "KTOR_PORT", "the in-image listen port is pinned via the app's env var");
  assert.deepEqual(kotlin.runtime.systemPackages, ["nginx"], "a paired image installs nginx");
  assert.deepEqual(kotlin.keep, [".salgadinhos/manifest.yml", "config/detekt/config.yml", "gradlew", "gradlew.bat"]);
  assert.deepEqual(Object.keys(kotlin.values).sort(), ["db", "mysqlPort", "port"]);
  assert.deepEqual(kotlin.values.db.replacements[".env.example"], ["MYSQL_DATABASE=template"]);
  assert.equal(kotlin.values.port.default, "8080");
  assert.equal(kotlin.values.mysqlPort.default, "3306");

  const python = loadManifest(join(REPO_ROOT, "python", ".salgadinhos", "manifest.yml")).instantiate;
  assert.equal(python.lane, "backend");
  assert.equal(python.check, "uv run poe check");
  assert.equal(python.dockerfile, "Dockerfile", "the creation-only fragment is declared");
  assert.equal(python.runtime.base, "ghcr.io/astral-sh/uv:python3.12-bookworm-slim");
  assert.match(python.runtime.command, /template\.application\.boot$/, "the command carries the name token");
  assert.equal(python.runtime.migrate, ".venv/bin/alembic upgrade head", "the boot migration command is declared");
  assert.ok(python.runtime.copy.includes("/app/alembic.ini /app/alembic.ini"), "the migration config ships in the runtime stage");
  assert.ok(python.runtime.copy.includes("/app/migrations /app/migrations"), "the migration tree ships in the runtime stage");
  assert.equal(python.runtime.portEnv, "HTTP_PORT", "the in-image listen port is pinned via the app's env var");
  assert.deepEqual(python.keep, []);
  assert.deepEqual(Object.keys(python.values).sort(), ["db", "mysqlPort", "port"]);
  assert.equal(python.values.port.default, "8080");
  assert.equal(python.values.mysqlPort.default, "3306");

  const react = loadManifest(join(REPO_ROOT, "react", ".salgadinhos", "manifest.yml")).instantiate;
  assert.equal(react.lane, "frontend");
  assert.equal(react.check, "npm ci && npm run check");
  assert.equal(react.dockerfile, "Dockerfile", "the creation-only fragment is declared");
  assert.equal(react.runtime.base, "nginx:1.27-alpine", "a frontend-only runtime is the static server");
  assert.deepEqual(react.runtime.copy, ["/fe/dist /usr/share/nginx/html"]);
  assert.deepEqual(react.keep, []);
  assert.deepEqual(Object.keys(react.values), ["port", "frontendDevPort", "basePath"]);
  assert.equal(react.values.port.default, "8080");
  assert.equal(react.values.frontendDevPort.default, "5273");
  assert.equal(react.values.basePath.style, "whole", "the base path override is the full path");
});

test("committed scaffolds: README and CONTEXT are judgment entries and the stack topics are declared", () => {
  for (const stack of ["kotlin", "python", "react", "php"]) {
    const manifest = loadManifest(join(REPO_ROOT, stack, ".salgadinhos", "manifest.yml"));
    assert.equal(manifest.entries["README.md"]?.class, "judgment", `${stack}: README is a judgment entry`);
    assert.equal(manifest.entries["CONTEXT.md"]?.class, "judgment", `${stack}: CONTEXT is a judgment entry`);
    assert.ok(manifest.topics.length >= 1, `${stack}: declares its stack topics`);
    assert.ok(existsSync(join(REPO_ROOT, stack, "README.md")), `${stack}: ships README.md`);
    assert.ok(existsSync(join(REPO_ROOT, stack, "CONTEXT.md")), `${stack}: ships CONTEXT.md`);
  }
});

test("committed scaffolds: every README carries the frozen headings, literal commands and resolving doc links", () => {
  for (const stack of ["kotlin", "python", "react", "php"]) {
    const readme = readFileSync(join(REPO_ROOT, stack, "README.md"), "utf8").replace(/\r\n/g, "\n");
    const headings = [...readme.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    const spine = headings.filter((heading) => ["Quickstart", "Checks", "Docs"].includes(heading));
    assert.deepEqual(spine, ["Quickstart", "Checks", "Docs"], `${stack}: the three frozen headings, in order`);
    for (const [, fence] of readme.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
      assert.ok(!/<[A-Z][A-Z0-9_]*>/.test(fence), `${stack}: no placeholder command inside a fence`);
      assert.ok(!/\$YOUR_/.test(fence), `${stack}: no placeholder variable inside a fence`);
    }
    for (const [, target] of readme.matchAll(/\]\((?!https?:)([^)#]+)\)/g)) {
      assert.ok(existsSync(join(REPO_ROOT, stack, target)), `${stack}: README link resolves: ${target}`);
    }
  }
});

test("committed scaffolds: ## Docs indexes only the slots that exist at birth", () => {
  const allowed = new Set(["docs/code-map.md", "AGENTS.md", "CONTEXT.md", "CODING_STANDARDS.md"]);
  for (const stack of ["kotlin", "python", "react", "php"]) {
    const readme = readFileSync(join(REPO_ROOT, stack, "README.md"), "utf8").replace(/\r\n/g, "\n");
    const section = readme.split(/^## /m).find((part) => part.startsWith("Docs\n"));
    assert.ok(section, `${stack}: has a ## Docs section`);
    for (const [, target] of section.matchAll(/\]\(([^)]+)\)/g)) {
      assert.ok(allowed.has(target), `${stack}: ## Docs links a birth slot, not ${target}`);
    }
  }
});

test("committed scaffolds: every AGENTS.md carries the resolving links-only ## Documentation index", () => {
  const files = [
    join(REPO_ROOT, "AGENTS.md"),
    ...["kotlin", "python", "react", "php"].map((stack) => join(REPO_ROOT, stack, "AGENTS.md")),
  ];
  for (const file of files) {
    const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const section = text.split(/^## /m).find((part) => part.startsWith("Documentation\n"));
    assert.ok(section, `${file}: has a ## Documentation section`);
    assert.match(section, /documentation-standard\.md/, `${file}: points at the standard`);
    assert.match(
      section,
      /\]\(https:\/\/github\.com\/luiznaac\/salgadinhos\/blob\/master\//,
      `${file}: the standard link is absolute`,
    );
  }
});

test("committed manifests: compose and env files are judgment entries and stale literals are gone", () => {
  for (const stack of ["kotlin", "python"]) {
    const manifest = loadManifest(join(REPO_ROOT, stack, ".salgadinhos", "manifest.yml"));
    assert.equal(manifest.entries["docker-compose.yml"].class, "judgment", `${stack}: compose is a judgment entry`);
    assert.equal(manifest.entries[".env.example"].class, "judgment", `${stack}: the env example is a judgment entry`);
  }
  const kotlin = loadManifest(join(REPO_ROOT, "kotlin", ".salgadinhos", "manifest.yml")).instantiate;
  assert.ok(
    !("integrationTest/src/test/kotlin/dev/agner/template/integrationTest/config/HttpRequestService.kt" in
      kotlin.values.port.replacements),
    "the harness derives its port now, so the HttpRequestService literal is gone",
  );
  const python = loadManifest(join(REPO_ROOT, "python", ".salgadinhos", "manifest.yml")).instantiate;
  assert.ok(!("Dockerfile" in python.values.port.replacements), "the container-internal Dockerfile port is gone");
  assert.ok(!("pyproject.toml" in python.values.port.replacements), "the stale pyproject --port literal is gone");
});

test("committed scaffolds: each stack ships a build-stage Dockerfile fragment classified as a judgment port", () => {
  const fragments = {
    kotlin: { stage: "backend", artifact: /:application:installDist/ },
    python: { stage: "backend", artifact: /uv sync --frozen --no-dev/ },
    react: { stage: "frontend", artifact: /npm run build/ },
  };
  for (const [stack, spec] of Object.entries(fragments)) {
    const manifest = loadManifest(join(REPO_ROOT, stack, ".salgadinhos", "manifest.yml"));
    assert.equal(
      manifest.entries["Dockerfile"]?.class,
      "judgment",
      `${stack}: the Dockerfile fragment is a judgment port, never a mechanical overwrite`,
    );
    const dockerfile = readFileSync(join(REPO_ROOT, stack, "Dockerfile"), "utf8").replace(/\r\n/g, "\n");
    assert.match(dockerfile, new RegExp(`^FROM .+ AS ${spec.stage}$`, "m"), `${stack}: declares the ${spec.stage} stage`);
    assert.match(dockerfile, spec.artifact, `${stack}: the fragment produces its artifact`);
  }
  const python = readFileSync(join(REPO_ROOT, "python", "Dockerfile"), "utf8").replace(/\r\n/g, "\n");
  assert.doesNotMatch(python, /^CMD\b/m, "python keeps no competing runtime: the fragment is build-only");
  assert.doesNotMatch(python, /^FROM python:/m, "python keeps no competing runtime stage");
});

test("committed manifests: every declared literal exists in the file it names", () => {
  for (const stack of ["kotlin", "python", "react"]) {
    const { values } = loadManifest(join(REPO_ROOT, stack, ".salgadinhos", "manifest.yml")).instantiate;
    for (const [key, spec] of Object.entries(values)) {
      for (const [file, literals] of Object.entries(spec.replacements)) {
        const abs = join(REPO_ROOT, stack, file);
        assert.ok(existsSync(abs), `${stack}: values.${key} names a missing file ${file}`);
        const text = readFileSync(abs, "utf8");
        for (const literal of literals) {
          const searchable =
            literal.includes("{{value}}") && spec.default !== undefined
              ? fillValue(literal, spec.default)
              : literal;
          assert.ok(text.includes(searchable), `${stack}: values.${key} declares '${literal}', absent from ${file}`);
        }
      }
    }
  }
});

test("real scaffold: kotlin creates a renamed lane with the manifest copy and the sentinel", () => {
  const root = realCodeRoot();
  const result = runCli(root, ["--code-root", root, "--stack", "kotlin", "--name", "widget", "--skip-check", "--skip-guard", "--skip-vendor"]);
  assert.equal(result.status, 0, result.stderr);
  const lane = join(root, "widget", "backend");
  assertCreatedDocs(lane, "widget");
  assert.match(readFileSync(join(lane, "settings.gradle.kts"), "utf8"), /rootProject\.name = "widget"/);
  assert.match(readFileSync(join(lane, "build.gradle.kts"), "utf8"), /group = "dev\.agner\.widget"/);
  assert.match(readFileSync(join(lane, "docker-compose.yml"), "utf8"), /MYSQL_DATABASE=widget/);
  assert.match(readFileSync(join(lane, ".env.example"), "utf8"), /MYSQL_DATABASE=widget/);
  assert.ok(!existsSync(join(lane, "Dockerfile")), "the creation-only backend fragment stays out of the lane");
  assert.ok(existsSync(join(lane, "usecase", "src", "main", "kotlin", "dev", "agner", "widget", "usecase", "commons", "CommonExtensions.kt")));
  assert.match(readFileSync(join(lane, "config", "detekt", "config.yml"), "utf8"), /licenseTemplateFile: 'license\.template'/, "keep files are untouched");
  assert.match(readFileSync(join(lane, "gradlew"), "utf8"), /Groovy template/, "keep files are untouched");
  if (process.platform !== "win32") {
    assert.notEqual(statSync(join(lane, "gradlew")).mode & 0o111, 0, "the committed wrapper is executable");
  }
  const scaffold = loadManifest(join(REPO_ROOT, "kotlin", ".salgadinhos", "manifest.yml"));
  const expectedEntries = Object.fromEntries(
    Object.values(scaffold.entries)
      .filter((entry) => entry.file !== scaffold.instantiate.dockerfile)
      .map((entry) => {
        const file = laneSidePath(entry.file, scaffold.instantiate.name, "widget");
        return [file, { ...entry, file }];
      }),
  );
  assert.deepEqual(loadManifest(join(lane, ".salgadinhos", "manifest.yml")).entries, expectedEntries);
  assert.equal(readFileSync(join(root, "widget", ".salgadinhos", "backend.yml"), "utf8").includes("source: kotlin"), true);
});

test("real scaffold: python creates a renamed lane", () => {
  const root = realCodeRoot();
  const result = runCli(root, ["--code-root", root, "--stack", "python", "--name", "widget", "--skip-check", "--skip-guard", "--skip-vendor"]);
  assert.equal(result.status, 0, result.stderr);
  const lane = join(root, "widget", "backend");
  assertCreatedDocs(lane, "widget");
  assert.ok(existsSync(join(lane, "src", "widget", "application", "boot.py")));
  const pyproject = readFileSync(join(lane, "pyproject.toml"), "utf8");
  assert.match(pyproject, /^name = "widget"/m);
  assert.match(pyproject, /packages = \["src\/widget"\]/);
  assert.match(pyproject, /root_package = "widget"/);
  assert.match(readFileSync(join(lane, "uv.lock"), "utf8"), /^name = "widget"$/m);
  assert.match(readFileSync(join(lane, ".env.example"), "utf8"), /MYSQL__DATABASE=widget/);
  assert.ok(!existsSync(join(lane, "Dockerfile")), "the creation-only backend fragment stays out of the lane");
});

test("real scaffold: react creates a renamed lane with scoped dependency metadata and the sandbox install pointer", () => {
  const root = realCodeRoot();
  const result = runCli(root, ["--code-root", root, "--stack", "react", "--name", "widget", "--skip-check", "--skip-guard", "--skip-vendor"]);
  assert.equal(result.status, 0, result.stderr);
  const lane = join(root, "widget", "frontend");
  assertCreatedDocs(lane, "widget");
  assert.equal(JSON.parse(readFileSync(join(lane, "package.json"), "utf8")).name, "widget-fe");
  assert.equal(JSON.parse(readFileSync(join(lane, "package-lock.json"), "utf8")).name, "widget-fe");
  assert.match(readFileSync(join(lane, "package-lock.json"), "utf8"), /"node_modules\/@vitejs\/plugin-react"/);
  assert.match(readFileSync(join(lane, "vite.config.ts"), "utf8"), /"\/widget\/"/);
  assert.ok(!existsSync(join(lane, "Dockerfile")), "the creation-only frontend fragment stays out of the lane");
  const ports = JSON.parse(readFileSync(join(root, "widget", ".salgadinhos", "ports.json"), "utf8"));
  const env = readFileSync(join(lane, ".env.example"), "utf8");
  assert.match(env, new RegExp(`VITE_API_TARGET=http://localhost:${ports.api}`));
  assert.match(env, new RegExp(`^FRONTEND_DEV_PORT=${ports.frontendDev}$`, "m"));
  assert.match(readFileSync(join(lane, "index.html"), "utf8"), /<title>widget<\/title>/);
  const agents = readFileSync(join(lane, "AGENTS.md"), "utf8");
  assert.ok(
    agents.includes(
      "node <salgadinhos>/adapters/sandbox/run.mjs --stack node --workspace <repo-root> -- npm --prefix frontend ci",
    ),
    "the generated lane carries the sandbox install command",
  );
  assert.equal(readFileSync(join(root, "widget", ".salgadinhos", "frontend.yml"), "utf8").includes("source: react"), true);
});

test("real scaffold: kotlin takes --port and --mysql-port into every host-side literal", () => {
  const root = realCodeRoot();
  const result = runCli(root, [
    "--code-root", root, "--stack", "kotlin", "--name", "widget",
    "--port", "8110", "--mysql-port", "8112", "--skip-check", "--skip-guard", "--skip-vendor",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const lane = join(root, "widget", "backend");
  const env = readFileSync(join(lane, ".env.example"), "utf8");
  assert.match(env, /^KTOR_PORT=8110$/m);
  assert.match(env, /^MYSQL_PORT=8112$/m);
  const app = readFileSync(join(lane, "application", "src", "main", "resources", "application.yaml"), "utf8");
  assert.match(app, /\$\{KTOR_PORT:8110\}/);
  assert.match(app, /\$\{MYSQL_PORT:8112\}/);
  assert.match(readFileSync(join(lane, "docker-compose.yml"), "utf8"), /\$\{MYSQL_PORT:-8112\}:3306/);
  const endpoint = join(lane, "persistence", "src", "main", "kotlin", "dev", "agner", "widget", "persistence", "configuration", "MySqlEndpoint.kt");
  assert.match(readFileSync(endpoint, "utf8"), /DEFAULT_MYSQL_PORT = 8112/);
  const endpointTest = join(lane, "persistence", "src", "test", "kotlin", "dev", "agner", "widget", "persistence", "configuration", "MySqlEndpointTest.kt");
  assert.match(readFileSync(endpointTest, "utf8"), /shouldBe 8112/);
});

test("real scaffold: python takes --port and --mysql-port into every host-side literal", () => {
  const root = realCodeRoot();
  const result = runCli(root, [
    "--code-root", root, "--stack", "python", "--name", "widget",
    "--port", "8130", "--mysql-port", "8132", "--skip-check", "--skip-guard", "--skip-vendor",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const lane = join(root, "widget", "backend");
  const env = readFileSync(join(lane, ".env.example"), "utf8");
  assert.match(env, /^HTTP_PORT=8130$/m);
  assert.match(env, /^MYSQL__PORT=8132$/m);
  assert.match(env, /GATEWAYS__APP__HOST=http:\/\/localhost:8130/);
  const settings = readFileSync(join(lane, "src", "widget", "application", "settings.py"), "utf8");
  assert.match(settings, /http_port: int = 8130/);
  assert.match(settings, /port: int = 8132/);
  assert.match(readFileSync(join(lane, "docker-compose.yml"), "utf8"), /\$\{MYSQL__PORT:-8132\}:3306/);
  const testHost = readFileSync(join(lane, "tests", "unit", "test_app_host.py"), "utf8");
  assert.match(testHost, /settings.http_port == 8130/);
  assert.match(testHost, /settings.mysql.port == 8132/);
});

test("real scaffold: react takes --port and --frontend-dev-port into the Vite config", () => {
  const root = realCodeRoot();
  const result = runCli(root, [
    "--code-root", root, "--stack", "react", "--name", "widget",
    "--port", "8110", "--frontend-dev-port", "8113", "--skip-check", "--skip-guard", "--skip-vendor",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const lane = join(root, "widget", "frontend");
  const env = readFileSync(join(lane, ".env.example"), "utf8");
  assert.match(env, /VITE_API_TARGET=http:\/\/localhost:8110/);
  assert.match(env, /^FRONTEND_DEV_PORT=8113$/m);
  const vite = readFileSync(join(lane, "vite.config.ts"), "utf8");
  assert.match(vite, /FRONTEND_DEV_PORT \?\? 8113/);
  assert.match(vite, /VITE_API_TARGET \?\? "http:\/\/localhost:8110"/);
});

// ---------------------------------------------------------------------------
// Real scaffolds: composition into the project-root image
// ---------------------------------------------------------------------------

test("compose (real): kotlin creates a backend-only root image with its runtime", () => {
  const root = realCodeRoot();
  assert.equal(runCli(root, ["--code-root", root, "--stack", "kotlin", "--name", "widget", "--skip-check", "--skip-guard", "--skip-vendor"]).status, 0);
  const df = projectDockerfile(root);
  assert.match(df, /^FROM eclipse-temurin:21-jdk AS backend$/m, "the kotlin build stage");
  assert.match(df, /^FROM eclipse-temurin:21-jre AS runtime$/m, "the shared backend runtime base");
  assert.match(df, /COPY --from=backend \/app\/application\/build\/install\/application\/ \/opt\/app\//);
  assert.match(df, /^ENV KTOR_PORT=8080$/m, "the app is pinned to the image port");
  assert.match(df, /^CMD \["sh", "-c", "\/opt\/app\/bin\/application"\]$/m);
  assert.doesNotMatch(df, /MIGRATE_CMD|ENTRYPOINT/, "a stack with no migration step starts unchanged");
  assert.ok(!/AS frontend/.test(df), "no frontend stage without a frontend lane");
  const lane = join(root, "widget", "backend");
  assert.ok(!existsSync(join(lane, "Dockerfile")), "the fragment stays out of the lane");
  assert.ok(!existsSync(join(lane, ".github", "workflows", "docker-publish.yml")), "no lane-local publish workflow");
  assert.ok(!existsSync(join(REPO_ROOT, "kotlin", ".github", "workflows", "docker-publish.yml")), "the dead scaffold workflow is retired");
});

test("compose (real): python creates a backend-only root image with its uv runtime", () => {
  const root = realCodeRoot();
  assert.equal(runCli(root, ["--code-root", root, "--stack", "python", "--name", "widget", "--skip-check", "--skip-guard", "--skip-vendor"]).status, 0);
  const df = projectDockerfile(root);
  assert.match(df, /^FROM ghcr\.io\/astral-sh\/uv:python3\.12-bookworm-slim AS backend$/m, "the python build stage");
  assert.match(df, /^FROM ghcr\.io\/astral-sh\/uv:python3\.12-bookworm-slim AS runtime$/m, "the uv runtime base");
  assert.match(df, /COPY --from=backend \/app\/\.venv \/app\/\.venv/);
  assert.match(df, /COPY --from=backend \/app\/alembic\.ini \/app\/alembic\.ini/);
  assert.match(df, /COPY --from=backend \/app\/migrations \/app\/migrations/);
  assert.match(df, /^ENV HTTP_PORT=8080$/m, "the app is pinned to the image port");
  assert.match(df, /^COPY deploy\/entrypoint\.sh \/usr\/local\/bin\/entrypoint\.sh$/m);
  assert.match(df, /^ENV APP_CMD="\.venv\/bin\/python -m widget\.application\.boot"$/m, "the boot target is renamed to the project");
  assert.match(df, /^ENV MIGRATE_CMD="\.venv\/bin\/alembic upgrade head"$/m, "the boot migration command is injected");
  assert.match(df, /^ENTRYPOINT \["sh", "\/usr\/local\/bin\/entrypoint\.sh"\]$/m);
  assert.doesNotMatch(df, /^CMD /m, "the entrypoint owns the backend start");
  const entrypoint = readFileSync(join(root, "widget", "deploy", "entrypoint.sh"), "utf8");
  assert.ok(entrypoint.indexOf('if [ -n "${MIGRATE_CMD}" ]') < entrypoint.indexOf('exec sh -c "${APP_CMD}"'));
  assert.ok(existsSync(join(root, "widget", ".github", "workflows", "docker-publish.yml")));
  assert.ok(!existsSync(join(root, "widget", "scripts", "release.sh")), "the release script is not seeded - the create-release skill owns it");
  assert.ok(!existsSync(join(REPO_ROOT, "python", ".github", "workflows", "docker-publish.yml")), "the dead scaffold workflow is retired");
});

test("compose (real): react creates a frontend-only root image served by nginx", () => {
  const root = realCodeRoot();
  assert.equal(runCli(root, ["--code-root", root, "--stack", "react", "--name", "widget", "--skip-check", "--skip-guard", "--skip-vendor"]).status, 0);
  const df = projectDockerfile(root);
  assert.match(df, /^FROM node:22-slim AS frontend$/m, "the react build stage");
  assert.match(df, /^FROM nginx:1\.27-alpine AS runtime$/m, "the static runtime base");
  assert.match(df, /COPY --from=frontend \/fe\/dist \/usr\/share\/nginx\/html/);
  assert.match(df, /COPY deploy\/spa\.conf \/etc\/nginx\/conf\.d\/default\.conf/, "a SPA-fallback site is installed");
  assert.ok(existsSync(join(root, "widget", "deploy", "spa.conf")), "the SPA site is copied into the project");
  assert.ok(!/AS backend/.test(df), "no backend stage without a backend lane");
  assert.ok(existsSync(join(root, "widget", ".github", "workflows", "docker-publish.yml")));
  assert.ok(!existsSync(join(root, "widget", "frontend", ".github", "workflows", "docker-publish.yml")));
});

test("compose (real): creating the react lane after kotlin composes the paired image", () => {
  const root = realCodeRoot();
  assert.equal(runCli(root, ["--code-root", root, "--stack", "kotlin", "--name", "widget", "--skip-check", "--skip-guard", "--skip-vendor"]).status, 0);
  assert.equal(runCli(root, ["--code-root", root, "--stack", "react", "--name", "widget", "--force", "--skip-check", "--skip-guard", "--skip-vendor"]).status, 0);

  const df = projectDockerfile(root);
  assert.match(df, /^FROM eclipse-temurin:21-jdk AS backend$/m);
  assert.match(df, /^FROM node:22-slim AS frontend$/m);
  assert.match(df, /^FROM eclipse-temurin:21-jre AS runtime$/m, "the pair runs on the backend base");
  assert.match(df, /apt-get install -y --no-install-recommends nginx/);
  assert.match(df, /rm -rf \/var\/lib\/apt\/lists\/\* \/etc\/nginx\/sites-enabled\/default/);
  assert.match(df, /COPY --from=backend \/app\/application\/build\/install\/application\/ \/opt\/app\//);
  assert.match(df, /COPY --from=frontend \/fe\/dist \/usr\/share\/nginx\/html/);
  assert.match(df, /^ENV KTOR_PORT=8080$/m);
  assert.match(df, /ENTRYPOINT \["sh", "\/usr\/local\/bin\/entrypoint\.sh"\]/);
  assert.ok(existsSync(join(root, "widget", "deploy", "nginx.conf")));
  assert.ok(existsSync(join(root, "widget", "deploy", "entrypoint.sh")));
});

test("compose (real): a --lane override normalizes the fragment's COPY paths, never its stage name", () => {
  const root = realCodeRoot();
  assert.equal(runCli(root, ["--code-root", root, "--stack", "kotlin", "--name", "widget", "--lane", "api", "--skip-check", "--skip-guard", "--skip-vendor"]).status, 0);
  const df = projectDockerfile(root);
  assert.match(df, /^COPY api\/ \.\/$/m, "the COPY operand follows the lane");
  assert.doesNotMatch(df, /^COPY backend\/ /m, "the default lane prefix is gone from COPY lines");
  assert.match(df, /^FROM eclipse-temurin:21-jdk AS backend$/m, "the stage name is untouched");
});

// ---------------------------------------------------------------------------
// Lane-dir root workflows, pre-commit composition, root docs and worktree resolution
// ---------------------------------------------------------------------------

function monorepoCodeRoot() {
  const root = mkdtempSync(join(tmpdir(), "new-project-monorepo-"));
  const write = (rel, content) => {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  const backendCi = `name: CI

on:
  push:
    branches: [master]
  pull_request:

jobs:
  python:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - run: uv run poe check
`;
  const frontendCi = `name: CI

on:
  push:
    branches: [master]
  pull_request:

jobs:
  react:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: package-lock.json
      - run: npm ci
`;
  const guard = `repos:
  - repo: https://github.com/pre-commit/pre-commit-hooks
    rev: v6.0.0
    hooks:
      - id: no-commit-to-branch
        args: [--branch, master, --branch, main]
`;
  write(
    "environments/miniback/.salgadinhos/manifest.yml",
    "entries: {}\ninstantiate:\n  name: template\n  lane: backend\n",
  );
  write("environments/miniback/.github/workflows/ci.yml", backendCi);
  write(
    "environments/miniback/.pre-commit-config.yaml",
    `${guard}
  - repo: local
    hooks:
      - id: test
        name: test (pytest)
        entry: sh -c 'uv run poe test'
        language: system
        files: '\\.py$'
        pass_filenames: false
`,
  );
  write("environments/miniback/AGENTS.md", "# AGENTS.md\n");
  write("environments/miniback/docs/code-map.md", "# backend map\n");
  write(
    "environments/minifront/.salgadinhos/manifest.yml",
    "entries: {}\ninstantiate:\n  name: template\n  lane: frontend\n",
  );
  write("environments/minifront/.github/workflows/ci.yml", frontendCi);
  write(
    "environments/minifront/.pre-commit-config.yaml",
    `${guard}
  - repo: local
    hooks:
      - id: test
        name: test (vitest)
        entry: sh -c 'npm test'
        language: system
        files: '\\.(ts|tsx)$'
        pass_filenames: false
`,
  );
  write("environments/minifront/AGENTS.md", "# AGENTS.md\n");
  write("environments/minifront/docs/code-map.md", "# frontend map\n");
  write(
    "salgadinhos/skills/new-project/lib/root-docs.mjs",
    `import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const root = args[args.indexOf("--root") + 1];
const lanes = [];
for (let i = 0; i < args.length; i++) if (args[i] === "--lane") lanes.push(args[++i]);
mkdirSync(join(root, "docs"), { recursive: true });
writeFileSync(join(root, "docs", "code-map.md"), "| Lane | Map |\\n| --- | --- |\\n" + lanes.map((l) => "| " + l + " | " + l + "/docs/code-map.md |").join("\\n") + "\\n");
writeFileSync(join(root, "AGENTS.md"), "## Code map\\n\\n" + lanes.map((l) => "- [" + l + "](" + l + "/docs/code-map.md)").join("\\n") + "\\n");
`,
  );
  initGit(join(root, "environments"));
  return root;
}

test("cli: a lane-dir monorepo seeds root CI, pre-commit and root code-map commits", () => {
  const root = monorepoCodeRoot();
  const args = (stack, extra = []) => [
    "--code-root", root, "--stack", stack, "--name", "widget",
    "--skip-check", "--skip-guard", "--skip-vendor", ...extra,
  ];
  assert.equal(runCli(root, args("miniback")).status, 0);
  const second = runCli(root, args("minifront", ["--force"]));
  assert.equal(second.status, 0, second.stderr);
  const project = join(root, "widget");

  const ci = readFileSync(join(project, ".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /^  backend:$/m);
  assert.match(ci, /^  frontend:$/m);
  assert.match(ci, /^        working-directory: backend$/m);
  assert.match(ci, /^        working-directory: frontend$/m);
  assert.match(ci, /cache-dependency-path: frontend\/package-lock\.json/);
  assert.match(ci, /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/);
  assert.ok(!existsSync(join(project, "backend/.github/workflows/ci.yml")));
  assert.ok(!existsSync(join(project, "frontend/.github/workflows/ci.yml")));

  const preCommit = readFileSync(join(project, ".pre-commit-config.yaml"), "utf8");
  assert.equal(preCommit.split("id: no-commit-to-branch").length - 1, 1, "guard hook appears once");
  assert.match(preCommit, /entry: sh -c 'cd backend && uv run poe test'/);
  assert.match(preCommit, /entry: sh -c 'cd frontend && npm test'/);
  assert.match(preCommit, /files: '\^backend\/\.\*\\\.py\$'/);
  assert.match(preCommit, /files: '\^frontend\/\.\*\\\.\(ts\|tsx\)\$'/);
  assert.match(preCommit, /id: frontend-test/);

  const tracked = git(project, ["ls-tree", "-r", "--name-only", "HEAD"]).split("\n");
  assert.ok(tracked.includes("AGENTS.md"));
  assert.ok(tracked.includes("docs/code-map.md"));
  assert.match(readFileSync(join(project, "AGENTS.md"), "utf8"), /backend/);
  assert.match(readFileSync(join(project, "AGENTS.md"), "utf8"), /frontend/);
  assert.equal(git(project, ["status", "--porcelain"]), "");
});

test("resolveRoots: a linked worktree resolves to the main checkout's family root", () => {
  const root = mkdtempSync(join(tmpdir(), "new-project-worktree-"));
  const main = join(root, "environments");
  mkdirSync(join(main, "tools"), { recursive: true });
  writeFileSync(join(main, "tools", "new-project.mjs"), "// stub\n");
  initGit(main);
  const tree = join(root, ".worktrees", "environments-feature");
  mkdirSync(dirname(tree), { recursive: true });
  git(main, ["worktree", "add", "-q", "-b", "feature", tree]);
  const roots = resolveRoots(join(tree, "tools", "new-project.mjs"), {});
  assert.equal(roots.codeRoot, resolve(root));
  assert.equal(roots.environmentsPath, resolve(main));
});

// A plain `docker build .` of each composed shape. The fixture's stages are `FROM scratch`, so
// this proves the composition produces a valid, complete multi-stage file without pulling the
// stacks' real base images; a generated project's own publish workflow builds the real image on
// its first PR (`build-push-action` with `push: false`).
const dockerReady = () => spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
const dockerTest = { skip: dockerReady() ? false : "docker is not available" };

function dockerBuild(projectRoot) {
  return spawnSync("docker", ["build", "--quiet", "."], { cwd: projectRoot, encoding: "utf8", timeout: 180000 });
}

test("compose (docker): a backend-only root Dockerfile builds with plain `docker build .`", dockerTest, () => {
  const root = composeCodeRoot();
  assert.equal(runCli(root, composeArgs(root, "miniback")).status, 0);
  const result = dockerBuild(join(root, "widget"));
  assert.equal(result.status, 0, result.stderr);
});

test("compose (docker): a frontend-only root Dockerfile builds with plain `docker build .`", dockerTest, () => {
  const root = composeCodeRoot();
  assert.equal(runCli(root, composeArgs(root, "minifront")).status, 0);
  const result = dockerBuild(join(root, "widget"));
  assert.equal(result.status, 0, result.stderr);
});

test("compose (docker): a paired root Dockerfile builds with plain `docker build .`", dockerTest, () => {
  const root = composeCodeRoot();
  assert.equal(runCli(root, composeArgs(root, "miniback")).status, 0);
  assert.equal(runCli(root, composeArgs(root, "minifront", ["--force"])).status, 0);
  const result = dockerBuild(join(root, "widget"));
  assert.equal(result.status, 0, result.stderr);
});
