import { getCouchDbBoardRole } from "./couchDbJwt.js";

export const COUCH_BOARD_VALIDATOR_ID = "_design/worshipsync_board_security";
export const COUCH_BOARD_VALIDATOR_VERSION = 1;

/** Board replication is read-only. All legitimate changes use server APIs. */
export const createCouchBoardValidator = (contentDatabaseKey) => {
  const readerRole = getCouchDbBoardRole(contentDatabaseKey).reader;
  return `function(newDoc, oldDoc, userCtx) {
  var userRoles = userCtx && userCtx.roles ? userCtx.roles : [];
  if (userRoles.indexOf("_admin") !== -1) return;
  if (userRoles.indexOf(${JSON.stringify(readerRole)}) === -1) {
    throw({unauthorized: "A tenant board reader role is required."});
  }
  if (newDoc._id && newDoc._id.indexOf("_local/") === 0) return;
  if (newDoc._id && newDoc._id.indexOf("_design/") === 0) {
    throw({forbidden: "Board design documents are server-owned."});
  }
  throw({forbidden: "Discussion boards are read-only to clients."});
}`;
};

export const createCouchBoardValidatorDesignDoc = (contentDatabaseKey, existing = {}) => ({
  ...existing,
  _id: COUCH_BOARD_VALIDATOR_ID,
  language: "javascript",
  validatorVersion: COUCH_BOARD_VALIDATOR_VERSION,
  validate_doc_update: createCouchBoardValidator(contentDatabaseKey),
});
