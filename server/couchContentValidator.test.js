import assert from "node:assert/strict";
import test from "node:test";
import { createCouchContentValidator } from "./couchContentValidator.js";
import { getCouchDbTenantRoles } from "./couchDbJwt.js";

const databaseName = "worship-sync-validator-test";
const roles = getCouchDbTenantRoles(databaseName);
const validate = new Function(`return (${createCouchContentValidator(databaseName)})`)();
const context = (...capabilities) => ({ roles: [roles.member, ...capabilities] });
const isDenied = (expected = "forbidden") => (error) => Boolean(error?.[expected]);
const full = context(roles.full);
const music = context(roles.music);
const songId = "song:one";
const encodedSongId = encodeURIComponent(songId);
const arrangementId = "verse:one";
const encodedArrangementId = encodeURIComponent(arrangementId);
const rootId = `song-v2:root:${encodedSongId}`;
const arrangementDocId = `song-v2:arrangement:${encodedSongId}:${encodedArrangementId}`;
const slideDocId = `song-v2:slide:${encodedSongId}:${encodedArrangementId}:slide-1`;

const v2Root = (overrides = {}) => ({
  _id: rootId,
  docType: "song-v2-root",
  songId,
  songSchemaVersion: 2,
  name: "Synthetic hymn",
  selectedArrangement: 0,
  arrangementIds: [arrangementId],
  ...overrides,
});
const v2Arrangement = (overrides = {}) => ({
  _id: arrangementDocId,
  docType: "song-v2-arrangement",
  songId,
  arrangementId,
  name: "Verse",
  formattedLyrics: [],
  songOrder: [],
  slideIds: ["slide-1"],
  ...overrides,
});
const v2Slide = (overrides = {}) => ({
  _id: slideDocId,
  docType: "song-v2-slide",
  songId,
  arrangementId,
  id: "slide-1",
  text: "Synthetic lyric",
  ...overrides,
});

test("view role can read but cannot create, update, or delete documents", () => {
  assert.throws(
    () => validate({ _id: "item", type: "free", docType: "item" }, null, context()),
    isDenied(),
  );
  assert.throws(
    () => validate({ _id: "song", type: "song", docType: "item" }, null, context()),
    isDenied(),
  );
});

test("full role accepts existing content families, legacy songs, attachments, and tombstones", () => {
  assert.doesNotThrow(() => validate({
    _id: "legacy-song",
    docType: "item",
    type: "song",
    name: "Synthetic hymn",
    _attachments: { score: { content_type: "text/plain", data: "synthetic" } },
  }, null, full));
  assert.doesNotThrow(() => validate({
    _id: "legacy-untyped-song", type: "song", name: "Legacy format without docType",
  }, null, music));
  assert.doesNotThrow(() => validate({ _id: "outline", docType: "itemListDetails", items: [], overlays: [] }, null, full));
  assert.doesNotThrow(() => validate({ _id: "services", docType: "services", services: [] }, null, full));
  assert.doesNotThrow(() => validate({
    _id: "preferences", docType: "preferences", controller: {},
  }, null, full));
  assert.doesNotThrow(() => validate(
    { _id: "legacy-song", _rev: "1-a", _deleted: true },
    { _id: "legacy-song", docType: "item", type: "song" },
    full,
  ));
});

