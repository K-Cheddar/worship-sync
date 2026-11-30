import assert from "node:assert/strict";
import test from "node:test";
import { createCouchContentValidator } from "./couchContentValidator.js";
import { getCouchDbTenantRoles } from "./couchDbJwt.js";

const databaseName = "worship-sync-validator-test";
const roles = getCouchDbTenantRoles(databaseName);
const validate = new Function(`return (${createCouchContentValidator(databaseName)})`)();
const context = (...capabilities) => ({ roles: [roles.member, ...capabilities] });
const isDenied = (expected) => (error) => Boolean(error?.[expected]);

test("view role can read but cannot create, update, or delete ordinary documents", () => {
  assert.throws(
    () => validate({ _id: "item", type: "free", docType: "item" }, null, context()),
    isDenied("forbidden"),
  );
  assert.throws(
    () => validate({ _id: "item", _rev: "1-a", _deleted: true }, { _id: "item", type: "free", docType: "item" }, context()),
    isDenied("forbidden"),
  );
});

test("full role accepts known WorshipSync content, attachments, services and tombstones", () => {
  const full = context(roles.full);
  assert.doesNotThrow(() => validate({
    _id: "legacy-song",
    docType: "item",
    type: "song",
    _attachments: { score: { content_type: "text/plain", data: "synthetic" } },
  }, null, full));
  assert.doesNotThrow(() => validate({ _id: "outline", docType: "itemListDetails", items: [], overlays: [] }, null, full));
  assert.doesNotThrow(() => validate({ _id: "services", docType: "services", services: [] }, null, full));
  assert.doesNotThrow(() => validate(
    { _id: "legacy-song", _rev: "1-a", _deleted: true },
    { _id: "legacy-song", docType: "item", type: "song" },
    full,
  ));
});

test("music role is limited to legacy songs and song-v2 records", () => {
  const music = context(roles.music);
  assert.doesNotThrow(() => validate({ _id: "song", docType: "item", type: "song" }, null, music));
  assert.doesNotThrow(() => validate({ _id: "song-v2:root:1", docType: "song-v2-root", type: "song" }, null, music));
  assert.throws(() => validate({ _id: "custom", docType: "item", type: "free" }, null, music), isDenied("forbidden"));
  assert.throws(() => validate({ _id: "future", docType: "future-document" }, null, context(roles.full)), isDenied("forbidden"));
  assert.throws(() => validate({ _id: "_design/tenant", language: "javascript" }, null, context(roles.full)), isDenied("forbidden"));
  assert.throws(() => validate(
    { _id: "was-custom", docType: "item", type: "song" },
    { _id: "was-custom", docType: "item", type: "free" },
    music,
  ), isDenied("forbidden"));
});
