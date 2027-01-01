import axios from "axios";
import { toWorshipSyncContentDbName } from "./couchDatabaseName.js";
import {
  createCouchContentValidatorDesignDoc,
  COUCH_CONTENT_VALIDATOR_ID,
  COUCH_CONTENT_VALIDATOR_VERSION,
} from "./couchContentValidator.js";
import { getCouchDbTenantRoles } from "./couchDbJwt.js";

/**
 * Content libraries (songs, overlays, etc.) live in CouchDB as
 * `worship-sync-<contentDatabaseKey>`. Church create previously only wrote the
 * Firestore church doc, so new churches pointed at a missing remote DB and the
 * controller never finished initial replication.
 */

export { toWorshipSyncContentDbName } from "./couchDatabaseName.js";

const couchAuthHeader = ({ user, password }) =>
  `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;

const initialDocumentMatches = (current, expected) =>
  Object.entries(expected).every(([key, value]) => {
    if (key === "createdAt" || key === "updatedAt") return true;
    return JSON.stringify(current?.[key]) === JSON.stringify(value);
  });

/**
 * PUT the church content database. Idempotent: already-exists (412) is success.
 * @returns {Promise<{ dbName: string, created: boolean }>}
 */
export const ensureWorshipSyncContentDatabase = async (
  contentDatabaseKey,
  {
    host = process.env.COUCHDB_HOST,
    user = process.env.COUCHDB_USER,
    password = process.env.COUCHDB_PASSWORD,
    request = axios,
  } = {},
) => {
  const dbName = toWorshipSyncContentDbName(contentDatabaseKey);
  if (!host || !user || !password) {
    const error = new Error("CouchDB is not configured.");
    error.statusCode = 503;
    throw error;
  }

  const url = `https://${host}/${encodeURIComponent(dbName)}`;
  try {
    const response = await request({
      method: "PUT",
      url,
      headers: {
        Authorization: couchAuthHeader({ user, password }),
        "Content-Type": "application/json",
      },
      maxRedirects: 0,
      timeout: 10000,
      // Empty body is fine for CouchDB create-db.
      data: {},
      validateStatus: (status) =>
        status === 201 || status === 200 || status === 412,
    });
    return {
      dbName,
      created: response.status === 201 || response.status === 200,
    };
  } catch (error) {
    const status = error?.response?.status;
    if (status === 412) {
      return { dbName, created: false };
    }
    const wrapped = new Error(
      error?.response?.data?.reason ||
        error?.message ||
        "Could not create church content database.",
    );
    wrapped.statusCode = status || 502;
    wrapped.cause = error;
    throw wrapped;
  }
};

const defaultSecurity = () => ({
  admins: { names: [], roles: ["_admin"] },
  // CouchDB treats an empty members list as open to ordinary reads and writes.
  // This unissued role keeps the database admin-only while the validator is installed.
  members: { names: [], roles: ["ws:content:provisioning-lock"] },
});

const tenantSecurity = (memberRole) => ({
  admins: { names: [], roles: ["_admin"] },
  members: { names: [], roles: [memberRole] },
});

const normalizeSecurity = (value) => ({
  admins: {
    names: [...(value?.admins?.names || [])].sort(),
    roles: [...(value?.admins?.roles || [])].sort(),
  },
  members: {
    names: [...(value?.members?.names || [])].sort(),
    roles: [...(value?.members?.roles || [])].sort(),
  },
});

