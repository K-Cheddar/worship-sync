# Discussion-board migration and cutover

This runbook moves documents from the shared `worship-sync-boards` database into per-church databases named `worship-sync-$boards-<canonical-key>`. It preserves document IDs, revision trees, attachments, tombstones, aliases, and public URLs. It never deletes or edits documents in the shared source.

The `$boards` prefix is a reserved CouchDB namespace: CouchDB permits `$` in database names, while tenant content keys reject it. A content key such as `boards-demo` continues to use the existing `worship-sync-boards-demo` database; it cannot collide with the tenant board database `worship-sync-$boards-boards-demo`. The exact content keys `boards` and `bibles` are rejected because they collide with the existing shared databases `worship-sync-boards` and `worship-sync-bibles`. This preserves existing content database names and changes only the not-yet-deployed Phase 4 tenant-board destination names.

The Phase 4 implementation is local to this branch. This runbook is for a separately approved staging or production change window. No production migration, Firestore write, or deployment has been performed as part of the implementation work.

## In-place alias aggregate schema v2

The board controller now stores its current session, historical sessions, and posts in one CouchDB `alias:<aliasId>` document. Every content mutation and deletion uses that document's `_rev` as its persistence boundary. Firestore remains the global alias reservation and scoped-routing index; its session pointer and old mutation-lease fields are not authoritative. Deletion intent is also saved in the alias before legacy child cleanup, so writes stop and the link stays reserved while cleanup is pending. When Firestore is unavailable in legacy mode, the CouchDB intent is enough to resume cleanup after a server restart. The stable public URL, existing API routes, and legacy/scoped authentication choices do not change. The privileged `/db` proxy remains disabled with HTTP 410 in every auth mode, independently of the board registry.

### Alias retirement and safe reuse

Completed deletion replaces the active alias aggregate with one live lifecycle marker at the same `alias:<aliasId>` document ID, using the aggregate's current `_rev`. The marker retains only CouchDB identity/revision metadata, `type`/`docType`, `lifecycleState: "retired"`, the tenant `database` needed by scoped replication, and the deletion `retirementId` needed to finish an interrupted Firestore release. It carries no prior title, session IDs or history, posts, participant data, board incarnation, presentation settings, or exclusive church claim. It is not expired, purged, or physically deleted. Reuse updates this same document and does not create a separate history record.

First-time creation and reuse use a two-step CouchDB write. A write without `_rev` may initialize only a hidden `creating` marker. Publishing the actual alias aggregate requires a revision-checked write against that marker revision. The Firestore pending reservation binds that lifecycle revision to the reserved board incarnation; recovery must match both before publication or activation. A delayed creator therefore conflicts with the newer retirement revision and cannot restore the deleted board, including when its initial alias read had no revision. Firestore ownership is released only after the retired marker is durable. A marker in an old scoped tenant database is not used for public routing or global ownership; Firestore selects the current owner database, so an authorized church may reuse the same public alias in its own database.

All server readers, alias lists, recovery, and migration inventory distinguish `alias-lifecycle` from active `board-alias` documents. Scoped PouchDB replication receives the marker through its tenant `database` selector; controller and live display listeners clear cached board content on the retirement update. Deletion removes current application-accessible aggregate and legacy child content. CouchDB's normal revision tree can retain earlier bodies until compaction; this workflow does not purge revision history, and public/server application reads never expose those old bodies after retirement.

The migration inventory reports lifecycle markers separately from active aliases and copies them only to the tenant selected by their stored `database`. Only active alias documents are reconciled into the global Firestore routing registry. Retired markers never establish public routing or previous-church ownership.

The first creation fixture incorrectly modeled a `PUT` carrying the current tombstone revision as a valid creation boundary. CouchDB's [3.3.3 recreation tests](https://raw.githubusercontent.com/apache/couchdb/3.3.3/test/elixir/test/recreate_doc_test.exs) allow revisionless creation and repeated revisionless recreation after deletion, while obsolete live and nonexistent revisions conflict. The real lifecycle regression verifies that a `PUT` carrying either the current or an obsolete tombstone revision also conflicts. This means a physical tombstone cannot serve as a safe creation boundary: the application rejects reuse from a physical tombstone and permits reuse through the live retirement marker written by this lifecycle. The API-level race pauses a first-time revisionless marker write, lets recovery publish and deletion retire the alias, then resumes the old request and verifies that the marker revision and Firestore release remain unchanged. A second race delays recovery's content publication across deletion; both races also check that another church can reuse the released public link.

