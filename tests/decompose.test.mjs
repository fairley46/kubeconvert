import assert from "node:assert/strict";
import test from "node:test";
import { decomposeRuntime } from "../packages/engine/dist/decompose.js";

function buildDiscovery(processes, scheduledJobs = []) {
  return {
    runtime: {
      host: { hostname: "vm-a", os: "linux", distro: "RHEL 9", ip: "10.0.0.1" },
      processes,
      connections: [],
      scheduledJobs,
      source: { detectedStacks: ["unknown"], buildFiles: [] },
    },
    evidence: {
      collector: "snapshot",
      commands: [],
      warnings: [],
      collectedAt: new Date().toISOString(),
      commandResults: [],
    },
  };
}

test("decomposeRuntime classifies CronJob and StatefulSet correctly", () => {
  const discovery = buildDiscovery(
    [
      {
        pid: 100,
        name: "billing-api",
        command: "java -jar billing.jar",
        user: "app",
        cpuPercent: 20,
        memoryMb: 512,
        listeningPorts: [8080],
        fileWrites: [],
        envHints: {},
      },
      {
        pid: 101,
        name: "invoice-worker",
        command: "dotnet InvoiceWorker.dll",
        user: "app",
        cpuPercent: 10,
        memoryMb: 256,
        listeningPorts: [],
        fileWrites: ["/var/lib/invoice-worker/state.db"],
        envHints: {},
      },
      {
        pid: 102,
        name: "cleanup-job",
        command: "node cleanup.js",
        user: "app",
        cpuPercent: 2,
        memoryMb: 128,
        listeningPorts: [],
        fileWrites: [],
        envHints: {},
      },
    ],
    [
      {
        name: "cleanup-nightly",
        schedule: "0 2 * * *",
        command: "node cleanup.js",
        source: "cron",
      },
    ],
  );

  const result = decomposeRuntime(discovery);
  const byName = new Map(
    result.recommendations.map((item) => [item.componentName, item]),
  );

  assert.equal(byName.get("cleanup-job")?.kind, "CronJob");
  assert.equal(byName.get("invoice-worker")?.kind, "StatefulSet");
  assert.equal(byName.get("billing-api")?.kind, "Deployment");
  assert.equal(byName.get("billing-api")?.stack, "java-spring");
  assert.equal(byName.get("invoice-worker")?.stack, "dotnet");
});

function namedProcess(pid, name) {
  return {
    pid,
    name,
    command: "node index.js",
    user: "app",
    cpuPercent: 1,
    memoryMb: 128,
    listeningPorts: [],
    fileWrites: [],
    envHints: {},
  };
}

test("decomposeRuntime collapses component ids without slicing", () => {
  const discovery = buildDiscovery([
    namedProcess(1, "Foo---Bar!!!"),
    namedProcess(2, "---Foo---Bar---"),
    namedProcess(3, "---"),
    namedProcess(4, "A".repeat(70)),
  ]);
  const byName = new Map(
    decomposeRuntime(discovery).recommendations.map((item) => [
      item.componentName,
      item,
    ]),
  );

  assert.equal(byName.get("Foo---Bar!!!")?.componentId, "foo-bar");
  assert.equal(byName.get("Foo---Bar!!!")?.imageTag, "foo-bar:latest");
  assert.equal(byName.get("---Foo---Bar---")?.componentId, "foo-bar");
  assert.equal(byName.get("---")?.componentId, "");
  assert.equal(byName.get("A".repeat(70))?.componentId, "a".repeat(70));
});

test("decomposeRuntime ids a long non-prefix separator run within 500ms", () => {
  const name = `a${"-".repeat(80_000)}b`;
  const start = performance.now();
  const result = decomposeRuntime(buildDiscovery([namedProcess(1, name)]));
  const elapsed = performance.now() - start;
  assert.equal(result.recommendations[0]?.componentId, "a-b");
  assert.equal(result.recommendations[0]?.imageTag, "a-b:latest");
  assert.ok(elapsed < 500, `component id elapsed ${elapsed}ms`);
});

test("decomposeRuntime scans a long secret-keyword run in a command within 500ms", () => {
  const command = `${"TOKEN".repeat(20_000)}! PASSWORD=a DB_PASSWORD=b APP_NAME=c`;
  const start = performance.now();
  const result = decomposeRuntime(
    buildDiscovery([{ ...namedProcess(1, "launcher"), command }]),
  );
  const elapsed = performance.now() - start;
  assert.deepEqual(result.recommendations[0]?.secrets, [
    {
      name: "DB_PASSWORD",
      envVarName: "DB_PASSWORD",
      source: "env-pattern",
      confidence: 0.7,
    },
  ]);
  assert.ok(elapsed < 500, `command secret scan elapsed ${elapsed}ms`);
});
