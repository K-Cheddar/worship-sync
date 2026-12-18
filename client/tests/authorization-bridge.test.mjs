import assert from "node:assert/strict";
import test from "node:test";
import { CAPABILITY_IDS, evaluateCapability } from "../src/utils/authorization.ts";

test("client bridge exposes the shared registry and evaluator", () => {
  assert.equal(CAPABILITY_IDS.length, 57);
  assert.ok(CAPABILITY_IDS.includes("boards.moderate"));
  const decision = evaluateCapability({
    principal: {
      type: "human",
      authenticated: true,
      churchId: "c1",
      membership: { churchId: "c1", active: true },
      grants: [{
        id: "board-mod",
        capability: "boards.moderate",
        scope: { type: "church", id: "c1" },
        status: "active",
      }],
    },
    capability: "boards.moderate",
    churchId: "c1",
    resource: { churchId: "c1", scope: { type: "church", id: "c1" } },
    ownership: { churches: { c1: { status: "active" } }, teams: {}, categories: {}, positions: {}, serviceTypes: {} },
    now: Date.parse("2026-12-05T12:00:00Z"),
  });
  assert.equal(decision.status, "allow");
});