Run the production-matched and compatibility suites on an isolated Docker engine with `npm run test:integration:couchdb`; GitHub Actions runs this command on disposable Ubuntu runners against CouchDB 3.3.3 and 3.5.3. The local Docker daemon was unavailable during this implementation, so real-database verification ran in GitHub Actions on isolated runners.

#### CR-032 verification (2026-12-17)

The [CouchDB board lifecycle workflow](https://github.com/K-Cheddar/worship-sync/actions/runs/50114242304) passed on commit `a3ce4104d4cf4914c1d6ad39da70febf4b3d3832` (run attempt 2). Both CouchDB images passed the full isolated tenant and lifecycle integration, including CouchDB revision semantics, first-time creation, delayed placeholder and recovery races, retirement, cache replication, and same-/cross-church reuse. The first 3.3.3 runner attempt exited with a transient `AbortError`; the retry passed. The 3.5.3 job passed, and the full [Checks workflow](https://github.com/K-Cheddar/worship-sync/actions/runs/50114242462) also passed on that commit.

| CouchDB image | Result |
| --- | --- |
| 3.3.3 (production-matched) | Passed on retry; isolated database, generated credentials, and container removed |
| 3.5.3 (compatibility) | Passed; isolated database, generated credentials, and container removed |

Existing v1 aliases are upgraded lazily on the first server mutation. The server copies session and post content into the alias document with a CouchDB revision check, then deletes the old standalone `board:` and `post:` documents. A pending cleanup marker makes that child-document cleanup resumable. Reads continue to support v1 until conversion. Back up the affected CouchDB database before allowing the first v2 mutation; do not roll back by switching only to an older server, because old server versions do not read posts embedded in v2 aliases.

The first production v2 mutation is gated on a separately approved client-update, downtime, and rollback policy. A deployment-only instruction to drain old workers is not sufficient: installed clients can remain open on old assets, and the current Heroku workflow has no board-write freeze or release/drain verification. See [aggregate compatibility, release, and rollback evidence](discussion-board-aggregate-capacity.md). No production migration, deploy, or database write has been performed by this branch work.

## Aggregate release gate (2026-12-17)

The release and rollback procedure, browser/PWA/Electron/Capacitor compatibility matrix, Heroku workflow/Preboot findings, and synthetic capacity results are recorded in [discussion-board-aggregate-capacity.md](discussion-board-aggregate-capacity.md). That report is part of this runbook. Do not enable the first production v2 mutation until the owner has approved the coordinated client update or an explicitly tested compatibility mechanism, the write-freeze/release procedure, and the post-conversion rollback policy. The existing release workflow does not enforce those gates.

The Phase 4 tenant migration copies a v2 alias as a complete CouchDB revision, so embedded content travels with it; its document inventory counts the alias as one document and does not count embedded sessions/posts as separate document rows. After a Phase 4 copy, verify public reads, historical sessions, post totals, moderation, and deletion through the application/API before reopening writes. This remains separate from the older shared-to-tenant copy and its security cutover.

## What the tool does

[`scripts/security/migrate-couchdb-boards.mjs`](../../scripts/security/migrate-couchdb-boards.mjs) is inspection-only unless `--apply` is supplied. It inventories aliases, their current and historical boards, posts, tombstones, conflicts, attachments, unknown records, and tenant ownership. It reads every conflict leaf and checks ownership on every live leaf. It validates alias, board, and post relationships after collecting the full inventory, so results do not depend on document iteration order. Apply mode blocks on ambiguous, malformed, unverifiable, orphaned, or unknown inventory. An explicit ownership map can resolve missing evidence only when it agrees with all readable revision and relationship evidence; it cannot override a cross-tenant branch or conflicting relationship.

Apply mode provisions missing tenant destinations with a restrictive security object and a server-owned read-only validator. It transfers bounded batches of authenticated revision leaves with `_bulk_docs` and `new_edits: false`, including attachment data. It checks per-row errors and reads every destination leaf back before considering a write reconciled. It verifies every revision tree, deletion state, and attachment digest, checks for unexpected destination documents and revisions, verifies alias ownership in the destination, then registers aliases in the server-only Firestore `boardAliasRegistry` collection. Firestore creates enforce global alias uniqueness; pending reservations can be recovered after an interrupted migration. The tool captures the source update sequence before inventory, after inventory, after each copy, and before alias registration. It stops if the sequence changes, so apply requires a stable, write-frozen source. A rerun is safe only after the source is stable and every destination is confirmed secured. If interrupted between database creation and validator/security setup, the tool fails closed on rerun; inspect and secure that empty destination before resuming. The tool does not freeze writes, perform automatic final-delta orchestration, switch the application, or delete the shared database.

## Prepare the inventory

1. Take a provider-native backup of `worship-sync-boards` and restore it into an isolated environment. Record the restore point and verify it before proceeding.
2. Set `COUCHDB_MIGRATION_URL` to the isolated CouchDB origin, or set `COUCHDB_HOST`. Set `COUCHDB_PROVISIONER_USER` and `COUCHDB_PROVISIONER_PASSWORD` through the approved secret mechanism. Apply mode also needs the normal server Firestore credentials.
3. Run a report-only inventory and save the report to a restricted review location:

   ```sh
   node scripts/security/migrate-couchdb-boards.mjs --report board-migration-inventory.json
   ```

   In PowerShell, pass the same arguments to `node`. The report contains alias identifiers and database keys but no board/post bodies or credential values; treat it as operationally sensitive.
4. Resolve all `ambiguousDocuments`, `malformedOwnership`, `unverifiableOwnership`, `duplicateAliases`, `orphanedDocuments`, and `unknownDocuments`. Do not infer ownership from a document ID alone. Create a reviewed JSON map from document ID to the canonical church database key only after checking its branches and relationships, for example:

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

Add `--ownership-map reviewed-board-ownership.json` when the inventory contains approved ownership resolutions. The batch size must be an integer from 1 to 500. Apply mode refuses to proceed if the source update sequence changes during inspection or copying, checks destinations contain only IDs assigned to that church, secures each destination, copies assigned revisions, verifies every document leaf and its ancestry/deletion/attachment metadata, and backfills the alias index only after destination ownership is verified. Rerun after an interruption once the source is stable; it reports existing aliases and recovers a pending registration only when the alias owner matches the verified destination. Investigate any reported alias ownership conflict before continuing.

### Phase 4B verification (2026-12-02)

Both requested real CouchDB/PouchDB integration runs passed using isolated Docker containers, generated credentials, synthetic tenant databases, and temporary PouchDB stores. Each run created and verified `_users`, `_replicator`, and `_global_changes` before restarting CouchDB. All containers, volumes, networks, generated credentials, and local stores were removed after success.

| CouchDB image | Result | Cleanup |
| --- | --- | --- |
| 3.3.3 (production-matched) | Full integration suite passed; authenticated readiness was HTTP 200 before and after system database initialization/restart | Container, volume, and network removed |
| 3.5.3 (compatibility run) | Full integration suite passed; authenticated readiness was HTTP 200 before and after system database initialization/restart | Container, volume, and network removed |

The real conflict fixture uses two generation-2 live leaves descended from one generation-1 ancestor. The harness verifies both leaves by reading them back after CouchDB's HTTP 201 response, confirms CouchDB reports a conflict, and checks that migration preserves both branches, ancestry, tombstone state, and attachment digests. Scoped board API checks also passed for creation, alias uniqueness and resolution, public reads and submission, moderation, tenant isolation, deletion counts, tombstone reuse, and provisioner-only CouchDB authorization while the legacy identity was unavailable.

The 36 focused server regression tests passed. The three focused client suites passed 57 tests; client type-check and lint passed, as did syntax checks for the modified server and integration modules. The full client and server suites were not rerun, per the Phase 4B request to avoid the previously stalled broad runs. No production data, credentials, configuration, Firestore registry, or deployment was changed. Actual Capacitor application testing and the separately approved staging/production migration and cutover remain future work.

Run the isolated integration suite with the default production-matched image and set `COUCHDB_TEST_VERSION` for compatibility checks:

```sh
node scripts/security/run-couchdb-tenant-integration.mjs
```

In PowerShell, run the compatibility pass in the same terminal:

```powershell
$env:COUCHDB_TEST_VERSION = "3.5.3"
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
5. Complete the aggregate release gate above before allowing any v2 mutation. The current workflow does not itself prove old server requests are drained or installed controller clients are current. After the approved gate is satisfied, confirm the server derives DB names from validated session or alias ownership and the client receives only its current tenant board path. The API and public URL shape must remain unchanged.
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
