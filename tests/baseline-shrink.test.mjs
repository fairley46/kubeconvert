import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ancestorBaseline,
  classifyAncestorResult,
} from "../scripts/lint-support.mjs";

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

test("a full clone that already has origin/main does not fetch or become shallow", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kubeconvert-baseline-"));
  const run = (args) =>
    spawnSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  try {
    assert.equal(run(["init", "-b", "main"]).status, 0);
    assert.equal(
      run(["config", "user.email", "baseline-test@example.com"]).status,
      0,
    );
    assert.equal(run(["config", "user.name", "baseline-test"]).status, 0);
    mkdirSync(path.join(dir, "baseline"));
    writeFileSync(
      path.join(dir, "baseline", "lint.json"),
      `${JSON.stringify({ eslint: {}, prettier: {}, unused: {} }, null, 2)}\n`,
    );
    assert.equal(run(["add", "baseline/lint.json"]).status, 0);
    const committed = run(["commit", "-m", "add baseline"]);
    assert.equal(committed.status, 0, committed.stderr);
    assert.equal(
      run(["update-ref", "refs/remotes/origin/main", "HEAD"]).status,
      0,
    );
    assert.equal(
      run(["rev-parse", "--is-shallow-repository"]).stdout.trim(),
      "false",
    );

    /** @type {string[][]} */
    const calls = [];
    const baseline = ancestorBaseline({
      root: dir,
      runGit(args) {
        calls.push(args);
        return run(args);
      },
    });

    assert.equal(
      calls.some((args) => args[0] === "fetch"),
      false,
    );
    assert.deepEqual(baseline, { eslint: {}, prettier: {}, unused: {} });
    assert.equal(
      run(["rev-parse", "--is-shallow-repository"]).stdout.trim(),
      "false",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stale origin/main without the file is fetched before the shrink check is skipped", () => {
  const remote = mkdtempSync(
    path.join(tmpdir(), "kubeconvert-baseline-remote-"),
  );
  const dir = mkdtempSync(path.join(tmpdir(), "kubeconvert-baseline-"));
  const run = (args) =>
    spawnSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  try {
    assert.equal(run(["init", "--bare", remote]).status, 0);
    assert.equal(run(["init", "-b", "main"]).status, 0);
    assert.equal(
      run(["config", "user.email", "baseline-test@example.com"]).status,
      0,
    );
    assert.equal(run(["config", "user.name", "baseline-test"]).status, 0);
    const empty = run(["commit", "--allow-empty", "-m", "empty"]);
    assert.equal(empty.status, 0, empty.stderr);
    const emptySha = run(["rev-parse", "HEAD"]).stdout.trim();
    mkdirSync(path.join(dir, "baseline"));
    writeFileSync(
      path.join(dir, "baseline", "lint.json"),
      `${JSON.stringify({ eslint: {}, prettier: {}, unused: {} }, null, 2)}\n`,
    );
    assert.equal(run(["add", "baseline/lint.json"]).status, 0);
    const committed = run(["commit", "-m", "add baseline"]);
    assert.equal(committed.status, 0, committed.stderr);
    assert.equal(run(["remote", "add", "origin", remote]).status, 0);
    const pushed = run(["push", "origin", "HEAD:refs/heads/main"]);
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.equal(
      run(["update-ref", "refs/remotes/origin/main", emptySha]).status,
      0,
    );
    assert.equal(
      run(["rev-parse", "--is-shallow-repository"]).stdout.trim(),
      "false",
    );

    /** @type {string[][]} */
    const calls = [];
    const baseline = ancestorBaseline({
      root: dir,
      runGit(args) {
        calls.push(args);
        return run(args);
      },
    });

    assert.deepEqual(
      calls.filter((args) => args[0] === "fetch"),
      [["fetch", "origin", "main"]],
    );
    assert.deepEqual(baseline, { eslint: {}, prettier: {}, unused: {} });
    assert.equal(
      run(["rev-parse", "--is-shallow-repository"]).stdout.trim(),
      "false",
    );
  } finally {
    rmSync(remote, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stale origin/main whose fetch fails does not skip the shrink check", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kubeconvert-baseline-"));
  const run = (args) =>
    spawnSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  try {
    assert.equal(run(["init", "-b", "main"]).status, 0);
    assert.equal(
      run(["config", "user.email", "baseline-test@example.com"]).status,
      0,
    );
    assert.equal(run(["config", "user.name", "baseline-test"]).status, 0);
    const empty = run(["commit", "--allow-empty", "-m", "empty"]);
    assert.equal(empty.status, 0, empty.stderr);
    assert.equal(
      run(["update-ref", "refs/remotes/origin/main", "HEAD"]).status,
      0,
    );
    assert.equal(
      run(["remote", "add", "origin", path.join(dir, "not-a-repo")]).status,
      0,
    );

    assert.throws(
      () => ancestorBaseline({ root: dir }),
      /Could not fetch origin\/main/,
    );
    assert.equal(
      run(["rev-parse", "--is-shallow-repository"]).stdout.trim(),
      "false",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
