import { createHash, createSign, randomUUID } from "node:crypto";

import { toWorshipSyncBoardsDbName, toWorshipSyncContentDbName } from "./couchDatabaseName.js";
import { BIBLE_DATABASE_NAME, BIBLE_READER_ROLE } from "./couchDbConstants.js";

const encodeBase64Url = (value) =>
  Buffer.from(value).toString("base64url");

const cleanTokenValue = (value) =>
  typeof value === "string" ? value.trim() : "";

export const getCouchDbTenantRoles = (databaseName) => {
  const canonicalDatabaseName = toWorshipSyncContentDbName(databaseName);
  const tenantId = createHash("sha256")
    .update(canonicalDatabaseName)
    .digest("hex");
  const prefix = `ws:content:${tenantId}`;
  return {
    canonicalDatabaseName,
    tenantId,
    member: `${prefix}:member`,
    full: `${prefix}:full`,
    music: `${prefix}:music`,
  };
};

export const getCouchDbBoardRole = (contentDatabaseKey) => {
  const databaseName = toWorshipSyncBoardsDbName(contentDatabaseKey);
  const tenantId = createHash("sha256").update(databaseName).digest("hex");
  return {
    databaseName,
    tenantId,
    reader: `ws:boards:${tenantId}:reader`,
  };
};

export const resolveCouchDbCapabilities = (bootstrap) => {
  if (
    !bootstrap?.authenticated ||
    !["human", "workstation"].includes(bootstrap.sessionKind) ||
    bootstrap.churchStatus !== "active"
  ) {
    const error = new Error("A current WorshipSync church session is required.");
    error.statusCode = 401;
    throw error;
  }

  const churchId = cleanTokenValue(bootstrap.churchId);
  const database = cleanTokenValue(bootstrap.database);
  const identity = bootstrap.sessionKind === "human"
    ? cleanTokenValue(bootstrap.user?.uid)
    : cleanTokenValue(bootstrap.device?.deviceId);
  if (!churchId || !database || !identity) {
    const error = new Error("A current WorshipSync church session is required.");
    error.statusCode = 401;
    throw error;
  }

  const hasControllerAccessClaim = bootstrap.controllerAccess !== undefined && bootstrap.controllerAccess !== null;
  const requestedAccess = cleanTokenValue(
    hasControllerAccessClaim ? bootstrap.controllerAccess : bootstrap.appAccess,
  );
  const isHumanChurchAdmin = bootstrap.sessionKind === "human" && bootstrap.role === "admin";
  const hasServicePlanningAccess = bootstrap.sessionKind === "human" &&
    ["view", "edit"].includes(cleanTokenValue(bootstrap.permissions?.services));
  const access = isHumanChurchAdmin
    ? "full"
    : ["full", "music", "view"].includes(requestedAccess)
      ? requestedAccess
      : hasServicePlanningAccess && ["none", "member"].includes(requestedAccess)
        ? "view"
        : "";
  if (!["full", "music", "view"].includes(access)) {
    const error = new Error("CouchDB content access is not available for this session.");
    error.statusCode = 403;
    throw error;
  }

  return {
    churchId,
    database: toWorshipSyncContentDbName(database),
    identity:
      bootstrap.sessionKind === "workstation"
        ? `workstation:${identity}`
        : identity,
    access,
    sessionKind: bootstrap.sessionKind,
  };
};

/** Board documents include hidden posts and moderation metadata. */
export const canReadCouchDbBoardDatabase = (bootstrap) => {
  const resolved = resolveCouchDbCapabilities(bootstrap);
  if (resolved.sessionKind === "workstation") return resolved.access === "full";
  return resolved.access === "full" || bootstrap?.permissions?.boards?.moderate === true;
};

export const issueCouchDbJwt = ({
  bootstrap,
  privateKey = process.env.COUCHDB_JWT_PRIVATE_KEY,
  keyId = process.env.COUCHDB_JWT_KEY_ID,
  issuer = process.env.COUCHDB_JWT_ISSUER,
  audience = process.env.COUCHDB_JWT_AUDIENCE,
  lifetimeSeconds = process.env.COUCHDB_JWT_TTL_SECONDS,
  includeBibleDatabase = true,
  includeBoardDatabase = false,
  now = Date.now(),
  id = randomUUID,
} = {}) => {
  const resolved = resolveCouchDbCapabilities(bootstrap);
  if (includeBoardDatabase === true && !canReadCouchDbBoardDatabase(bootstrap)) {
    const error = new Error("Board synchronization is not available for this session.");
    error.statusCode = 403;
    throw error;
  }
  const signingKey = cleanTokenValue(privateKey).replace(/\\n/g, "\n");
  const kid = cleanTokenValue(keyId);
  const iss = cleanTokenValue(issuer);
  const aud = cleanTokenValue(audience);
  const ttl = Number(lifetimeSeconds || 300);
  if (!signingKey || !kid || !iss || !aud) {
    const error = new Error("Scoped CouchDB authentication is not configured.");
    error.statusCode = 503;
    throw error;
  }
  if (!Number.isSafeInteger(ttl) || ttl < 60 || ttl > 300) {
    const error = new Error("COUCHDB_JWT_TTL_SECONDS must be between 60 and 300.");
    error.statusCode = 503;
    throw error;
  }

  const issuedAt = Math.floor(now / 1000);
  const expiresAtSeconds = issuedAt + ttl;
  const roles = getCouchDbTenantRoles(resolved.database);
  const canReadBible = includeBibleDatabase === true;
  const canReadBoards = includeBoardDatabase === true;
  const couchRoles = [roles.member];
  if (canReadBible) couchRoles.push(BIBLE_READER_ROLE);
  if (canReadBoards) couchRoles.push(getCouchDbBoardRole(resolved.database).reader);
  if (resolved.access === "full") couchRoles.push(roles.full);
  if (resolved.access === "music") couchRoles.push(roles.music);

  const header = { alg: "RS256", typ: "JWT", kid };
  const payload = {
    sub: resolved.identity,
    iss,
    aud,
    iat: issuedAt,
    exp: expiresAtSeconds,
    jti: id(),
    church_id: resolved.churchId,
    account_id: resolved.identity,
    "_couchdb.roles": couchRoles,
  };
  const unsigned = `${encodeBase64Url(JSON.stringify(header))}.${encodeBase64Url(JSON.stringify(payload))}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const token = `${unsigned}.${signer.sign(signingKey, "base64url")}`;

  return {
    database: resolved.database,
    authorizedDatabases: [
      resolved.database,
      ...(canReadBible ? [BIBLE_DATABASE_NAME] : []),
      ...(canReadBoards ? [getCouchDbBoardRole(resolved.database).databaseName] : []),
    ],
    token,
    expiresAt: new Date(expiresAtSeconds * 1000).toISOString(),
  };
};
