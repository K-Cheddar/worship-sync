import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const benchmarkScript = fileURLToPath(new URL("./credits-replication.mjs", import.meta.url));

const runPreflight = overrides => spawnSync(process.execPath, [benchmarkScript], {
  encoding: "utf8",
  env: {
    ...process.env,
    BENCH_COUCH_URL: "http://127.0.0.1:1/",
    BENCH_COUCH_PASSWORD: "preflight-only",
    ...overrides,
  },
});

test("established scenarios reject remote mode before creating a database", () => {
  const result = runPreflight({
    BENCH_LOCAL_FIXTURE: "0",
    BENCH_SCENARIO: "established-catchup",
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Established scenarios require BENCH_LOCAL_FIXTURE=1/);
  assert.doesNotMatch(result.stderr, /fetch failed|ECONNREFUSED/);
});

test("ordinary live workloads without seeded changes are rejected before database creation", () => {
  const result = runPreflight({
    BENCH_LOCAL_FIXTURE: "1",
    BENCH_SCENARIO: "established-live",
    BENCH_WORKLOAD: "ordinary",
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ordinary workload has no deterministic changes/);
  assert.doesNotMatch(result.stderr, /fetch failed|ECONNREFUSED/);
});

test("ordinary deletion fixtures require an established baseline", () => {
  const result = runPreflight({
    BENCH_LOCAL_FIXTURE: "1",
    BENCH_SCENARIO: "fresh",
    BENCH_WORKLOAD: "ordinary-deletions",
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ordinary-deletions workload requires an established scenario/);
  assert.doesNotMatch(result.stderr, /fetch failed|ECONNREFUSED/);
});
