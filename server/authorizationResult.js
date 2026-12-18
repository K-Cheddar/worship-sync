const TEMPORARY_AUTHORIZATION_ERROR_CODES = new Set([
  "AUTHORIZATION_LOOKUP_TIMEOUT",
  "DEADLINE_EXCEEDED",
  "deadline-exceeded",
  "UNAVAILABLE",
  "unavailable",
  "RESOURCE_EXHAUSTED",
  "resource-exhausted",
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "ERR_NETWORK",
]);

const GRPC_TEMPORARY_CODES = new Set([4, 8, 14]);
const GRPC_PERMISSION_DENIED_CODES = new Set([7]);
export const AUTHORIZATION_CACHE_FRESHNESS_MS = 24 * 60 * 60 * 1000;

const errorCodes = (error) => [error?.code, error?.cause?.code]
  .filter((code) => typeof code === "string" || typeof code === "number");

export const indeterminateAuthorization = (error, reasonCode = "AUTHORIZATION_UNAVAILABLE") => ({
  status: "indeterminate",
  reasonCode,
  ...(error ? { error } : {}),
});

export const classifyAuthorizationError = (error) => {
  const codes = errorCodes(error);

  // Firestore/gRPC permission failures describe the lookup service boundary,
  // not a member's authorization decision.
  if (codes.some((code) => GRPC_PERMISSION_DENIED_CODES.has(code) || code === "permission-denied")) {
    return indeterminateAuthorization(error, "AUTHORIZATION_LOOKUP_FAILED");
  }
  if (codes.some((code) => TEMPORARY_AUTHORIZATION_ERROR_CODES.has(code) || GRPC_TEMPORARY_CODES.has(code))) {
    return indeterminateAuthorization(
      error,
      codes.includes("AUTHORIZATION_LOOKUP_TIMEOUT")
        ? "AUTHORIZATION_LOOKUP_TIMEOUT"
        : "AUTHORIZATION_LOOKUP_FAILED",
    );
  }

  const statusCode = Number(error?.statusCode ?? error?.status);
  if (statusCode === 401) {
    return { status: "deny", kind: "authentication", statusCode: 401, reasonCode: "AUTHENTICATION_REQUIRED" };
  }
  if (statusCode === 403 || statusCode === 404) {
    return { status: "deny", kind: "permission", statusCode: 403, reasonCode: "AUTHORIZATION_DENIED" };
  }
  if (statusCode === 408 || statusCode === 425 || statusCode === 429 || statusCode >= 500) {
    return indeterminateAuthorization(error, "AUTHORIZATION_LOOKUP_FAILED");
  }

  // Fetch and socket network failures are represented by their error types or
  // structured codes. Do not inspect error messages to make an auth decision.
  if (["TypeError", "AbortError", "NetworkError"].includes(error?.name)) {
    return indeterminateAuthorization(error, "AUTHORIZATION_LOOKUP_FAILED");
  }
  return indeterminateAuthorization(error, "AUTHORIZATION_LOOKUP_FAILED");
};

/** Pure, deterministic decision for a resolved principal and capability. */
export const evaluatePrincipalAuthorization = ({ principal, churchId, capability }) => {
  if (!principal || principal === false) {
    return { status: "deny", kind: "permission", statusCode: 403, reasonCode: "AUTHORIZATION_DENIED" };
  }
  if (
    principal.churchId !== churchId ||
    !["human", "workstation"].includes(principal.sessionKind)
  ) {
    return { status: "deny", kind: "permission", statusCode: 403, reasonCode: "AUTHORIZATION_DENIED" };
  }

  const isAdmin = principal.role === "admin";
  const allowed = capability === "teams:view:broad"
    ? isAdmin || principal.permissions?.teams === "edit"
    : capability === "services:view"
      ? isAdmin || ["view", "edit"].includes(principal.permissions?.services)
      : false;

  return allowed
    ? { status: "allow", principal }
    : { status: "deny", kind: "permission", statusCode: 403, reasonCode: "AUTHORIZATION_DENIED" };
};

/** Resolves infrastructure-dependent identity, then applies a pure decision. */
export const resolveAuthorizationResult = async ({
  resolvePrincipal,
  evaluate = evaluatePrincipalAuthorization,
  req,
  churchId,
  capability,
}) => {
  try {
    const principal = await resolvePrincipal(req, churchId);
    return evaluate({ principal, churchId, capability });
  } catch (error) {
    return classifyAuthorizationError(error);
  }
};

export const createAuthorizationLease = (capability, serverNow = Date.now()) => ({
  capability,
  serverNow,
  leaseExpiresAt: serverNow + AUTHORIZATION_CACHE_FRESHNESS_MS,
});

export const writeAuthorizationLeaseHeaders = (res, lease) => {
  if (!res?.setHeader || !lease) return;
  res.setHeader("X-WorshipSync-Authorization-Capability", lease.capability);
  res.setHeader("X-WorshipSync-Authorization-Church", lease.churchId);
  res.setHeader("X-WorshipSync-Authorization-Server-Time", String(lease.serverNow));
  res.setHeader("X-WorshipSync-Authorization-Expires-At", String(lease.leaseExpiresAt));
};

/** Record a successful guard result for the response finalizer. */
export const markAuthorizationEstablished = (req, capability, churchId) => {
  if (!req || !["teams", "services"].includes(capability) || !churchId) return;
  req.authorizationLease = { ...createAuthorizationLease(capability), churchId };
};
