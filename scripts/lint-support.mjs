import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const baselinePath = path.join(repoRoot, "baseline", "lint.json");

export const UNUSED_CODES = new Set(["6133", "6192", "6196", "6198", "6199"]);

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "coverage",
  "artifacts",
  "release",
  ".git",
]);

/**
 * @param {string} file
 */
export function normalize(file) {
  return file.split(path.sep).join("/");
}

/**
 * @param {string} dir
 * @param {string[]} out
 */
function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else out.push(abs);
  }
  return out;
}

export function sourceFiles() {
  return walk(repoRoot, []);
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {asserts value is Record<string, unknown>}
 */
function assertObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object.`);
  }
}

/**
 * @param {unknown} data
 */
function validateBaseline(data) {
  assertObject(data, "baseline/lint.json");
  const allowed = new Set(["eslint", "prettier", "unused"]);
  for (const key of Object.keys(data)) {
    if (!allowed.has(key)) {
      throw new Error(
        `baseline/lint.json has unknown key "${key}". Use eslint, prettier, and unused.`,
      );
    }
  }
  for (const section of allowed) {
    if (!(section in data)) {
      throw new Error(`baseline/lint.json is missing the "${section}" object.`);
    }
  }
  assertObject(data.eslint, "baseline eslint");
  assertObject(data.prettier, "baseline prettier");
  assertObject(data.unused, "baseline unused");

  for (const [file, entry] of Object.entries(data.eslint)) {
    assertObject(entry, `eslint baseline entry ${file}`);
    const keys = Object.keys(entry);
    if (keys.some((key) => key !== "reason" && key !== "rules")) {
      throw new Error(
        `eslint baseline entry ${file} only allows "reason" and "rules".`,
      );
    }
    if (typeof entry.reason !== "string" || entry.reason.trim() === "") {
      throw new Error(`eslint baseline entry ${file} needs a reason.`);
    }
    if (
      !Array.isArray(entry.rules) ||
      entry.rules.length === 0 ||
      entry.rules.some((rule) => typeof rule !== "string" || rule.trim() === "")
    ) {
      throw new Error(
        `eslint baseline entry ${file} needs the rule ids it still exempts.`,
      );
    }
  }
  for (const section of ["prettier", "unused"]) {
    for (const [file, reason] of Object.entries(data[section])) {
      if (typeof reason !== "string" || reason.trim() === "") {
        throw new Error(`${section} baseline entry ${file} needs a reason.`);
      }
    }
  }
  return data;
}

export function loadBaseline() {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(baselinePath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not read baseline/lint.json. ${message}`, {
      cause: error,
    });
  }
  return validateBaseline(parsed);
}

/**
 * @param {string} root
 * @param {string[]} args
 */
