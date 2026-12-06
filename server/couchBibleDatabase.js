import { createCouchDbProvisioningClient } from "./couchContentDatabase.js";
import { BIBLE_DATABASE_NAME, BIBLE_READER_ROLE } from "./couchDbConstants.js";
import {
  COUCH_BIBLE_VALIDATOR_ID,
  COUCH_BIBLE_VALIDATOR_VERSION,
  createCouchBibleValidatorDesignDoc,
} from "./couchBibleValidator.js";

export { BIBLE_DATABASE_NAME, BIBLE_READER_ROLE };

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

const bibleSecurity = () => ({
  admins: { names: [], roles: ["_admin"] },
  members: { names: [], roles: [BIBLE_READER_ROLE] },
});

const readValidator = async (client) => {
  const response = await client.call("GET", BIBLE_DATABASE_NAME, `/${COUCH_BIBLE_VALIDATOR_ID}`);
  if (response.status === 404) return null;
  client.assertSuccess(response, [200], "Could not inspect the Bible validator.");
  return response.data;
};

const writeValidator = async (client, existing) => {
  const allowedFields = new Set(["_id", "_rev", "language", "validatorVersion", "validate_doc_update"]);
  if (existing && Object.keys(existing).some((key) => !allowedFields.has(key))) {
    const error = new Error("The reserved Bible security design document contains unexpected fields.");
    error.statusCode = 409;
    throw error;
  }
  const designDoc = createCouchBibleValidatorDesignDoc({
    ...(existing || {}),
    ...(existing?._rev ? { _rev: existing._rev } : {}),
  });
  const response = await client.call(
    "PUT",
    BIBLE_DATABASE_NAME,
    `/${COUCH_BIBLE_VALIDATOR_ID}`,
    designDoc,
  );
  client.assertSuccess(response, [201, 202], "Could not install the Bible validator.");
};

export const inspectWorshipSyncBibleDatabaseSecurity = async (options = {}) => {
  const client = createCouchDbProvisioningClient(options);
  const [securityResponse, validator] = await Promise.all([
    client.call("GET", BIBLE_DATABASE_NAME, "/_security"),
    readValidator(client),
  ]);
  if (securityResponse.status === 404) {
    return {
      dbName: BIBLE_DATABASE_NAME,
      exists: false,
      secured: false,
      reason: "database-missing",
      expectedMemberRole: BIBLE_READER_ROLE,
    };
  }
  client.assertSuccess(securityResponse, [200], "Could not inspect the Bible database security object.");

  const expectedValidator = createCouchBibleValidatorDesignDoc();
  const securityMatches = JSON.stringify(normalizeSecurity(securityResponse.data)) ===
    JSON.stringify(normalizeSecurity(bibleSecurity()));
  const validatorMatches =
    validator?.validatorVersion === COUCH_BIBLE_VALIDATOR_VERSION &&
    validator?.language === expectedValidator.language &&
    validator?.validate_doc_update === expectedValidator.validate_doc_update;
  return {
    dbName: BIBLE_DATABASE_NAME,
    exists: true,
    secured: securityMatches && validatorMatches,
    securityMatches,
    validatorMatches,
    reason: securityMatches && validatorMatches ? "ready" : "configuration-mismatch",
    expectedMemberRole: BIBLE_READER_ROLE,
  };
};

/** Applies the read-only ACL and validator to the existing shared Bible DB. */
export const applyWorshipSyncBibleDatabaseSecurity = async (options = {}) => {
  const client = createCouchDbProvisioningClient(options);
  const inspection = await inspectWorshipSyncBibleDatabaseSecurity(options);
  if (!inspection.exists) {
    const error = new Error("The shared Bible database does not exist; provisioning will not create or migrate it.");
    error.statusCode = 404;
    throw error;
  }
  if (inspection.secured) return { dbName: BIBLE_DATABASE_NAME, memberRole: BIBLE_READER_ROLE, changed: false };

  const lockdown = await client.call(
    "PUT",
    BIBLE_DATABASE_NAME,
    "/_security",
    {
      admins: { names: [], roles: ["_admin"] },
      members: { names: [], roles: ["ws:bible:provisioning-lock"] },
    },
  );
  client.assertSuccess(lockdown, [200, 202], "Could not lock down the Bible database.");

  const existingValidator = await readValidator(client);
  await writeValidator(client, existingValidator);

  const grantReaders = await client.call(
    "PUT",
    BIBLE_DATABASE_NAME,
    "/_security",
    bibleSecurity(),
  );
  client.assertSuccess(grantReaders, [200, 202], "Could not configure Bible reader access.");

  const verified = await inspectWorshipSyncBibleDatabaseSecurity(options);
  if (!verified.secured) {
    const error = new Error("Bible database security verification failed.");
    error.statusCode = 503;
    error.securityInspection = verified;
    throw error;
  }
  return { dbName: BIBLE_DATABASE_NAME, memberRole: BIBLE_READER_ROLE, changed: true };
};

/** Credential issuance fails closed unless the shared DB was provisioned. */
export const ensureWorshipSyncBibleDatabaseSecure = async (options = {}) => {
  const inspection = await inspectWorshipSyncBibleDatabaseSecurity(options);
  if (!inspection.secured) {
    const error = new Error("The shared Bible database needs an approved security provisioning step before scoped credentials can be issued.");
    error.statusCode = 503;
    error.securityInspection = inspection;
    throw error;
  }
  return inspection;
};
