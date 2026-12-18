import { createHash, randomUUID } from "node:crypto";

const CLIENT_INSTANCE_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Bind a client runtime seed and current authority generation to the
 * authenticated WorshipSync principal. The server determines the RTDB owner
 * ID so a revision change cannot reuse stale presence or readiness ownership.
 */
export const deriveRealtimeInstanceId = ({
  clientInstanceId,
  churchId,
  sessionKind,
  userId = null,
  applicationCredentialId = null,
  applicationCredentialRevision = null,
  trustedDeviceRevision = null,
  deviceId = null,
  deviceRevision = null,
  outputId = null,
} = {}) => {
  const suppliedSeed = clientInstanceId == null || clientInstanceId === ""
    ? randomUUID()
    : String(clientInstanceId);
  if (!CLIENT_INSTANCE_ID_PATTERN.test(suppliedSeed)) {
    const error = new TypeError("A valid runtime instance seed is required.");
    error.code = "INVALID_INSTANCE_ID";
    error.statusCode = 400;
    throw error;
  }
  if (!churchId || !sessionKind) throw new TypeError("Instance authorization scope is incomplete.");

  const principal = sessionKind === "human"
    ? { userId: String(userId || ""), applicationCredentialId: String(applicationCredentialId || "") }
    : { deviceId: String(deviceId || ""), outputId: String(outputId || "") };
  const positiveRevision = (value) => Number.isSafeInteger(value) && value > 0 ? value : null;
  if (sessionKind === "human" && !principal.userId) {
    throw new TypeError("Instance authorization principal is incomplete.");
  }
  if (sessionKind !== "human" && !principal.deviceId) {
    throw new TypeError("Instance authorization principal is incomplete.");
  }
  const binding = JSON.stringify({
    churchId: String(churchId),
    sessionKind: String(sessionKind),
    principal,
    authorizationGeneration: {
      applicationCredentialRevision: positiveRevision(applicationCredentialRevision),
      trustedDeviceRevision: positiveRevision(trustedDeviceRevision),
      deviceRevision: positiveRevision(deviceRevision),
    },
    runtimeSeed: suppliedSeed,
  });
  const digest = createHash("sha256").update(binding).digest("hex").slice(0, 40);
  return `inst_${digest}`;
};
