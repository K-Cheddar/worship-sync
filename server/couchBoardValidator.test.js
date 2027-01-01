import assert from "node:assert/strict";
import test from "node:test";
import { getCouchDbBoardRole } from "./couchDbJwt.js";
import {
  COUCH_BOARD_VALIDATOR_ID,
  createCouchBoardValidator,
  createCouchBoardValidatorDesignDoc,
} from "./couchBoardValidator.js";

const validate = (database) => new Function(`return (${createCouchBoardValidator(database)})`)();

test("board validator grants reads only and permits replication checkpoints", () => {
  const role = getCouchDbBoardRole("church-a").reader;
  const check = validate("church-a");
  assert.throws(() => check({ _id: "post:board:1" }, null, { roles: [] }), (error) => Boolean(error.unauthorized));
  assert.throws(() => check({ _id: "post:board:1" }, null, { roles: [role] }), (error) => Boolean(error.forbidden));
  assert.throws(() => check({ _id: "_design/attack" }, null, { roles: [role] }), (error) => Boolean(error.forbidden));
  assert.doesNotThrow(() => check({ _id: "_local/replication-checkpoint" }, null, { roles: [role] }));
  assert.doesNotThrow(() => check({ _id: "post:board:1" }, null, { roles: ["_admin"] }));
});

test("board validator design doc is stable and versioned", () => {
  const doc = createCouchBoardValidatorDesignDoc("church-a");
  assert.equal(doc._id, COUCH_BOARD_VALIDATOR_ID);
  assert.equal(doc.validatorVersion, 1);
  assert.match(doc.validate_doc_update, /read-only to clients/);
});
