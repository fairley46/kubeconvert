import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ESLint } from "eslint";
import prettier from "prettier";
import {
  UNUSED_CODES,
  ancestorBaseline,
  baselineGrowth,
  loadBaseline,
  normalize,
  parseTscOutput,
  repoRoot,
  sourceFiles,
  unusedFix,
} from "./lint-support.mjs";

const require = createRequire(import.meta.url);

/**
 * @param {string} rule
 * @param {string} message
 */
function eslintFix(rule, message) {
  if (
    rule === "kubeconvert/import-boundaries" ||
    rule === "eslint-comments/require-description" ||
    rule === "@typescript-eslint/ban-ts-comment"
  ) {
    return "";
  }
  const fixes = {
    "no-useless-escape": " Remove the unnecessary escape.",
    "no-useless-assignment": " Remove the assignment that is never read.",
    "no-regex-spaces":
      " Replace consecutive spaces in the regular expression with a quantifier such as {2}.",
    "no-unused-vars":
      " Remove the unused declaration, or prefix an unused callback parameter with _.",
    "@typescript-eslint/no-unused-vars":
      " Remove the unused declaration, or prefix an unused callback parameter with _.",
    "preserve-caught-error":
      " Pass the caught error as cause when throwing the new error.",
  };
  if (fixes[rule]) return fixes[rule];
  if (/^(Remove|Move|Include|Fix|Replace|Delete|Pass|Run) /.test(message))
    return "";
  return " Fix the reported issue in this file.";
}

/**
 * @param {string[]} lines
 */
function finish(lines) {
  if (lines.length > 0) {
    console.error(lines.join("\n"));
    process.exit(1);
  }
}

/**
 * @param {ReturnType<typeof loadBaseline>} baseline
 */
async function checkEslint(baseline) {
  /** @type {string[]} */
  const problems = [];
  const eslint = new ESLint({ cwd: repoRoot });
  const results = await eslint.lintFiles(["."]);
  /** @type {Map<string, Map<string, string[]>>} */
  const errorsByFile = new Map();

  for (const result of results) {
    if (!result.filePath) continue;
    const rel = normalize(path.relative(repoRoot, result.filePath));
    for (const message of result.messages) {
      if (message.severity !== 2) continue;
      const rule = message.ruleId ?? "syntax";
      let rules = errorsByFile.get(rel);
      if (!rules) {
        rules = new Map();
        errorsByFile.set(rel, rules);
      }
      const texts = rules.get(rule) ?? [];
      const fix = eslintFix(rule, message.message);
      texts.push(
        `${rel}:${message.line ?? 1}:${message.column ?? 1} ${rule}: ${message.message}${fix}`,
      );
      rules.set(rule, texts);
    }
  }

  for (const [file, rules] of errorsByFile) {
    const allowed = new Set(baseline.eslint[file]?.rules ?? []);
    for (const [rule, texts] of rules) {
      if (allowed.has(rule)) continue;
      problems.push(...texts);
    }
  }

  for (const [file, entry] of Object.entries(baseline.eslint)) {
    const abs = path.join(repoRoot, file);
    if (!existsSync(abs)) {
      problems.push(
        `Remove ${file} from the eslint baseline. The file is gone, and the baseline only shrinks.`,
      );
      continue;
    }
    const found = errorsByFile.get(file) ?? new Map();
    for (const rule of entry.rules) {
      if (!found.has(rule)) {
        problems.push(
          `Remove ${rule} from the eslint baseline entry for ${file}. That rule is clean in the file, and the baseline only shrinks.`,
        );
      }
    }
  }

  if (problems.length === 0) {
    const count = Object.keys(baseline.eslint).length;
    console.log(
      `eslint: passed (${count} baselined file${count === 1 ? "" : "s"}, import boundaries on)`,
    );
  }
  return problems;
}

/**
 * @param {ReturnType<typeof loadBaseline>} baseline
 */
