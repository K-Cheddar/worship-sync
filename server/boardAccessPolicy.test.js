import test from "node:test";
import assert from "node:assert/strict";
import { effectiveBoardAccess } from "./boardAccessPolicy.js";

test("effective board authority preserves inherited grants and additive explicit permission", () => {
  assert.deepEqual(effectiveBoardAccess({ sessionKind: "human", role: "admin" }), {
    moderate: true,
    administer: true,
  });
  assert.deepEqual(effectiveBoardAccess({ sessionKind: "human", role: "member", controllerAccess: "full" }), {
    moderate: true,
    administer: true,
  });
  assert.deepEqual(effectiveBoardAccess({
    sessionKind: "human",
    role: "member",
    controllerAccess: "none",
    permissions: { boards: { moderate: true } },
  }), { moderate: true, administer: false });
});

test("unrelated access, malformed grants, displays, and public callers are denied", () => {
  for (const permissions of [
    { boards: { moderate: "true" } },
    { boards: { moderate: 1 } },
    { teams: "edit" },
    { services: "edit" },
  ]) {
    assert.deepEqual(effectiveBoardAccess({
      sessionKind: "human",
      role: "member",
      controllerAccess: "music",
      permissions,
    }), { moderate: false, administer: false });
  }
  assert.deepEqual(effectiveBoardAccess({ sessionKind: "display", appAccess: "full" }), {
    moderate: false,
    administer: false,
  });
  assert.deepEqual(effectiveBoardAccess({ sessionKind: "workstation", appAccess: "view" }), {
    moderate: false,
    administer: false,
  });
});
