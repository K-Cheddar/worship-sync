import { createPrivateKey } from "node:crypto";

export const COUCHDB_AUTH_MODES = Object.freeze(["legacy", "scoped"]);

export const resolveCouchDbAuthMode = (value) => {
  const mode = String(value || "").trim().toLowerCase();
  if (!COUCHDB_AUTH_MODES.includes(mode)) {
    throw new Error("COUCHDB_AUTH_MODE must be explicitly set to either legacy or scoped.");
  }
  return mode;
};
const hasValue = (environment, name) =>
  typeof environment?.[name] === "string" && environment[name].trim().length > 0;

/** Validate deployment/build environment names without printing any values or making network requests. */
export const validateCouchDbDeploymentEnvironment = ({ serverEnv = {}, clientEnv = {} } = {}) => {
  const errors = [];
  let serverMode = "";
  try {
    serverMode = resolveCouchDbAuthMode(serverEnv.COUCHDB_AUTH_MODE);
  } catch {
    errors.push("Set COUCHDB_AUTH_MODE explicitly to legacy or scoped.");
  }

  const clientMode = String(clientEnv.VITE_COUCHDB_AUTH_MODE || "").trim().toLowerCase();
  if (!COUCHDB_AUTH_MODES.includes(clientMode)) {
    errors.push("Set VITE_COUCHDB_AUTH_MODE explicitly to legacy or scoped for the client build.");
  } else if (serverMode && clientMode !== serverMode) {
    errors.push("COUCHDB_AUTH_MODE and VITE_COUCHDB_AUTH_MODE must match.");
  }

  for (const name of ["COUCHDB_HOST", "COUCHDB_USER", "COUCHDB_PASSWORD"]) {
    if (!hasValue(serverEnv, name)) errors.push(`Missing required server setting: ${name}.`);
  }
  if (!hasValue(clientEnv, "VITE_COUCHDB_HOST")) {
    errors.push("Missing required client setting: VITE_COUCHDB_HOST.");
  }

  if (serverMode === "scoped") {
    for (const name of [
      "COUCHDB_PROVISIONER_USER",
      "COUCHDB_PROVISIONER_PASSWORD",
      "COUCHDB_JWT_PRIVATE_KEY",
      "COUCHDB_JWT_KEY_ID",
      "COUCHDB_JWT_ISSUER",
      "COUCHDB_JWT_AUDIENCE",
    ]) {
      if (!hasValue(serverEnv, name)) errors.push(`Missing scoped server setting: ${name}.`);
    }

    if (hasValue(serverEnv, "COUCHDB_JWT_PRIVATE_KEY")) {
      try {
        const key = createPrivateKey(String(serverEnv.COUCHDB_JWT_PRIVATE_KEY).replace(/\\n/g, "\n"));
        if (key.asymmetricKeyType !== "rsa") errors.push("COUCHDB_JWT_PRIVATE_KEY must be an RSA private key for RS256.");
      } catch {
        errors.push("COUCHDB_JWT_PRIVATE_KEY is not a valid RSA private key.");
      }
    }

    const ttl = serverEnv.COUCHDB_JWT_TTL_SECONDS;
    if (ttl !== undefined && ttl !== "" && (!/^\d+$/.test(String(ttl)) || Number(ttl) < 60 || Number(ttl) > 300)) {
      errors.push("COUCHDB_JWT_TTL_SECONDS must be between 60 and 300.");
    }
  }

  return { serverMode, clientMode, errors };
};
