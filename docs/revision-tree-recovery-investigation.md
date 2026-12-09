# Duplicated PouchDB revision tree investigation

**Status: investigation complete for the supplied metadata; production recovery remains unproven.** Work is on `hotfix/local-revision-tree-recovery`, based on `origin/master` at `cf4b8014a121e6ff4410f6081dd6962b00a11ecd`. The supplied JSON was read from Downloads and was not added to Git. All database operations below used disposable `fake-indexeddb` PouchDB instances with random names. No production database was accessed or changed.

## PouchDB version and relevant behavior

The client lockfile contains `pouchdb-browser@9.0.0`; a runtime probe selected the `idb` adapter. The application creates local databases without a custom `revs_limit`, so the installed IndexedDB adapter uses PouchDB's default local limit of 1,000 revisions.

In PouchDB 9.0.0, a document write merges incoming history and calls `stem()`. Stemming expands the tree into root-to-leaf paths, clips each path to the limit, then rebuilds the paths using `doMerge(..., true)`. The `dontExpand` path does not merge across roots that start at different generations. PouchDB merges `available` over `missing` only when matching nodes are actually combined. These are the key mechanics in the [PouchDB merge implementation](https://github.com/apache/pouchdb/blob/master/packages/node_modules/pouchdb-merge/src/merge.js).

With `style: "all_docs"`, PouchDB's changes processing traverses the tree and emits every leaf entry, including repeated instances of the same revision. Replication uses this style. When replication needs a revision body, it calls local `bulkGet` with `revs: true`; the local get path builds root-to-leaf paths to return `_revisions`. The IndexedDB adapter keeps document metadata in `document-store` and bodies in `by-sequence`; these paths are in the [IDB adapter source](https://github.com/apache/pouchdb/blob/master/packages/node_modules/pouchdb-adapter-idb/src/index.js).

The first content-cache hydration in [`itemCacheSync.ts`](../client/src/store/itemCacheSync.ts) calls `db.allDocs({ include_docs: true, update_seq: true })` over the whole local database. That read decodes each returned document's metadata, including its entire `rev_tree`, even when the current document body is small. This is a confirmed application path; the browser profile still needs to establish whether it is the specific production OOM trigger.

The official release page currently lists 9.0.0 as Latest; no newer published release was available to assume this behavior is fixed ([PouchDB releases](https://github.com/apache/pouchdb/releases)).

## Findings from the actual metadata export

The export wrapper is 9,157,955 bytes. Its serialized `metadataRecord.data` is 8,326,466 bytes; the `rev_tree` JSON alone is 8,322,754 bytes.

| Measurement | Verified value |
| --- | ---: |
| Root branches | 161 |
| Stored node entries | 136,916 |
| Unique revision IDs | 2,418 |
| Repeated node entries | 134,498 |
| Stored leaf entries | 4,412 |
| Unique leaf revisions | 180 |
| Unique deleted leaves / live leaves | 177 / 3 |
| Maximum stored path depth | 1,000 |
| Maximum repeated leaf multiplicity | 128 |
| Revisions with availability disagreement | 57 |

The repeated paths are structurally consistent in the metadata:

- All 63 leaf revision IDs that occur more than once have identical ancestry from the leaf backward through the shortest stored path. No repeated leaf has a parent-identity disagreement.
- No revision ID has competing known non-root parents, and there are no generation-identity disagreements or non-availability option disagreements.
- 155 revision IDs occur both as a root of a truncated path and as a child in another path. The root occurrence has no parent recorded; elsewhere that revision identity has a consistent known parent.
- All 57 flag disagreements are exactly `available` versus `missing`. Leaf deletion flags are consistent. All 180 unique leaf IDs are marked available in this metadata record.
- The stored winner is a live leaf and the record is not marked deleted.

These measurements verify the supplied tree statistics. The remote tree and remote revision limit were not included, so the claim that all remote leaves match is still user-reported, not independently verified. Metadata alone cannot establish that any corresponding body or attachment bytes exist.

## Root cause assessment

**Confirmed mechanism:** overlapping revision histories have been clipped at different points and retained under different root generations. PouchDB's `stem()` rebuilds clipped paths without cross-root expansion, leaving repeated copies of revisions that share the same identity and parent. The 155 root-plus-known-parent cases and the repeated-leaf suffix matches in this record fit that mechanism.

A targeted import reproduction using the same `revs_limit: 1000` produced 1,500 stored entries for 1,002 unique revisions after importing overlapping histories of 1,001 and 500 generations. Adding a shortened deleted history produced a repeated tombstone leaf. Therefore, different local/remote revision limits are **not required** to create this shape. Different limits or shortened histories may have contributed in production, but the export cannot establish the write chronology.

Conflict deletion is **not a sufficient root cause**. Deletions are leaves in this tree, and importing a shortened tombstone can expose the duplicate-path behavior, but the duplication comes from overlapping clipped ancestry and how stemming rebuilds it. No evidence identifies conflict resolution as the original trigger.

The 57 inconsistent availability flags follow from the same nodes remaining in separate roots: the merge code's availability precedence cannot reconcile nodes that it never merges. The flags are a real integrity check for any repair; a metadata-only record cannot verify the body-store rows that should support `available`.

## Exact-tree processing experiments

The following experiments loaded the exact `rev_tree` into disposable PouchDB 9.0.0 IndexedDB databases. Body rows were synthetic placeholders; no attachment data or real local document bodies were present.

### `allDocs` content read

Each run queried one metadata row with `include_docs: true`, matching the shape of a content-cache hydration read. Each mode ran in its own Node process. These measurements are Node plus `fake-indexeddb`, not Chrome.

| Tree state | Metadata bytes | Nodes / leaf entries | `allDocs` time | Node heap delta |
| --- | ---: | ---: | ---: | ---: |
| Exact export | 8,326,466 | 136,916 / 4,412 | 67.1 ms | +27.3 MB |
| Bounded leaf dedupe, depth 1,000 | 7,119,160 | 118,122 / 180 | 37.4 ms | +30.3 MB |
| Full parent unification, depth 2,051 | 152,732 | 2,418 / 180 | 2.5 ms | +0.7 MB |

The bounded rewrite reduces metadata by only 14.5% and leaves 115,704 repeated node entries. Full unification reduces serialized metadata by 98.2%, but creates paths up to 2,051 revisions.

### Local changes feed

A PouchDB `changes()` call against the exact tree returned one document row but 4,412 leaf entries. It took 11.35 seconds in one Node/fake-IDB run and sampled heap grew by 163 MB. After bounded leaf dedupe, the feed returned 180 leaf entries in 10.21 seconds; after full parent unification, it returned 180 in 202 ms. Heap deltas across these runs were noisy and non-monotonic (163 MB, 506 MB, and 99 MB); they are not a reliable comparative measure. The cleanest evidence is the exact leaf fanout and the much smaller `allDocs` result above. Chrome heap/task measurements remain outstanding.

### Outgoing replication

An unmodified PouchDB replication from the exact-tree disposable database to a fresh local target exhausted Node's heap at about 4.1 GB. Instrumentation showed the source `bulkGet` was requested for 4,412 leaf entries representing 180 distinct revision IDs. A diagnostic retry that deduplicated those requests to the same 180 unique leaves still exhausted the heap while `bulkGet` was resolving them. This isolates the expensive path beyond duplicate request multiplicity: PouchDB's `revs: true` body reads expand revision paths against the large local tree. The installed source confirms that path expansion is done for each such read. This is a local-to-local cold-target reproduction, not a measurement of the affected user's remote replication; a remote that already has the leaves may request no bodies.

After a disposable full parent unification and using a target opened with `revs_limit: 2100`, replication completed in 6.73 seconds: 180 docs read/written, zero write failures, and no errors. The target retained all 180 leaf IDs and their live/deleted flags, the same winner, and two live conflicts. It stored 2,418 nodes with no duplicate node IDs and maximum path depth 2,051. This is a topology/replication proof only: all bodies were placeholders, with no attachments or local-only documents.

## Supported recovery operations

- `db.compact()` changes eligible internal revision bodies/statuses; it does not coalesce tree branches. In the synthetic full fake-IDB test it left node count, leaf entries, and serialized tree size unchanged. The actual export has no bodies, so an exact-tree compaction cannot verify body effects.
- Lowering `revs_limit` is applied during a later write; there is no supported setter that rewrites an existing tree. The synthetic test needed a real new revision to apply the lower limit, and that changed the document revision and pruned ancestry. It is not a safe no-edit repair.
- Replaying an existing revision is skipped by the write path and does not force normalization.
- A full graph merge of the export's consistent parent edges yields 2,418 nodes, but exposes a 2,051-deep history. Running PouchDB's own 1,000-depth stemming over that graph recreates a 118,122-entry tree with 115,704 duplicates. A bounded rewrite therefore does not remove the underlying size problem.

No supported PouchDB 9.0.0 API was found that repairs the existing tree while preserving its current revision limit and all represented ancestry.

## Initial full-data recovery candidate (superseded for the next experiment)

This section records the more elaborate candidate considered before the Chromium shadow-replica follow-up below. The supported shadow-replica approach is now the preferred next experiment; it still requires full-data validation before use on an affected installation.

At the time of the initial report, before testing the supported shadow-replica approach, the only candidate taken forward was a staged shadow-database rebuild based on a custom reconstruction, while retaining the original as rollback. The Chromium follow-up below supersedes that reconstruction approach. The safety requirements that still apply to a full-data proof are:

1. Stop all writers for the database and create a complete, consistent offline backup of every IndexedDB store. Include bodies, attachment blobs and mappings, local documents, and replication checkpoint records.
2. In a new database, reconstruct a document's tree only if a guard confirms the same ancestry, one known parent per revision identity, consistent non-availability flags, consistent deleted state, and no missing/cyclic generations. Reconcile `available` only when its revision body is verified in the backup. Refuse ambiguous documents and leave the original untouched.
3. For this record, use a revision limit above the reconstructed 2,051 path (2,100 was sufficient in the disposable test). This is fixture-specific, raises history retention and storage, and needs product-level review; it is not a general safe default.
4. Transfer every unique live and deleted leaf body plus every required available internal revision body, preserving attachment digests and bytes and all offline-only documents. Recalculate and compare winners, conflicts, deletion state, and complete ancestry.
5. Do not copy old checkpoints into a replacement with a different sequence map. Let real replication from sequence zero establish new checkpoints; do not advance them artificially. Verify replication both ways against disposable peers.
6. Keep the old database until the replacement reopens, passes integrity comparisons, completes replication, and survives a subsequent offline edit and sync. Then switch the database name/config atomically and retain rollback for a defined period.

The exact metadata experiment supports the tree-topology portion of this plan. It does **not** prove body/attachment integrity, preservation of internal available revisions, offline changes elsewhere in the database, checkpoint correctness, or safe browser/PWA/Electron cutover. Because stock outgoing replication from the unnormalized exact tree OOMed in the cold-target test, a migration may need a read-only full-database export path instead of PouchDB replication as its source. That export path must itself be proven against a full clone.

## Prevention recommendation and minimal implementation plan

1. Prepare an upstream PouchDB regression report/patch for overlapping clipped ancestry. The fix must account for a globally connected ancestry longer than `revs_limit`; simply merging roots can violate the configured depth, while restemming recreates the duplicates. Do not bump the dependency without this regression coverage.
2. In the app, instrument per-document revision-tree node count, unique revision count, leaf-entry count, maximum depth, and metadata bytes at safe maintenance/export boundaries. The current incoming-write guard estimates incoming revisions; it does not bound an already-large local tree.
3. Add a guarded shadow migration only after full-database proof. It must include a persistent resumable phase marker, single-writer ownership across tabs and Electron, complete backup/rollback, and no checkpoint copying into a different sequence map.
4. Keep revision transfer semantically complete: deduplicate repeated occurrences by revision identity for body fetches without dropping unique live or deleted leaves. Any upstream or app change must preserve all legitimate leaves and unsynchronized writes.

Focused tests to add before shipping a repair:

- Same-limit overlapping-history reproduction that creates a repeated deleted leaf and `available`/`missing` variants; assert bounded node growth and stable maximum depth.
- Exact-tree topology fixture generated from synthetic IDs (do not commit the exported production fixture); assert roots, unique revision identities, repeated-leaf suffix compatibility, and parent consistency.
- `allDocs`, `changes(style: "all_docs")`, and cold-target replication assertions: exactly 180 unique leaves are processed once, including 177 deleted leaves; no dropped conflicts or body reads caused by duplicate occurrences.
- Refusal tests for competing known parents, different deleted flags, incompatible non-status options, missing leaf bodies, unavailable attachment bytes, or generation cycles.
- Full disposable IndexedDB migration test with an attachment, an offline-only document, local docs, existing checkpoints, and an unaffected document. Compare every leaf, winner, conflict list, available revision body hash, attachment byte hash, checkpoint policy, and a subsequent real replication.
- Run the same migration lifecycle against browser/PWA IndexedDB and Electron's packaged client storage before deployment.

The initial investigation did not add a production repair or test suite. The follow-up below adds a focused disposable Chromium proof; it still does not add a production repair or automatic recovery.

## Evidence still needed from the affected installation

- A full read-only local database backup or isolated clone with all stores, bodies, attachments, local docs, and checkpoints. The supplied export contains metadata only.
- A remote export for the same document, remote `revs_limit`, and local/remote checkpoint and update-sequence details. The reported matching leaf IDs alone cannot verify full integrity.
- The affected build/commit and a Chrome heap/task trace around content-only startup, including whether `itemCacheSync`'s whole-database `allDocs` hydration is active when memory rises.
- A disposable browser/PWA and Electron test profile loaded from the full clone. Do not open the production profile for the repair experiment.
- Confirmation from the full backup that every `available` revision has a matching body row and that local-only edits and attachment bytes can be exported and restored.

## Follow-up: upstream fixes and Chromium shadow-replica proof (2026-12-09)

This follow-up supersedes the earlier proposed custom full-tree reconstruction as the next recovery experiment. A supported PouchDB shadow replica with a fixture-scoped revision limit succeeded in Chromium. A default-limit shadow replica reproduced the duplicate-node shape, so deleting/recreating a local database and using PouchDB's default 1,000 limit is not a reliable fix.

### Established upstream solutions and applicability

- [PouchDB issue #9085](https://github.com/apache/pouchdb/issues/9085) reports a tombstone that is not propagated from CouchDB to PouchDB with a very low `revs_limit`. It is a deletion-semantics failure, not the 136,916-node/OOM mechanism in this fixture. It reinforces the need to compare every tombstone during recovery.
- [CouchDB issue #6170](https://github.com/apache/couchdb/issues/6170) concerns a broken leaf after replication when `stem_interactive_updates = false`. Its upstream work is relevant to revision-tree merging, but it does not change the PouchDB browser implementation.
- The requested [CouchDB commit a9e353a](https://github.com/apache/couchdb/commit/a9e353ac6e60bca9abf2e457651d727564229e6a) implements “collapse duplicate revs before stemming”: merge complete leaf paths first, then apply the configured depth limit. Later CouchDB fixes refined the same repair path. The [CouchDB 3.5.4 release notes](https://docs.couchdb.org/en/stable/whatsnew/3.5.html) list #6179 and #6195 among the revision-tree merge/stemming fixes. These fixes apply to CouchDB writes; they do not patch PouchDB's local IndexedDB adapter. Upgrading CouchDB can repair a server tree when that document is next written, but compaction or an upgrade alone is not a proven rewrite of an existing tree.
- The installed application and server package both resolve PouchDB 9.0.0. The [PouchDB releases page](https://github.com/apache/pouchdb/releases) still lists 9.0.0 as the latest published release. Its merge implementation stems each root-to-leaf path and then merges the clipped paths without joining roots. The browser proof below confirms that the default 1,000-limit replica can therefore recreate the duplication from clean revision paths. No dependency bump currently supplies the CouchDB correction.
- PouchDB's supported `revs_limit` constructor option and replication APIs are sufficient to create and populate a disposable shadow database. [Compaction](https://pouchdb.com/guides/compact-and-destroy.html) removes eligible old revision bodies; it does not coalesce the stored revision-tree topology. There is no supported in-place “normalize this existing tree” API.

### Disposable Chromium proof

The repeatable harness is [revision-tree-recovery-proof.mjs](../scripts/revision-tree-recovery-proof.mjs). It reads the private export from the supplied path, writes no fixture data to the repository, starts a fresh Playwright Chromium context, and uses PouchDB 9.0.0's IndexedDB (`idb`) adapter. It seeds only temporary databases through PouchDB APIs; the raw IndexedDB metadata reads are read-only. The private fixture contains no document bodies or attachment bytes, so the harness supplies synthetic bodies and one synthetic attachment.

Run it with:

```powershell
node scripts/revision-tree-recovery-proof.mjs --fixture 'C:\Users\KPC\Downloads\worshipsync-local-revision-tree.json'
```

The disposable source was seeded from the fixture's unique leaf paths at a local `revs_limit` of 2,100. The same source was then replicated through PouchDB into a new default-limit local replica and into a new 2,100-limit shadow replica:

| Chromium IDB database | Nodes | Unique revision IDs | Leaf entries | Deleted leaves | Maximum depth |
| --- | ---: | ---: | ---: | ---: | ---: |
| Stem-free source fixture | 2,418 | 2,418 | 180 | 177 | 2,051 |
| Fresh local replica at 1,000 | 118,122 | 2,418 | 180 | 177 | 1,000 |
| Fresh shadow replica at 2,100 | 2,418 | 2,418 | 180 | 177 | 2,051 |

Both targets retained the same 180 unique leaves and two live conflicts. The shadow preserved the winning revision and the synthetic attachment bytes. Before rebuilding, the ordinary local replica created a synthetic offline-only document and completed a full bidirectional sync; the shadow received that document from the source. The shadow replication was cancelled after a batch, retried through PouchDB, and then replayed unchanged: the retry completed, the source/target update sequences matched, and the replay wrote zero documents. The one-document `allDocs({include_docs:true, update_seq:true})` read completed in 30 ms on the 1,000-limit replica and 2 ms on the shadow in this run.

This is real Chromium IndexedDB evidence, not a full production recovery proof. The source is a disposable local PouchDB representation, not the affected CouchDB server; the fixture has no original bodies, attachments, other local documents, or checkpoints. The timing is for a one-document fixture and is not a heap comparison. No installed Chrome profile, PWA profile, Electron store, or production database was opened.

### Recommended staged recovery

For this fixture, the simplest recovery candidate is a new local content replica with `revs_limit: 2100`, populated by the existing remote-to-local PouchDB replication path. The original local database remains intact for rollback. A fresh database at the ordinary 1,000 limit is specifically ruled out by the Chromium result above.

1. Work from a complete backup or disposable copy. Stop local content writers across tabs/windows and freeze edits during recovery.
2. Run one successful, non-live bidirectional sync from the old local content database to its CouchDB peer using the existing PouchDB sync path. Require completion with no denied documents or write failures. The reported replication-only run completed with zero incoming writes; the proof also pushed a separate offline-only document before rebuilding. If sync fails, do not switch databases.
3. Confirm the old local `update_seq` remains unchanged between the successful sync and cutover. If any writer changed it, sync again before proceeding. This uses a supported sequence read but does not itself establish that the remote has acknowledged changes.
4. Create a new, per-installation shadow content database with `revs_limit: 2100`. Pull it from the remote using the same content selector and normal replication checkpoints. Do not copy the old database's `_local` checkpoints into the shadow.
5. Before switching, compare the complete live document set, winners, conflict leaves, deleted leaves, attachment hashes/bytes, and required local-only changes against the synchronized source. Require the new database to reopen and complete a second unchanged replication without rewriting documents.
6. Switch only the content-database name for that installation and keep the old database untouched for rollback. Keep the 2,100 setting attached to the recovered database while running PouchDB 9.0.0; reopening it at 1,000 would allow a later write to stem the tree again. Do not reset authentication, preferences, Bible databases, media caches, or other local stores.

There is no cheap, reliable unsynchronized-change check in the current app. It does not keep a separate durable dirty-document journal, and local `update_seq` alone does not say whether the remote has acknowledged a write. A successful full sync while writers are quiescent is the available supported precondition. The existing replication-only measurement makes that practical for the reported installation, but it must still be checked on a full clone before production use.

The 2,100 limit is based on this document's measured 2,051 connected ancestry. It is not a global setting and must not be applied to other databases without evidence. The current app does not support a shadow content database name, so the recovery cannot be safely invoked in the shipped application yet.

### Minimal application support and prevention

The smallest app change needed for a controlled recovery is an explicit, per-installation content-database alias plus a scoped `revs_limit: 2100` option for that shadow only. The current content initializer in `controllerInfo.tsx` hardcodes `worship-sync-${activeDatabaseKey}`; it already owns the initial pull, content selector, and bidirectional sync that the shadow can reuse. Keep the old database name available for rollback. Do not add a general migration framework or clear other local databases.

I did not add that production cutover in this follow-up. The full remote revision tree, full local data/attachment export, and a copied affected Chrome profile are not available, so lossless cutover and remote checkpoint behavior are not yet proven. The next product build should offer a deliberate/manual recovery on an isolated profile, not automatically destroy or replace a local database.

For recurrence prevention:

1. Confirm the deployed CouchDB version. If it predates 3.5.4, upgrade to a release containing the revision-tree merge/stemming fixes, then verify the affected server document after a normal revision write. This fixes server-side stemming only.
2. File/track the corresponding merge-before-stem correction upstream in PouchDB. Do not carry a permanent local fork. Until an upstream PouchDB release includes it, the fixture-scoped 2,100 local override is a targeted workaround for this recovered database, not a general default.
3. Keep local and remote revision limits consistent for normal installations. The local 2,100 exception is temporary and scoped to the recovered replica; do not change the remote limit or every local database. Continue ordinary compaction for storage maintenance, but do not treat it as a structural repair.
4. Existing bounded incoming revision writes limit transaction size; they do not normalize an already-large revision tree or prevent PouchDB's stem/remerge shape. No replication pacing change is supported by this experiment.

### Remaining validation before recovering the affected installation

- Obtain a full read-only local clone and matching remote export; confirm deployed CouchDB version and database `revs_limit`.
- Run the same standard shadow replication in an isolated Chrome profile against a disposable CouchDB clone. Verify all real document bodies, all conflicts/tombstones, attachment digests and bytes, local-only content, and checkpoints.
- Run the lifecycle in the supported PWA and packaged Electron runtimes. Test interrupted clone, retry, reopen, offline edit, and successful sync after cutover.
- Test at least one subsequent edit to the pathological document and verify the recovered replica remains bounded at its scoped 2,100 limit. Verify the application keeps that option when reopening the shadow.
- Do not operate on the affected production browser profile until those checks pass; its local database remains untouched.
