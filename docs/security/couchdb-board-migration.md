# Discussion-board migration and cutover

This runbook moves documents from the shared `worship-sync-boards` database into per-church databases named `worship-sync-boards-<canonical-key>`. It preserves document IDs, revision trees, attachments, tombstones, aliases, and public URLs. It never deletes or edits documents in the shared source.

The Phase 4 implementation is local to this branch. This runbook is for a separately approved staging or production change window. No production migration, Firestore write, or deployment has been performed as part of the implementation work.

## What the tool does

[`scripts/security/migrate-couchdb-boards.mjs`](../../scripts/security/migrate-couchdb-boards.mjs) is inspection-only unless `--apply` is supplied. It inventories aliases, their current and historical boards, posts, tombstones, conflicts, attachments, unknown records, and tenant ownership. Apply mode blocks on ambiguous or malformed inventory. An explicit ownership map can resolve a document only after a human has verified its owner.

Apply mode provisions missing tenant destinations with a restrictive security object and a server-owned read-only validator. It replicates bounded batches with CouchDB `doc_ids` replication, verifies leaf revisions, deletion state, and attachment digests, then registers aliases in the server-only Firestore `boardAliasRegistry` collection. Firestore creates enforce global alias uniqueness; pending reservations can be recovered after an interrupted migration. It is safe to rerun a partially completed copy after each destination is confirmed secured, provided the source has not changed. If interrupted between database creation and validator/security setup, the tool fails closed on rerun; inspect and secure that empty destination before resuming. The tool does not freeze application writes, perform the final delta, switch the application, or delete the shared database.

## Prepare the inventory

1. Take a provider-native backup of `worship-sync-boards` and restore it into an isolated environment. Record the restore point and verify it before proceeding.
2. Set `COUCHDB_MIGRATION_URL` to the isolated CouchDB origin, or set `COUCHDB_HOST`. Set `COUCHDB_PROVISIONER_USER` and `COUCHDB_PROVISIONER_PASSWORD` through the approved secret mechanism. Apply mode also needs the normal server Firestore credentials.
3. Run a report-only inventory and save the report to a restricted review location:

   ```sh
   node scripts/security/migrate-couchdb-boards.mjs --report board-migration-inventory.json
   ```

   In PowerShell, pass the same arguments to `node`. The report contains alias identifiers and database keys but no board/post bodies or credential values; treat it as operationally sensitive.
4. Resolve all `ambiguousDocuments`, `malformedOwnership`, `duplicateAliases`, `orphanedDocuments`, and `unknownDocuments`. Do not infer ownership from a document ID. Create a reviewed JSON map from document ID to the canonical church database key, for example:

   ```json
   {
     "post:board-123:post-456": "church-a"
   }
   ```

   Rerun inspection with `--ownership-map reviewed-board-ownership.json`. The apply guard still blocks unresolved ambiguous, malformed, duplicate, and unknown records. Orphans require a deliberate ownership resolution; the tool does not silently discard them.

## Test the copy in isolation

On the restored test environment, first run the report-only mode and inspect the full report. Then apply only after review:

```sh
node scripts/security/migrate-couchdb-boards.mjs --batch-size 100 --report board-migration-test.json --apply
```

Add `--ownership-map reviewed-board-ownership.json` when the inventory contains approved ownership resolutions. The batch size must be an integer from 1 to 500. Apply mode checks destinations are empty or contain only IDs assigned to that church, secures each destination, copies assigned revisions, verifies all document leaves and attachments, and backfills the alias index. Rerun after an interruption; it reports existing aliases and recovers a pending registration only when the alias owner matches the verified destination. Investigate any reported alias ownership conflict before continuing.

Run the real CouchDB/PouchDB integration harness against CouchDB 3.3.3 and 3.5.3 after Docker is available:

```sh
node scripts/security/run-couchdb-tenant-integration.mjs
$env:COUCHDB_TEST_VERSION = "3.5.3"  # PowerShell compatibility pass
node scripts/security/run-couchdb-tenant-integration.mjs
Remove-Item Env:COUCHDB_TEST_VERSION
```

Verify client A can read only board DB A, client B can read only board DB B, both are denied access to the shared source and the other tenant, writes/admin operations are denied, checkpoints work, and concurrent content/Bible/board pulls plus renewal and session switching retain local data. Verify the server API scenarios listed in the cutover checklist below.

## Approved cutover sequence

Do not run this sequence until the backup restore, inventory review, staging integration, app/API compatibility review, and change approval are complete.

1. Freeze board mutations and alias changes briefly, while leaving read-only public access available if the service owner has approved it.
2. Take and record the final source update sequence. Run the reviewed migration against the production target using a server-only provisioner and Firestore service account. Set `COUCHDB_PRODUCTION_HOST` in the protected environment. The tool recognizes production when `NODE_ENV=production`, `COUCHDB_MIGRATION_TARGET=production`, or the selected `COUCHDB_MIGRATION_URL`/`COUCHDB_HOST` matches `COUCHDB_PRODUCTION_HOST`; apply mode then requires the additional `--confirm-production-change` flag.
3. Review the apply report. Confirm every destination is secured and every expected document passed leaf/deletion/attachment verification. Confirm every alias is active in Firestore and points to its verified church DB.
4. Copy and verify the final delta while writes remain frozen. Repeat inventory and verification until source and targets agree for all affected documents. Do not resolve a source change by overwriting a tenant branch without reviewing its ownership and revision history.
5. Deploy the compatible server and web/Electron/Capacitor client configuration together. Confirm the server derives DB names from validated session or alias ownership and the client receives only its current tenant board path. The API and public URL shape must remain unchanged.
6. Exercise alias lookup and QR links, anonymous/attendee submission, own-post editing/deletion, moderation, board creation/selection/reset, historical board reads, attachments, event streams, and controller/display integration. Confirm a tenant switch cancels the previous remote and retains local cache safely.
7. Re-enable writes after the read and write path checks pass. Keep the shared source intact and inaccessible to scoped clients for the agreed recovery period. Archive or delete it only after a separate retention decision and verified backup.

If cutover checks fail, stop writes, route server/client traffic back to the source in legacy mode only if the broader CouchDB security cutover still permits it, and preserve all source and tenant copies for reconciliation. Never restore the old broad client credential as a rollback measure. If the broader scoped-auth rollout has already revoked the legacy identity, keep it revoked and roll back only application routing while server APIs continue to use a server-only identity.

## CLI safeguards and limits

- Dry-run is the default; `--apply` is required for CouchDB or Firestore writes.
- Production apply additionally requires `--confirm-production-change`.
- The source database name is fixed to `worship-sync-boards`; arbitrary sources are rejected.
- Destinations are fixed by the canonical tenant key; arbitrary database names are rejected.
- The source is never deleted, and source documents are never modified.
- The migration tool does not freeze writes, perform automatic final-delta orchestration, or change application routing.
- The harness must run against disposable local Docker containers. It does not use production credentials or production databases.
