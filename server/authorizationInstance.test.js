import assert from "node:assert/strict";
import test from "node:test";
import { deriveRealtimeInstanceId } from "./authorizationInstance.js";

const human = (overrides = {}) => deriveRealtimeInstanceId({
  clientInstanceId: "tab-seed-123456",
  churchId: "church-a",
  sessionKind: "human",
  userId: "user-a",
  applicationCredentialId: "hacauth-session-a",
  ...overrides,
});

test("runtime instance IDs are stable for the same authenticated tab", () => {
  assert.equal(human(), human());
});

test("runtime instance IDs differ across credentials, churches, devices, and tabs", () => {
  const baseline = human();
  assert.notEqual(human({ applicationCredentialId: "hacauth-session-b" }), baseline);
  assert.notEqual(human({ churchId: "church-b" }), baseline);
  assert.notEqual(human({ clientInstanceId: "tab-seed-abcdef" }), baseline);
  const deviceA = deriveRealtimeInstanceId({
    clientInstanceId: "display-seed-1234",
    churchId: "church-a",
    sessionKind: "display",
    deviceId: "display-device-a",
    outputId: "projector-a",
  });
  const deviceB = deriveRealtimeInstanceId({
    clientInstanceId: "display-seed-1234",
    churchId: "church-a",
    sessionKind: "display",
    deviceId: "display-device-b",
    outputId: "projector-a",
  });
  assert.notEqual(deviceA, deviceB);
});

test("runtime generations change when credential or paired-device authority revisions change", () => {
  const credentialGeneration = human({ applicationCredentialRevision: 1, trustedDeviceRevision: 4 });
  assert.equal(
    human({ applicationCredentialRevision: 1, trustedDeviceRevision: 4 }),
    credentialGeneration,
  );
  assert.notEqual(human({ applicationCredentialRevision: 2, trustedDeviceRevision: 4 }), credentialGeneration);
  assert.notEqual(human({ applicationCredentialRevision: 1, trustedDeviceRevision: 5 }), credentialGeneration);

  const deviceGeneration = deriveRealtimeInstanceId({
    clientInstanceId: "display-seed-1234",
    churchId: "church-a",
    sessionKind: "display",
    deviceId: "display-device-a",
    deviceRevision: 1,
    outputId: "projector-a",
  });
  assert.notEqual(deriveRealtimeInstanceId({
    clientInstanceId: "display-seed-1234",
    churchId: "church-a",
    sessionKind: "display",
    deviceId: "display-device-a",
    deviceRevision: 2,
    outputId: "projector-a",
  }), deviceGeneration);
});

test("legacy human runtime identity does not require a durable application credential", () => {
  const legacy = human({ applicationCredentialId: null });
  assert.equal(legacy, human({ applicationCredentialId: null }));
  assert.notEqual(legacy, human({ applicationCredentialId: "hacauth-migrated" }));
});

test("client runtime seeds cannot inject RTDB paths", () => {
  assert.throws(
    () => human({ clientInstanceId: "../another-user" }),
    (error) => error.code === "INVALID_INSTANCE_ID",
  );
});
