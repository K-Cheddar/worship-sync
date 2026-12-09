import { performance } from "node:perf_hooks";
import {
  adaptLegacyPrincipal,
  AUTHORIZATION_POLICY_VERSION,
  CAPABILITY_IDS,
  evaluateCapability,
} from "../shared/authorization/index.js";
import { createAuthorizationAdapter } from "../server/authorizationAdapter.js";
import { createAuthorizationShadowRecorder } from "../server/authorizationShadow.js";

const iterationsPerBatch = 1_000;
const batches = 25;
const churchId = "benchmark-church";
const ownership = {
  churches: { [churchId]: { status: "active" } },
  teams: { worship: { churchId, status: "active" } },
  categories: {},
  positions: {},
  serviceTypes: {},
};
const resource = { churchId, scope: { type: "church", id: churchId } };
const grant = { id: "benchmark-grant", capability: "teams.view", scope: { type: "church", id: churchId }, status: "active" };
const principal = {
  type: "human", authenticated: true, churchId, userId: "benchmark-user",
  membership: { churchId, active: true }, grants: [grant],
};
const evaluate = (candidate) => evaluateCapability({
  principal: candidate,
  capability: "teams.view",
  churchId,
  resource,
  ownership,
  now: 1_798_560_000_000,
});

const expandedPrincipal = {
  ...principal,
  grants: [
    ...Array.from({ length: 99 }, (_, index) => ({
      ...grant,
      id: `benchmark-grant-${index}`,
      capability: "teams.schedule.publish",
    })),
    { ...grant, id: "benchmark-grant-last-match" },
  ],
};
const legacyPrincipal = {
  sessionKind: "human", authenticated: true, churchId, role: "member",
  controllerAccess: "none", permissions: { teams: "edit", services: "view", teamScopes: { worship: "edit" } },
  memberTeamIds: ["worship"], volunteerId: "benchmark-volunteer",
};

const summarize = (name, values) => {
  values.sort((a, b) => a - b);
  return {
    name,
    iterations: iterationsPerBatch * batches,
    nsPerDecisionP50: Math.round(values[Math.floor(values.length * 0.50)]),
    nsPerDecisionP95: Math.round(values[Math.min(values.length - 1, Math.floor(values.length * 0.95))]),
  };
};

let benchmarkSink = 0;
const consume = (value) => {
  if (Array.isArray(value?.grants)) benchmarkSink += value.grants.length + 1;
  else if (typeof value?.status === "string") benchmarkSink += value.status.length + (value.grantId?.length || 0);
  else benchmarkSink += value == null ? 1 : 2;
};

const measureSync = (name, operation) => {
  for (let index = 0; index < 2_000; index += 1) consume(operation());
  const values = [];
  for (let batch = 0; batch < batches; batch += 1) {
    const start = performance.now();
    for (let index = 0; index < iterationsPerBatch; index += 1) consume(operation());
    values.push(((performance.now() - start) * 1_000_000) / iterationsPerBatch);
  }
  return summarize(name, values);
};

const measureAsync = async (name, operation) => {
  for (let index = 0; index < 2_000; index += 1) consume(await operation());
  const values = [];
  for (let batch = 0; batch < batches; batch += 1) {
    const start = performance.now();
    for (let index = 0; index < iterationsPerBatch; index += 1) consume(await operation());
    values.push(((performance.now() - start) * 1_000_000) / iterationsPerBatch);
  }
  return summarize(name, values);
};

const flags = { NODE_ENV: "test", AUTHZ_SHADOW_MODE: "true" };
const logs = [];
const recorder = createAuthorizationShadowRecorder({ enabled: true, logger: (event) => logs.push(event) });
const mismatchLogs = [];
const mismatchRecorder = createAuthorizationShadowRecorder({ enabled: true, logger: (event) => mismatchLogs.push(event) });
let contextResolutions = 0;
const adapter = createAuthorizationAdapter({
  capability: "teams.view",
  route: "benchmark.authorization",
  authorizeLegacy: async () => true,
  resolveContext: async () => {
    contextResolutions += 1;
    return { principal, churchId, resource, ownership };
  },
  environment: flags,
  recorder,
  clock: () => 1_798_560_000_000,
});
const legacyOnlyAdapter = createAuthorizationAdapter({
  capability: "teams.view",
  authorizeLegacy: async () => true,
  resolveContext: async () => { throw new Error("shadow resolution must stay disabled"); },
  environment: { NODE_ENV: "test" },
});

const results = [
  measureSync("pure-evaluator-1-grant", () => evaluate(principal)),
  measureSync("pure-evaluator-100-grants-late-match", () => evaluate(expandedPrincipal)),
  measureSync("legacy-principal-adapter", () => adaptLegacyPrincipal(legacyPrincipal)),
  await measureAsync("legacy-only-adapter", () => legacyOnlyAdapter({})),
  await measureAsync("legacy-plus-shadow-adapter", () => adapter({})),
];
await adapter({});
for (let index = 0; index < 25_000; index += 1) {
  mismatchRecorder.record({
    legacyDecision: true,
    authorization: { status: "deny", reasonCode: "NO_MATCHING_GRANT" },
    capability: "teams.view",
    churchId,
    principalType: "human",
    route: "benchmark.authorization",
  });
}

console.log(JSON.stringify({
  policyVersion: AUTHORIZATION_POLICY_VERSION,
  capabilityCount: CAPABILITY_IDS.length,
  environment: "local synthetic Node.js microbenchmark; warmup 2,000, 25 batches x 1,000 decisions",
  measurements: results,
  integration: {
    benchmarkSink,
    resolverCalls: contextResolutions,
    resolverCallsPerDecision: 1,
    shadowMismatchLogCount: logs.length,
    repeatedMismatchStorm: { decisions: 25_000, emittedLogs: mismatchLogs.length, retainedDedupeKeys: mismatchRecorder.getSize() },
    externalDatabaseReads: "evaluator has none; route resolver database reads are not instrumented by this microbenchmark",
  },
}, null, 2));
