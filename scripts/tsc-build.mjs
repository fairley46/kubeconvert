import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  UNUSED_CODES,
  loadBaseline,
  parseTscOutput,
  unusedFix,
} from "./lint-support.mjs";

const require = createRequire(import.meta.url);
const tsc = require.resolve("typescript/lib/tsc.js");

const result = spawnSync(process.execPath, [tsc, "-b", "--pretty", "false"], {
  cwd: process.cwd(),
  encoding: "utf8",
});

if (result.error) {
  console.error(`TypeScript did not start: ${result.error.message}`);
  process.exit(1);
}

const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
let baseline;
try {
  baseline = loadBaseline();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const errors = parseTscOutput(output, process.cwd());
const blocked = errors.filter((error) => {
  if (!error.rel || !UNUSED_CODES.has(error.code)) return true;
  return typeof baseline.unused[error.rel] !== "string";
});

if (blocked.length > 0 || (result.status !== 0 && errors.length === 0)) {
  process.stderr.write(
    output.endsWith("\n") || output.length === 0 ? output : `${output}\n`,
  );
  for (const error of blocked.filter((item) => UNUSED_CODES.has(item.code))) {
    console.error(unusedFix(error));
  }
  if (errors.length === 0) {
    console.error(
      "Fix the TypeScript error above. The build stops when the compiler fails.",
    );
  }
  process.exit(result.status && result.status !== 0 ? result.status : 1);
}
