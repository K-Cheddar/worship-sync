---
name: pouchdb-migrations
description: Plan, implement, or run safe PouchDB data migrations and backfills in WorshipSync. Use when a change reads or writes multiple PouchDB documents, reformats persisted items, bulk-corrects legacy data, or needs coordination with CouchDB replication and payload limits.
---

# PouchDB Migrations

Use the app's authenticated local PouchDB database and its normal replication path unless the user explicitly authorizes a direct CouchDB migration.

## Workflow

1. Inspect the document shape, the existing app behavior being mirrored, and the PouchDB replication setup in `client/src/context/controllerInfo.tsx` before writing.
2. Limit the migration to the requested document types and fields. Preserve `_id`, `_rev`, unknown fields, and audit behavior.
3. Prefer one `db.put` per changed document. Do not issue an unbounded `bulkDocs` write.
4. Include observable progress: log the total documents before starting; report progress for every document or bounded batch; log each failure with document ID; return and log final counts for inspected, updated, skipped, and failed documents.
5. Write only changed documents. Use `try`/`catch` per document so one malformed document does not abandon the run.
6. Verify `errorCount` is zero, allow replication to finish, and spot-check updated records before removing one-off code.

## Replication Payload Safety

PouchDB replication groups local changes into CouchDB `_bulk_docs` requests. Large song documents can exceed the server payload limit even when the migration uses individual `db.put` calls.

- Inspect `syncBatchSizeRef` before running a write-heavy migration.
- The usual replication batch size is about 40 documents. Start migrations around 10 when documents may be large.
- Lower it to 5 for particularly large song documents or after a payload-limit failure.
- Change the replication batch size only for the local migration run and restore the normal value afterward. Do not change it silently in production code.

## One-off Tooling

For a one-off in-app migration, expose the runner only in development, wait for local replication to complete before running, and remove the runner, migration, and its focused tests after the user confirms success. Preserve unrelated worktree changes when removing it.