function git(root, args) {
  return spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * Decide whether origin/main has a baseline. A failed fetch must not look like
 * "there is no baseline yet", or new entries would pass verify.
 * @param {{ hasMain: boolean, fetchOk: boolean, showStatus: number, stderr: string, stdout: string }} input
 * @returns {{ baseline: string | null } | { error: string }}
 */
export function classifyAncestorResult(input) {
  if (!input.hasMain) {
    return {
      error:
        "origin/main is not available, so verify cannot prove baseline/lint.json only shrinks. Fetch origin main and rerun verify.",
    };
  }
  if (input.showStatus === 0) return { baseline: input.stdout };
  const missing =
    /baseline\/lint\.json/.test(input.stderr) &&
    (/does not exist in 'origin\/main'/.test(input.stderr) ||
      /exists on disk, but not in 'origin\/main'/.test(input.stderr));
  if (missing && input.fetchOk) return { baseline: null };
  if (missing) {
    return {
      error:
        "Could not fetch origin/main, and baseline/lint.json is not in the local origin/main. Verify cannot prove the baseline only shrinks. Fetch origin main and rerun verify.",
    };
  }
  const detail = input.stderr.trim();
  return {
    error: `Could not read origin/main:baseline/lint.json, so verify cannot prove the baseline only shrinks.${detail ? ` ${detail}` : ""}`,
  };
}

/**
 * @param {string} stderr
 */
function baselineMissing(stderr) {
  return (
    /baseline\/lint\.json/.test(stderr) &&
    (/does not exist in 'origin\/main'/.test(stderr) ||
      /exists on disk, but not in 'origin\/main'/.test(stderr))
  );
}

/**
 * Baseline on origin/main. Null only after a successful fetch shows that commit
 * has no baseline yet. A local origin/main without the file is refreshed first,
 * so a stale ref cannot skip the shrink check. Fetch when that ref is missing
 * or has no baseline/lint.json. A depth-limited fetch writes a repository-wide
 * shallow boundary, so pass --depth=1 only when this clone is already shallow.
 * @param {{ root?: string, runGit?: (args: string[]) => { status: number | null, stdout?: string, stderr?: string } }} [options]
 * @returns {ReturnType<typeof validateBaseline> | null}
 */
export function ancestorBaseline(options = {}) {
  const root = options.root ?? repoRoot;
  const runGit = options.runGit ?? ((args) => git(root, args));
  const hasRef = () =>
    runGit(["rev-parse", "--verify", "--quiet", "origin/main"]).status === 0;
  let didFetch = false;
  let fetchOk = false;
  const refresh = () => {
    if (didFetch) return;
    didFetch = true;
    const shallow = runGit(["rev-parse", "--is-shallow-repository"]);
    const isShallow = (shallow.stdout ?? "").trim() === "true";
    const fetched = runGit(
      isShallow
        ? ["fetch", "--depth=1", "origin", "main"]
        : ["fetch", "origin", "main"],
    );
    fetchOk = fetched.status === 0;
  };

  if (!hasRef()) refresh();
  let shown = runGit(["show", "origin/main:baseline/lint.json"]);
  if ((shown.status ?? 1) !== 0 && baselineMissing(shown.stderr ?? "")) {
    refresh();
    if (fetchOk) shown = runGit(["show", "origin/main:baseline/lint.json"]);
  }
  const classified = classifyAncestorResult({
    hasMain: hasRef(),
    fetchOk,
    showStatus: shown.status ?? 1,
    stderr: shown.stderr ?? "",
    stdout: shown.stdout ?? "",
  });
  if ("error" in classified) throw new Error(classified.error);
  if (classified.baseline === null) return null;
  return validateBaseline(JSON.parse(classified.baseline));
}

/**
 * @param {ReturnType<typeof validateBaseline>} current
 * @param {ReturnType<typeof validateBaseline> | null} ancestor
 * @returns {string[]}
 */
export function baselineGrowth(current, ancestor) {
  if (!ancestor) return [];
  /** @type {string[]} */
  const problems = [];
  for (const [file, entry] of Object.entries(current.eslint)) {
    const previous = ancestor.eslint[file];
    if (!previous) {
      problems.push(
        `The eslint baseline only shrinks. Do not add ${file}. Fix the ESLint errors in that file instead of ignoring it.`,
      );
      continue;
    }
    for (const rule of entry.rules) {
      if (!previous.rules.includes(rule)) {
        problems.push(
          `The eslint baseline only shrinks. Do not ignore ${rule} in ${file}. Fix that ESLint error in the file.`,
        );
      }
    }
  }
  for (const file of Object.keys(current.prettier)) {
    if (!ancestor.prettier[file]) {
      problems.push(
        `The prettier baseline only shrinks. Do not add ${file}. Run \`prettier --write ${file}\` and keep the file out of the baseline.`,
      );
    }
  }
  for (const file of Object.keys(current.unused)) {
    if (!ancestor.unused[file]) {
      problems.push(
        `The unused baseline only shrinks. Do not add ${file}. Remove the unused locals and parameters in that file.`,
      );
    }
  }
  return problems;
}

/**
 * @param {string} output
 * @param {string} cwd
 */
export function parseTscOutput(output, cwd) {
  /** @type {{ rel: string | null, code: string, message: string, line: string }[]} */
  const errors = [];
  for (const line of output.split("\n")) {
    const located = line.match(/^(.*?)\((\d+),(\d+)\): error TS(\d+): (.*)$/);
    if (located) {
      const abs = path.resolve(cwd, located[1]);
      errors.push({
        rel: normalize(path.relative(repoRoot, abs)),
        code: located[4],
        message: located[5],
        line,
      });
      continue;
    }
    const bare = line.match(/^error TS(\d+): (.*)$/);
    if (bare) {
      errors.push({ rel: null, code: bare[1], message: bare[2], line });
    }
  }
  return errors;
}

/**
 * @param {{ rel: string | null, message: string }} error
 */
export function unusedFix(error) {
  const name = error.message.match(/^'([^']+)'/)?.[1];
  const what = name ? `\`${name}\`` : "the unused declaration";
  const where = error.rel ?? "the file reported above";
  return `Remove unused ${what} in ${where}. Delete the import or local, or prefix an unused callback parameter with _.`;
}
