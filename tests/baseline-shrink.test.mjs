import assert from "node:assert/strict";
import test from "node:test";
import { classifyAncestorResult } from "../scripts/lint-support.mjs";

const missingOnDisk =
  "fatal: path 'baseline/lint.json' exists on disk, but not in 'origin/main'\n";

test("a failed fetch does not treat a missing local baseline as an introduction", () => {
  const result = classifyAncestorResult({
    hasMain: true,
    fetchOk: false,
    showStatus: 128,
    stderr: missingOnDisk,
    stdout: "",
  });
  assert.equal("error" in result, true);
  assert.match(result.error, /Could not fetch origin\/main/);
  assert.match(result.error, /only shrinks/);
});

test("a missing origin/main ref fails the shrink check", () => {
  const result = classifyAncestorResult({
    hasMain: false,
    fetchOk: false,
    showStatus: 128,
    stderr: "fatal: invalid object name 'origin/main'.\n",
    stdout: "",
  });
  assert.match(result.error, /origin\/main is not available/);
});

test("a fetched main without the file is the introduction of the baseline", () => {
  const result = classifyAncestorResult({
    hasMain: true,
    fetchOk: true,
    showStatus: 128,
    stderr: missingOnDisk,
    stdout: "",
  });
  assert.deepEqual(result, { baseline: null });
});

test("a fetched main with the file returns its contents", () => {
  const result = classifyAncestorResult({
    hasMain: true,
    fetchOk: true,
    showStatus: 0,
    stderr: "",
    stdout: '{"eslint":{}}\n',
  });
  assert.deepEqual(result, { baseline: '{"eslint":{}}\n' });
});