test("Music can create, edit, attach, format, and delete valid legacy and song-v2 documents", () => {
  assert.doesNotThrow(() => validate({ _id: "music-song", docType: "item", type: "song" }, null, music));
  assert.doesNotThrow(() => validate(
    { _id: "music-song", _rev: "1-a", docType: "item", type: "song", lyrics: "updated" },
    { _id: "music-song", _rev: "1-a", docType: "item", type: "song", lyrics: "old" },
    music,
  ));
  assert.doesNotThrow(() => validate({
    _id: "music-song", _rev: "2-b", docType: "item", type: "song",
    _attachments: { score: { content_type: "text/plain", data: "synthetic" } },
  }, { _id: "music-song", _rev: "1-a", docType: "item", type: "song" }, music));
  assert.doesNotThrow(() => validate(v2Root(), null, music));
  assert.doesNotThrow(() => validate(v2Arrangement(), null, music));
  assert.doesNotThrow(() => validate(v2Slide(), null, music));

  const childId = `song-v2:arrangement:${encodedSongId}:unused`;
  const cleanupId = `song-v2:cleanup:${encodedSongId}:${encodeURIComponent(childId)}`;
  assert.doesNotThrow(() => validate({
    _id: cleanupId, docType: "song-v2-cleanup", songId,
    documentId: childId, revision: "4-abcd",
  }, null, music));
  assert.doesNotThrow(() => validate({
    _id: `song-v2:cleanup-discovery:${encodedSongId}`,
    docType: "song-v2-cleanup-discovery", songId,
    pendingPrefixes: [`song-v2:arrangement:${encodedSongId}:`],
    cursors: { [`song-v2:arrangement:${encodedSongId}:`]: childId },
  }, null, music));
  assert.doesNotThrow(() => validate({
    _id: `song-v2:cleanup-quarantine:${encodedSongId}:${encodeURIComponent(childId)}:4-abcd`,
    docType: "song-v2-cleanup-quarantine", songId, documentId: childId,
    failedRevision: "4-abcd", currentRevision: "5-ef01", reason: "stale revision",
    quarantinedAt: "2026-12-01T00:00:00.000Z",
  }, null, music));
  assert.doesNotThrow(() => validate(
    { _id: rootId, _rev: "1-a", _deleted: true }, v2Root({ _rev: "1-a" }), music,
  ));
});

test("Music cannot change an unrelated document into a song or use a reserved song ID", () => {
  assert.throws(() => validate({ _id: "custom", docType: "item", type: "song" }, {
    _id: "custom", docType: "item", type: "free",
  }, music), isDenied());
  for (const _id of ["preferences", "ItemLists", "services", "allItems", "media-library-meta", "overlay-history-1", "song-v2:root:preferences"]) {
    assert.throws(() => validate({ _id, docType: "item", type: "song" }, null, music), isDenied(), _id);
  }
});

test("song-v2 IDs, document types, and owner relationships must agree with the schema", () => {
  const invalidDocuments = [
    v2Root({ _id: "song-v2:root:someone-else" }),
    v2Root({ type: "song" }),
    v2Root({ songSchemaVersion: 1 }),
    v2Root({ arrangementIds: ["same", "same"] }),
    v2Arrangement({ _id: "song-v2:arrangement:other:verse" }),
    v2Arrangement({ songId: "other" }),
    v2Arrangement({ slideIds: "not-an-array" }),
    v2Slide({ _id: "song-v2:slide:other:verse:slide-1" }),
    v2Slide({ arrangementId: "other" }),
    { _id: "song-v2:root:missing-type", docType: "song-v2-root", songId: "missing-type" },
  ];
  for (const doc of invalidDocuments) {
    assert.throws(() => validate(doc, null, music), isDenied(), JSON.stringify(doc));
  }
});

test("malformed maintenance docs, category changes, unrelated deletes, and unknown types fail closed", () => {
  assert.throws(() => validate({
    _id: "song-v2:cleanup:one:preferences", docType: "song-v2-cleanup",
    songId: "one", documentId: "preferences", revision: "1-a",
  }, null, music), isDenied());
  assert.throws(() => validate({
    _id: "song-v2:cleanup-discovery:one", docType: "song-v2-cleanup-discovery",
    songId: "one", pendingPrefixes: ["preferences"], cursors: {},
  }, null, music), isDenied());
  assert.throws(() => validate({
    _id: "song-v2:cleanup-quarantine:one:bad", docType: "song-v2-cleanup-quarantine",
    songId: "one", documentId: "preferences", failedRevision: "1-a",
    currentRevision: "2-b", reason: "bad", quarantinedAt: "now",
  }, null, music), isDenied());

  assert.throws(() => validate({ _id: "custom", _rev: "1-a", docType: "item", type: "song" }, {
    _id: "custom", _rev: "1-a", docType: "item", type: "free",
  }, full), isDenied());
  assert.throws(() => validate({ _id: "preferences", _rev: "1-a", _deleted: true }, {
    _id: "preferences", docType: "preferences",
  }, music), isDenied());
  assert.throws(() => validate({ _id: "future", docType: "future-document" }, null, full), isDenied());
  assert.throws(() => validate({ _id: "_design/tenant", language: "javascript" }, null, full), isDenied());
  assert.throws(() => validate({ _id: "song-v2:root:one", docType: "item", type: "song" }, null, full), isDenied());
});
