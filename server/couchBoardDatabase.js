import { createCouchDbProvisioningClient } from "./couchContentDatabase.js";
import { toWorshipSyncBoardsDbName } from "./couchDatabaseName.js";
import { getCouchDbBoardRole } from "./couchDbJwt.js";
import {
  COUCH_BOARD_VALIDATOR_ID,
  COUCH_BOARD_VALIDATOR_VERSION,
  createCouchBoardValidatorDesignDoc,
} from "./couchBoardValidator.js";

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

const boardSecurity = (readerRole) => ({
  admins: { names: [], roles: ["_admin"] },
  members: { names: [], roles: [readerRole] },
});

const readValidator = async (client, dbName) => {
  const response = await client.call("GET", dbName, `/${COUCH_BOARD_VALIDATOR_ID}`);
  if (response.status === 404) return null;
  client.assertSuccess(response, [200], "Could not inspect the board validator.");
  return response.data;
};

const writeValidator = async (client, dbName, contentDatabaseKey, existing) => {
  const allowed = new Set(["_id", "_rev", "language", "validatorVersion", "validate_doc_update"]);
  if (existing && Object.keys(existing).some((key) => !allowed.has(key))) {
    const error = new Error("The reserved board security design document contains unexpected fields.");
    error.statusCode = 409;
    throw error;
  }
  const designDoc = createCouchBoardValidatorDesignDoc(contentDatabaseKey, {
    ...(existing || {}),
    ...(existing?._rev ? { _rev: existing._rev } : {}),
  });
  const response = await client.call("PUT", dbName, `/${COUCH_BOARD_VALIDATOR_ID}`, designDoc);
  client.assertSuccess(response, [201, 202], "Could not install the board validator.");
};

export const inspectWorshipSyncBoardDatabaseSecurity = async (contentDatabaseKey, options = {}) => {
  const dbName = toWorshipSyncBoardsDbName(contentDatabaseKey);
  const role = getCouchDbBoardRole(contentDatabaseKey).reader;
  const client = createCouchDbProvisioningClient(options);
  const [head, securityResponse, validator] = await Promise.all([
    client.call("HEAD", dbName),
    client.call("GET", dbName, "/_security"),
    readValidator(client, dbName),
  ]);
  if (head.status === 404 || securityResponse.status === 404) {
    return { dbName, exists: false, secured: false, reason: "database-missing", expectedMemberRole: role };
  }
  client.assertSuccess(head, [200], "Could not inspect the board database.");
  client.assertSuccess(securityResponse, [200], "Could not inspect board database security.");
  const expected = createCouchBoardValidatorDesignDoc(contentDatabaseKey);
  const securityMatches = JSON.stringify(normalizeSecurity(securityResponse.data)) ===
    JSON.stringify(normalizeSecurity(boardSecurity(role)));
  const validatorMatches = validator?.validatorVersion === COUCH_BOARD_VALIDATOR_VERSION &&
    validator?.language === expected.language &&
    validator?.validate_doc_update === expected.validate_doc_update;
  return {
    dbName,
    exists: true,
    secured: securityMatches && validatorMatches,
    securityMatches,
    validatorMatches,
    reason: securityMatches && validatorMatches ? "ready" : "configuration-mismatch",
    expectedMemberRole: role,
  };
};

export const applyWorshipSyncBoardDatabaseSecurity = async (contentDatabaseKey, options = {}) => {
  const dbName = toWorshipSyncBoardsDbName(contentDatabaseKey);
  const role = getCouchDbBoardRole(contentDatabaseKey).reader;
  const client = createCouchDbProvisioningClient(options);
  const inspection = await inspectWorshipSyncBoardDatabaseSecurity(contentDatabaseKey, options);
  if (!inspection.exists) {
    const error = new Error("The tenant board database is missing; provisioning will not migrate shared board data.");
    error.statusCode = 404;
    throw error;
  }
  if (inspection.secured) return { dbName, readerRole: role, changed: false };

  const lockdown = await client.call("PUT", dbName, "/_security", {
    admins: { names: [], roles: ["_admin"] },
    members: { names: [], roles: ["ws:boards:provisioning-lock"] },
  });
  client.assertSuccess(lockdown, [200, 202], "Could not lock down the board database.");
  await writeValidator(client, dbName, contentDatabaseKey, await readValidator(client, dbName));
  const grant = await client.call("PUT", dbName, "/_security", boardSecurity(role));
  client.assertSuccess(grant, [200, 202], "Could not configure board reader access.");

  const verified = await inspectWorshipSyncBoardDatabaseSecurity(contentDatabaseKey, options);
  if (!verified.secured) {
    const error = new Error("Board database security verification failed.");
    error.statusCode = 503;
    error.securityInspection = verified;
    throw error;
  }
  return { dbName, readerRole: role, changed: true };
};

/** Create/secure a new tenant DB; existing DBs are only inspected. */
export const ensureNewWorshipSyncBoardDatabaseSecure = async (contentDatabaseKey, options = {}) => {
  const dbName = toWorshipSyncBoardsDbName(contentDatabaseKey);
  const client = createCouchDbProvisioningClient(options);
  const head = await client.call("HEAD", dbName);
  if (head.status === 200) {
    const inspection = await inspectWorshipSyncBoardDatabaseSecurity(contentDatabaseKey, options);
    if (!inspection.secured) {
      const error = new Error("This existing board database needs an approved security backfill before scoped credentials can be issued.");
      error.statusCode = 503;
      error.securityInspection = inspection;
      throw error;
    }
    return { ...inspection, created: false };
  }
  client.assertSuccess(head, [404], "Could not inspect the board database.");
  await client.assertRestrictiveDefaultSecurity();
  const create = await client.call("PUT", dbName, "", {});
  if (create.status === 412) {
    const inspection = await inspectWorshipSyncBoardDatabaseSecurity(contentDatabaseKey, options);
    if (!inspection.secured) {
      const error = new Error("Board database creation raced an unconfigured database.");
      error.statusCode = 503;
      throw error;
    }
    return { ...inspection, created: false };
  }
  client.assertSuccess(create, [201, 202], "Could not create the tenant board database.");
  await applyWorshipSyncBoardDatabaseSecurity(contentDatabaseKey, options);
  const verified = await inspectWorshipSyncBoardDatabaseSecurity(contentDatabaseKey, options);
  if (!verified.secured) {
    const error = new Error("New board database security verification failed.");
    error.statusCode = 503;
    error.securityInspection = verified;
    throw error;
  }
  return { ...verified, created: true };
};

export const ensureWorshipSyncBoardDatabaseSecure = async (contentDatabaseKey, options = {}) => {
  const inspection = await inspectWorshipSyncBoardDatabaseSecurity(contentDatabaseKey, options);
  if (!inspection.secured) {
    const error = new Error("The tenant board database is not provisioned for scoped access.");
    error.statusCode = 503;
    error.securityInspection = inspection;
    throw error;
  }
  return inspection;
};
