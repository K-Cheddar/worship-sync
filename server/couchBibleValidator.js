import { BIBLE_READER_ROLE } from "./couchDbConstants.js";

export const COUCH_BIBLE_VALIDATOR_ID = "_design/worshipsync_bible_security";
export const COUCH_BIBLE_VALIDATOR_VERSION = 1;

/** Client replication is read-only; the _admin provisioner owns Bible updates. */
export const createCouchBibleValidator = () => `function(newDoc, oldDoc, userCtx) {
  var userRoles = userCtx && userCtx.roles ? userCtx.roles : [];
  if (userRoles.indexOf("_admin") !== -1) return;
  if (userRoles.indexOf(${JSON.stringify(BIBLE_READER_ROLE)}) === -1) {
    throw({unauthorized: "A Bible reader role is required."});
  }
  throw({forbidden: "Bible content is read-only."});
}`;

export const createCouchBibleValidatorDesignDoc = (existing = {}) => ({
  ...existing,
  _id: COUCH_BIBLE_VALIDATOR_ID,
  language: "javascript",
  validatorVersion: COUCH_BIBLE_VALIDATOR_VERSION,
  validate_doc_update: createCouchBibleValidator(),
});
