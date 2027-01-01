import assert from "node:assert/strict";
import test from "node:test";
import { BIBLE_READER_ROLE } from "./couchDbConstants.js";
import {
  createCouchBibleValidator,
  createCouchBibleValidatorDesignDoc,
} from "./couchBibleValidator.js";

const validate = new Function(`return (${createCouchBibleValidator()})`)();

test("Bible reader validator rejects ordinary creates, updates, tombstones, and design document changes", () => {
  const reader = { roles: [BIBLE_READER_ROLE] };
  for (const [newDoc, oldDoc] of [
    [{ _id: "Genesis" }, null],
    [{ _id: "Genesis", _rev: "2-next" }, { _id: "Genesis", _rev: "1-old" }],
    [{ _id: "Genesis", _rev: "2-old", _deleted: true }, { _id: "Genesis", _rev: "1-old" }],
    [{ _id: "_design/custom", language: "javascript" }, null],
  ]) {
    assert.throws(
      () => validate(newDoc, oldDoc, reader),
      (error) => error?.forbidden === "Bible content is read-only.",
      JSON.stringify(newDoc),
    );
  }
});

test("Bible validator distinguishes missing authorization and preserves server maintenance", () => {
  assert.throws(
    () => validate({ _id: "Genesis" }, null, { roles: [] }),
    (error) => error?.unauthorized === "A Bible reader role is required.",
  );
  assert.doesNotThrow(() => validate({ _id: "Genesis" }, null, { roles: ["_admin"] }));
});

test("Bible validator design document has a versioned fixed ID", () => {
  const designDoc = createCouchBibleValidatorDesignDoc();
  assert.equal(designDoc._id, "_design/worshipsync_bible_security");
  assert.equal(designDoc.language, "javascript");
  assert.equal(designDoc.validatorVersion, 1);
  assert.match(designDoc.validate_doc_update, /Bible content is read-only/);
});
