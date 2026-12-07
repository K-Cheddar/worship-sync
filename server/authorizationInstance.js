import { createHash, randomUUID } from "node:crypto";

const CLIENT_INSTANCE_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Bind a client runtime seed to the authenticated WorshipSync principal. The
 * seed distinguishes runtimes; the server determines the RTDB ownership ID.
 */
export const deriveRealtimeInstanceId = ({
  clientInstanceId,
  churchId,
  sessionKind,
  userId = null,
  applicationCredentialId = null,
  deviceId = null,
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
  if (sessionKind === "human" && (!principal.userId || !principal.applicationCredentialId)) {
    throw new TypeError("Instance authorization principal is incomplete.");
  }
  if (sessionKind !== "human" && !principal.deviceId) {
    throw new TypeError("Instance authorization principal is incomplete.");
  }
  const binding = JSON.stringify({
    churchId: String(churchId),
    sessionKind: String(sessionKind),
    principal,
    runtimeSeed: suppliedSeed,
  });
  const digest = createHash("sha256").update(binding).digest("hex").slice(0, 40);
  return `inst_${digest}`;
};