async function checkPrettier(baseline) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const offenders = new Set();
  const ignorePath = path.join(repoRoot, ".prettierignore");

  for (const abs of sourceFiles()) {
    const info = await prettier.getFileInfo(abs, {
      ignorePath,
      resolveConfig: true,
    });
    if (info.ignored || !info.inferredParser) continue;
    const rel = normalize(path.relative(repoRoot, abs));
    const source = readFileSync(abs, "utf8");
    const config = await prettier.resolveConfig(abs);
    const formatted = await prettier.check(source, {
      ...config,
      filepath: abs,
    });
    if (!formatted) offenders.add(rel);
  }

  for (const file of offenders) {
    if (baseline.prettier[file]) continue;
    problems.push(
      `${file} does not match Prettier. Run \`prettier --write ${file}\`.`,
    );
  }
  for (const file of Object.keys(baseline.prettier)) {
    const abs = path.join(repoRoot, file);
    if (!existsSync(abs)) {
      problems.push(
        `Remove ${file} from the prettier baseline. The file is gone, and the baseline only shrinks.`,
      );
      continue;
    }
    if (!offenders.has(file)) {
      problems.push(
        `Remove ${file} from the prettier baseline. It matches Prettier, and the baseline only shrinks.`,
      );
    }
  }

  if (problems.length === 0) {
    const count = Object.keys(baseline.prettier).length;
    console.log(
      `prettier: passed (${count} baselined file${count === 1 ? "" : "s"})`,
    );
  }
  return problems;
}

/**
 * @param {ReturnType<typeof loadBaseline>} baseline
 */
function checkUnused(baseline) {
  /** @type {string[]} */
  const problems = [];
  const tsc = require.resolve("typescript/lib/tsc.js");
  const projects = [
    "packages/engine/tsconfig.json",
    "apps/cli/tsconfig.json",
    "apps/mcp/tsconfig.json",
    "apps/bin/tsconfig.json",
  ];
  const result = spawnSync(
    process.execPath,
    [tsc, "-b", ...projects, "--force", "--pretty", "false"],
    {
      cwd: repoRoot,
      encoding: "utf8",
    },
  );
  if (result.error) {
    return [`TypeScript did not start: ${result.error.message}`];
  }
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  const errors = parseTscOutput(output, repoRoot);
  /** @type {Set<string>} */
  const unusedFiles = new Set();

  for (const error of errors) {
    if (error.rel && UNUSED_CODES.has(error.code)) {
      unusedFiles.add(error.rel);
      if (typeof baseline.unused[error.rel] === "string") continue;
      problems.push(unusedFix(error));
      continue;
    }
    problems.push(
      `${error.line} Fix this TypeScript error in ${error.rel ?? "the project"} before verify can pass.`,
    );
  }
  if (result.status !== 0 && errors.length === 0) {
    problems.push(
      output.trim() || "TypeScript failed. Fix the compiler error above.",
    );
  }

  for (const file of Object.keys(baseline.unused)) {
    const abs = path.join(repoRoot, file);
    if (!existsSync(abs)) {
      problems.push(
        `Remove ${file} from the unused baseline. The file is gone, and the baseline only shrinks.`,
      );
      continue;
    }
    if (!unusedFiles.has(file)) {
      problems.push(
        `Remove ${file} from the unused baseline. It has no unused locals or parameters, and the baseline only shrinks.`,
      );
    }
  }

  if (problems.length === 0) {
    const count = Object.keys(baseline.unused).length;
    console.log(
      `unused: passed (${count} baselined file${count === 1 ? "" : "s"}; noUnusedLocals and noUnusedParameters)`,
    );
  }
  return problems;
}

function reportKnip() {
  console.log(
    "knip: report-only (findings are printed and do not fail verify)",
  );
  const knip = path.join(repoRoot, "node_modules", "knip", "bin", "knip.js");
  if (!existsSync(knip)) {
    console.log(
      "knip is not installed. Run npm ci. This report does not fail verify.",
    );
    return;
  }
  const result = spawnSync(process.execPath, [knip], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  if (output) console.log(output);
  else if (result.status === 0) console.log("knip: no findings");
  if (result.error) {
    console.log(
      `knip could not start (${result.error.message}). This report does not fail verify.`,
    );
  } else if (result.status !== 0 && !output) {
    console.log(
      `knip exited ${result.status} with no report text. This report does not fail verify.`,
    );
  }
}

let baseline;
try {
  baseline = loadBaseline();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

let ancestor;
try {
  ancestor = ancestorBaseline();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const growth = baselineGrowth(baseline, ancestor);
const eslintProblems = await checkEslint(baseline);
const prettierProblems = await checkPrettier(baseline);
const unusedProblems = checkUnused(baseline);
reportKnip();

finish([...growth, ...eslintProblems, ...prettierProblems, ...unusedProblems]);
