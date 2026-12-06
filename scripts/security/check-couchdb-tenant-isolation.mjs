#!/usr/bin/env node

/**
 * GET-only post-cutover check. It never writes CouchDB data or prints tokens.
 * Run only after the scoped JWT issuer and database roles are deployed.
 */

const required = [
  "COUCHDB_BASE_URL",
  "COUCHDB_INSPECT_USERNAME",
  "COUCHDB_INSPECT_PASSWORD",
  "TENANT_A_DB",
  "TENANT_B_DB",
  "OLD_AUTHSESSION",
  "OLD_COUCHDB_USERNAME",
  "OLD_COUCHDB_PASSWORD",
  "TENANT_A_JWT",
  "TENANT_A_ROLE",
  "TENANT_A_ALLOWED_ROLES",
  "TENANT_B_JWT",
  "TENANT_B_ROLE",
  "TENANT_B_ALLOWED_ROLES",
];

const missing = required.filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Missing required environment variables: ${missing.join(", ")}`);
  process.exit(2);
}

const base = new URL(process.env.COUCHDB_BASE_URL);
if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
  console.error("COUCHDB_BASE_URL must be an HTTPS origin without embedded credentials, query, or fragment.");
  process.exit(2);
}

if (process.env.TENANT_A_DB === process.env.TENANT_B_DB) {
  console.error("TENANT_A_DB and TENANT_B_DB must be different database names.");
  process.exit(2);
}

const urlFor = (path) => new URL(path.replace(/^\//, ""), `${base.origin}/`).toString();
const request = async (path, headers = {}) => {
  const response = await fetch(urlFor(path), {
    method: "GET",
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  const body = await response.text();
  let json = null;
  try {
    json = JSON.parse(body);
  } catch {
    // A non-JSON CouchDB error response is still useful as an HTTP result.
  }
  return { status: response.status, json };
};

const pass = (label) => console.log(`PASS ${label}`);
const fail = (label, status) => {
  console.error(`FAIL ${label} (HTTP ${status})`);
  process.exitCode = 1;
};

const expectDenied = async (label, path, headers = {}) => {
  const { status } = await request(path, headers);
  if (status === 401 || status === 403) pass(`${label}: denied (${status})`);
  else fail(`${label}: expected 401/403`, status);
};

const expectAnonymousOrDenied = async (label, headers) => {
  const { status, json } = await request("/_session", headers);
  const userCtx = json?.userCtx;
  const anonymous = status === 200 && !userCtx?.name && !(userCtx?.roles || []).length;
  if (status === 401 || status === 403 || anonymous) {
    pass(`${label}: not authenticated${status === 200 ? " (anonymous)" : ` (${status})`}`);
  } else {
    fail(`${label}: old identity remains authenticated`, status);
  }
};

const parseAllowedRoles = (name) =>
  new Set(process.env[name].split(",").map((role) => role.trim()).filter(Boolean));

const expectScopedSession = async (
  label,
  token,
  expectedRole,
  foreignRole,
  allowedRoles,
) => {
  const { status, json } = await request("/_session", {
    Authorization: `Bearer ${token}`,
  });
  const roles = json?.userCtx?.roles || [];
  const ok =
    status === 200 &&
    json?.userCtx?.name &&
    roles.includes(expectedRole) &&
    !roles.includes(foreignRole) &&
    roles.every((role) => allowedRoles.has(role)) &&
    !roles.some((role) => role === "_admin" || /(^|:)admin($|:)/i.test(role));
  if (ok) pass(`${label}: authenticated with only the allow-listed tenant roles`);
  else fail(`${label}: unexpected identity or roles`, status);
};

const assertDatabaseAvailable = async (databaseName) => {
  const db = encodeURIComponent(databaseName);
  const inspection = await request(`/${db}`, {
    Authorization: `Basic ${Buffer.from(
      `${process.env.COUCHDB_INSPECT_USERNAME}:${process.env.COUCHDB_INSPECT_PASSWORD}`,
    ).toString("base64")}`,
  });
  if (inspection.status === 200) {
    pass(`${databaseName}: database exists (verified with inspection credential)`);
    return;
  }
  if (inspection.status === 404) {
    console.error(`UNAVAILABLE ${databaseName}: CouchDB reports that the database does not exist.`);
  } else {
    console.error(`UNAVAILABLE ${databaseName}: existence could not be verified (HTTP ${inspection.status}).`);
  }
  process.exitCode = 1;
  throw new Error("Database preflight failed; authorization results would be inconclusive.");
};

try {
  const a = encodeURIComponent(process.env.TENANT_A_DB);
  const b = encodeURIComponent(process.env.TENANT_B_DB);
  await assertDatabaseAvailable(process.env.TENANT_A_DB);
  await assertDatabaseAvailable(process.env.TENANT_B_DB);
  const oldCookie = { Cookie: `AuthSession=${process.env.OLD_AUTHSESSION}` };
  const oldBasic = {
    Authorization: `Basic ${Buffer.from(
      `${process.env.OLD_COUCHDB_USERNAME}:${process.env.OLD_COUCHDB_PASSWORD}`,
    ).toString("base64")}`,
  };
  const jwtA = { Authorization: `Bearer ${process.env.TENANT_A_JWT}` };
  const jwtB = { Authorization: `Bearer ${process.env.TENANT_B_JWT}` };

  await expectDenied("anonymous church A", `/${a}/_all_docs?limit=0`);
  await expectDenied("anonymous church B", `/${b}/_all_docs?limit=0`);
  await expectAnonymousOrDenied("captured legacy AuthSession", oldCookie);
  await expectDenied("legacy AuthSession church A", `/${a}/_all_docs?limit=0`, oldCookie);
  await expectDenied("legacy AuthSession church B", `/${b}/_all_docs?limit=0`, oldCookie);
  await expectAnonymousOrDenied("legacy shared Basic credential", oldBasic);
  await expectDenied("legacy Basic credential church A", `/${a}/_all_docs?limit=0`, oldBasic);
  await expectDenied("legacy Basic credential church B", `/${b}/_all_docs?limit=0`, oldBasic);

  await expectScopedSession(
    "church A JWT",
    process.env.TENANT_A_JWT,
    process.env.TENANT_A_ROLE,
    process.env.TENANT_B_ROLE,
    parseAllowedRoles("TENANT_A_ALLOWED_ROLES"),
  );
  await expectScopedSession(
    "church B JWT",
    process.env.TENANT_B_JWT,
    process.env.TENANT_B_ROLE,
    process.env.TENANT_A_ROLE,
    parseAllowedRoles("TENANT_B_ALLOWED_ROLES"),
  );

  const [aToA, aToB, bToB, bToA] = await Promise.all([
    request(`/${a}/_all_docs?limit=0`, jwtA),
    request(`/${b}/_all_docs?limit=0`, jwtA),
    request(`/${b}/_all_docs?limit=0`, jwtB),
    request(`/${a}/_all_docs?limit=0`, jwtB),
  ]);
  if (aToA.status === 200) pass("church A JWT can read church A");
  else fail("church A JWT should read church A", aToA.status);
  if (aToB.status === 401 || aToB.status === 403) pass(`church A JWT denied from church B (${aToB.status})`);
  else fail("church A JWT must not read church B", aToB.status);
  if (bToB.status === 200) pass("church B JWT can read church B");
  else fail("church B JWT should read church B", bToB.status);
  if (bToA.status === 401 || bToA.status === 403) pass(`church B JWT denied from church A (${bToA.status})`);
  else fail("church B JWT must not read church A", bToA.status);

  console.log("GET-only authorization checks complete. No database writes were attempted.");
} catch (error) {
  console.error(`ERROR CouchDB authorization check failed: ${error?.name || "request error"}`);
  process.exitCode = 1;
}