const getProvisioningConfig = (options = {}) => {
  const explicitBaseUrl = Object.prototype.hasOwnProperty.call(options, "baseUrl");
  const explicitHost = Object.prototype.hasOwnProperty.call(options, "host");
  // An explicit test endpoint is a complete, isolated connection target. Never
  // combine it with production endpoint or credentials from the process env.
  const host = explicitHost
    ? options.host
    : explicitBaseUrl ? undefined : process.env.COUCHDB_HOST;
  const user = Object.prototype.hasOwnProperty.call(options, "user")
    ? options.user
    : explicitBaseUrl ? undefined : process.env.COUCHDB_PROVISIONER_USER;
  const password = Object.prototype.hasOwnProperty.call(options, "password")
    ? options.password
    : explicitBaseUrl ? undefined : process.env.COUCHDB_PROVISIONER_PASSWORD;
  const { baseUrl, request = axios } = options;
  if ((!explicitBaseUrl && !host) || !user || !password) {
    const error = new Error("Scoped CouchDB provisioning is not configured.");
    error.statusCode = 503;
    throw error;
  }
  const headers = {
    Authorization: couchAuthHeader({ user, password }),
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (!explicitBaseUrl && /[\/?#@]/.test(String(host || ""))) {
    const error = new Error("Scoped CouchDB provisioning host must be a hostname and optional port.");
    error.statusCode = 503;
    throw error;
  }
  let parsedOrigin;
  try {
    if (explicitBaseUrl && typeof baseUrl !== "string") throw new TypeError("baseUrl must be a string");
    parsedOrigin = new URL(explicitBaseUrl ? baseUrl : `https://${host}`);
  } catch {
    const error = new Error("Scoped CouchDB provisioning has an invalid host.");
    error.statusCode = 503;
    throw error;
  }
  const localHttp =
    explicitBaseUrl &&
    parsedOrigin.protocol === "http:" &&
    ["127.0.0.1", "localhost", "::1"].includes(parsedOrigin.hostname.replace(/^\[|\]$/g, ""));
  if (
    (parsedOrigin.protocol !== "https:" && !localHttp) ||
    !parsedOrigin.hostname ||
    parsedOrigin.username ||
    parsedOrigin.password ||
    (parsedOrigin.pathname !== "/" && parsedOrigin.pathname !== "") ||
    parsedOrigin.search ||
    parsedOrigin.hash
  ) {
    const error = new Error("Scoped CouchDB provisioning requires HTTPS or an explicit loopback test URL.");
    error.statusCode = 503;
    throw error;
  }
  return {
    request,
    headers,
    origin: parsedOrigin.origin,
    url: (dbName, suffix = "") =>
      `${parsedOrigin.origin}/${encodeURIComponent(dbName)}${suffix}`,
  };
};

const assertRestrictiveDefaultSecurity = async (config) => {
  const response = await config.request({
    method: "GET",
    url: `${config.origin}/_node/_local/_config/couchdb/default_security`,
    headers: config.headers,
    maxRedirects: 0,
    timeout: 10000,
    validateStatus: () => true,
  });
  if (response.status !== 200 || response.data !== "admin_only") {
    const error = new Error(
      "CouchDB default_security must be verified as admin_only before creating tenant databases.",
    );
    error.statusCode = response.status >= 400 ? response.status : 503;
    throw error;
  }
};

const callCouch = async (config, method, dbName, suffix, data) => {
  const response = await config.request({
    method,
    url: config.url(dbName, suffix),
    headers: config.headers,
    ...(data === undefined ? {} : { data }),
    maxRedirects: 0,
    timeout: 10000,
    validateStatus: () => true,
  });
  return response;
};

const assertCouchSuccess = (response, allowed, message) => {
  if (allowed.includes(response.status)) return;
  const error = new Error(message);
  error.statusCode = response.status >= 400 ? response.status : 502;
  throw error;
};

/** Shared authenticated CouchDB request helpers for database security tooling. */
export const createCouchDbProvisioningClient = (options = {}) => {
  const config = getProvisioningConfig(options);
  return {
    call: (method, dbName, suffix = "", data) =>
      callCouch(config, method, dbName, suffix, data),
    assertSuccess: assertCouchSuccess,
    assertRestrictiveDefaultSecurity: () => assertRestrictiveDefaultSecurity(config),
  };
};

const readExistingValidator = async (config, dbName) => {
  const response = await callCouch(
    config,
    "GET",
    dbName,
    `/${COUCH_CONTENT_VALIDATOR_ID}`,
  );
  if (response.status === 404) return null;
  assertCouchSuccess(response, [200], "Could not inspect the content validator.");
  return response.data;
};

const writeValidator = async (config, dbName) => {
  const existing = await readExistingValidator(config, dbName);
  const allowedExistingFields = new Set([
    "_id",
    "_rev",
    "language",
    "validatorVersion",
    "validate_doc_update",
  ]);
  if (
    existing &&
    Object.keys(existing).some((key) => !allowedExistingFields.has(key))
  ) {
    const error = new Error(
      "The reserved content security design document contains unexpected fields.",
    );
    error.statusCode = 409;
    throw error;
  }

  const designDoc = createCouchContentValidatorDesignDoc(dbName, {
    ...(existing || {}),
    ...(existing?._rev ? { _rev: existing._rev } : {}),
  });
  const response = await callCouch(
    config,
    "PUT",
    dbName,
    `/${COUCH_CONTENT_VALIDATOR_ID}`,
    designDoc,
  );
  assertCouchSuccess(response, [201, 202], "Could not install the content validator.");
};

export const inspectWorshipSyncContentDatabaseSecurity = async (
  contentDatabaseKey,
  options = {},
) => {
  const dbName = toWorshipSyncContentDbName(contentDatabaseKey);
  const config = getProvisioningConfig(options);
  const roles = getCouchDbTenantRoles(dbName);
  const [securityResponse, validator] = await Promise.all([
    callCouch(config, "GET", dbName, "/_security"),
    readExistingValidator(config, dbName),
  ]);
  if (securityResponse.status === 404) {
    return {
      dbName,
      exists: false,
      secured: false,
      reason: "database-missing",
      expectedMemberRole: roles.member,
    };
  }
  assertCouchSuccess(
    securityResponse,
    [200],
    "Could not inspect the content database security object.",
  );
  const expectedValidator = createCouchContentValidatorDesignDoc(dbName);
  const securityMatches =
    JSON.stringify(normalizeSecurity(securityResponse.data)) ===
    JSON.stringify(normalizeSecurity(tenantSecurity(roles.member)));
  const validatorMatches =
    validator?.validatorVersion === COUCH_CONTENT_VALIDATOR_VERSION &&
    validator?.language === expectedValidator.language &&
    validator?.validate_doc_update === expectedValidator.validate_doc_update;
  return {
    dbName,
    exists: true,
    secured: securityMatches && validatorMatches,
    securityMatches,
    validatorMatches,
    reason: securityMatches && validatorMatches ? "ready" : "configuration-mismatch",
    expectedMemberRole: roles.member,
  };
};

/**
 * Creates and secures a missing tenant content database. Existing databases
 * are only inspected here; applying their ACL/validator changes belongs to
 * the explicit backfill command so a token request cannot silently migrate a
 * production database.
 */
export const ensureNewWorshipSyncContentDatabaseSecure = async (
  contentDatabaseKey,
  options = {},
) => {
  const dbName = toWorshipSyncContentDbName(contentDatabaseKey);
  const config = getProvisioningConfig(options);
  const roles = getCouchDbTenantRoles(dbName);
  const existsResponse = await callCouch(config, "HEAD", dbName, "");
  if (existsResponse.status === 200) {
    const inspection = await inspectWorshipSyncContentDatabaseSecurity(dbName, options);
    if (!inspection.secured) {
      const error = new Error(
        "This existing content database needs an approved security backfill before it can issue scoped credentials.",
      );
      error.statusCode = 503;
      error.securityInspection = inspection;
      throw error;
    }
    return { ...inspection, created: false };
  }
  assertCouchSuccess(existsResponse, [404], "Could not inspect the content database.");

  await assertRestrictiveDefaultSecurity(config);

  const created = await callCouch(config, "PUT", dbName, "", {});
  if (created.status === 412) {
    const inspection = await inspectWorshipSyncContentDatabaseSecurity(dbName, options);
    if (!inspection.secured) {
      const error = new Error("Content database creation raced an unconfigured database.");
      error.statusCode = 503;
      throw error;
    }
    return { ...inspection, created: false };
  }
  assertCouchSuccess(created, [201, 202], "Could not create the content database.");

  await applyWorshipSyncContentDatabaseSecurity(dbName, options);
  const inspection = await inspectWorshipSyncContentDatabaseSecurity(dbName, options);
  if (!inspection.secured) {
    const error = new Error("Content database security verification failed.");
    error.statusCode = 503;
    error.securityInspection = inspection;
    throw error;
  }
  return { ...inspection, created: true };
};

/** Uses secured creation for new churches whenever the app is in scoped mode. */
export const ensureWorshipSyncContentDatabaseForAuthMode = (
  contentDatabaseKey,
  options = {},
) => {
  const { authMode = process.env.COUCHDB_AUTH_MODE, ...provisioningOptions } = options;
  if (String(authMode || "").trim().toLowerCase() === "scoped") {
    return ensureNewWorshipSyncContentDatabaseSecure(
      contentDatabaseKey,
      provisioningOptions,
    );
  }
  return ensureWorshipSyncContentDatabase(contentDatabaseKey, provisioningOptions);
};

/** Applies the secured ACL/validator sequence to an already existing database. */
export const applyWorshipSyncContentDatabaseSecurity = async (
  contentDatabaseKey,
  options = {},
) => {
  const dbName = toWorshipSyncContentDbName(contentDatabaseKey);
  const config = getProvisioningConfig(options);
  const roles = getCouchDbTenantRoles(dbName);

  const lockdown = await callCouch(
    config,
    "PUT",
    dbName,
    "/_security",
    defaultSecurity(),
  );
  assertCouchSuccess(lockdown, [200, 202], "Could not lock down the content database.");

  await writeValidator(config, dbName);

  const grantTenant = await callCouch(
    config,
    "PUT",
    dbName,
    "/_security",
    tenantSecurity(roles.member),
  );
  assertCouchSuccess(
    grantTenant,
    [200, 202],
    "Could not configure tenant content access.",
  );
  return { dbName, memberRole: roles.member };
};

export const provisionInitialOutlineDocuments = async (
  contentDatabaseKey,
  {
    host = process.env.COUCHDB_HOST,
    user = process.env.COUCHDB_USER,
    password = process.env.COUCHDB_PASSWORD,
    request = axios,
    createdAt = new Date().toISOString(),
  } = {},
) => {
  const dbName = toWorshipSyncContentDbName(contentDatabaseKey);
  if (!host || !user || !password) {
    const error = new Error("CouchDB is not configured.");
    error.statusCode = 503;
    throw error;
  }

  const baseUrl = `https://${host}/${encodeURIComponent(dbName)}`;
  const headers = {
    Authorization: couchAuthHeader({ user, password }),
    "Content-Type": "application/json",
  };
  const outline = { _id: "New Outline", name: "New Outline" };
  const docs = [
    {
      _id: outline._id,
      name: outline.name,
      items: [],
      overlays: [],
      createdAt,
      updatedAt: createdAt,
      docType: "itemListDetails",
    },
    {
      _id: "ItemLists",
      itemLists: [outline],
      activeList: outline,
      createdAt,
      updatedAt: createdAt,
      docType: "itemLists",
    },
  ];

  for (const doc of docs) {
    const docUrl = `${baseUrl}/${encodeURIComponent(doc._id)}`;
    const current = await request({
      method: "GET",
      url: docUrl,
      headers,
      validateStatus: (status) => status === 200 || status === 404,
    });
    if (current.status === 200) {
      if (initialDocumentMatches(current.data, doc)) continue;
      const error = new Error(`The initial outline document ${doc._id} already exists with different content.`);
      error.statusCode = 409;
      throw error;
    }

    const created = await request({
      method: "PUT",
      url: docUrl,
      headers: { ...headers, "If-None-Match": "*" },
      data: doc,
      validateStatus: (status) => status === 201 || status === 202 || status === 409 || status === 412,
    });
    if (created.status === 201 || created.status === 202) continue;

    const raced = await request({
      method: "GET",
      url: docUrl,
      headers,
      validateStatus: (status) => status === 200 || status === 404,
    });
    const matches = raced.status === 200 && initialDocumentMatches(raced.data, doc);
    if (!matches) {
      const error = new Error(`Could not verify the initial outline document ${doc._id}.`);
      error.statusCode = 409;
      throw error;
    }
  }

  return { dbName, docs };
};