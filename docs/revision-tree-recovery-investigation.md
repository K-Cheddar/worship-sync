# Duplicated PouchDB revision tree investigation

**Status: supplied-metadata investigation complete; affected-profile recovery awaits the read-only checks below.** Work is on `hotfix/local-revision-tree-recovery`. The supplied JSON was read from Downloads and was not added to Git. Earlier database experiments used disposable PouchDB databases. No production database was modified.

**Current direction (2026-12-09):** the pathological disposable Chromium result came from rebuilding reconstructed historical leaf paths. The operator reports that a fresh incognito installation against the actual production CouchDB works at the default revision limit. These observations do not establish that the reconstructed fixture matches today's remote replication payload. After checking the affected profile for unsynchronized leaves, prefer ordinary PouchDB recreation with its default settings. The prior 2,100-limit and custom-database-alias proposal is superseded by this direction.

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

## Current incident check and recovery plan (2026-12-09)

The prior Chromium proof remains valid only for the supplied reconstructed historical leaf paths: recreating that synthetic source and pulling it into PouchDB at the default 1,000 revision limit reproduced many repeated tree entries. It did not use the production CouchDB replication payload. The operator reports that a fresh incognito installation against the actual production database works at the default revision limit. Run the diagnostics below to compare the affected local tree, the healthy local tree, and today's remote response before deleting anything.

The proof harness is [revision-tree-recovery-proof.mjs](../scripts/revision-tree-recovery-proof.mjs). Its completed benchmark results and limitations remain in the investigation above; do not repeat that benchmark for this incident.

### CouchDB 3.5.4 applicability

CouchDB 3.5.4 release notes include revision-tree merge and stemming fixes: collapse duplicate revisions before stemming, handle replicated revisions with different parents, and stem duplicate-containing trees consistently. These are CouchDB server write-path fixes. They do not change PouchDB 9.0.0's browser IndexedDB adapter or repair an existing local Chrome tree. If the deployed server is older, these fixes may matter for future remote writes when the remote tree has the affected shape. They are not a reason to raise the local limit or perform structural repair when the actual remote already creates a healthy default-limit incognito replica. The script below reads the served server version, the exact database's `_revs_limit`, and the current remote leaf ancestry. A cluster can serve different nodes; check each node if the deployment is clustered.

Sources: [CouchDB 3.5.4 release notes](https://docs.couchdb.org/en/stable/whatsnew/3.5.html), [`GET /{db}/_revs_limit`](https://docs.couchdb.org/en/stable/api/database/misc.html#db-revs-limit), [revision-difference API](https://docs.couchdb.org/en/stable/api/database/misc.html#db-revs-diff).

### Read-only diagnostics

1. In each profile, open WorshipSync and DevTools Console. Set `DATABASE_NAME` in [browser-revision-tree-diagnostic.js](../scripts/browser-revision-tree-diagnostic.js) to the exact active local name (`worship-sync-<activeDatabaseKey>`), and `DOCUMENT_ID` to the exact credits document ID (the app uses the `credits-outline-<outlineId>` format). Paste the full file in the Console. Save the JSON output from the affected profile and the healthy incognito profile. It reads one `document-store` row in a readonly IndexedDB transaction and reports node and leaf duplicates, unique leaves, stored ancestry depths, and metadata bytes.
2. On the affected profile, first save or copy any open editor drafts, finish or cancel in-flight saves, wait for content replication to settle, and close other WorshipSync tabs and windows. In [browser-local-leaf-audit.js](../scripts/browser-local-leaf-audit.js), set `DATABASE_NAME` to the exact physical IndexedDB name (`_pouch_` plus the local PouchDB database name) and `REMOTE_DATABASE_NAME` to the exact CouchDB name (`worship-sync-<activeDatabaseKey>`). For a recovered generation, the local name includes its `-recovery-<id>` suffix while the remote name stays the original. Paste the script in Console. It scans `document-store` with a readonly cursor (no PouchDB changes feed) and downloads a JSON list of every unique local leaf revision, including tombstones. The export records all three names separately, so exports from original and recovered generations can both be compared against the same CouchDB database. Confirm the file name printed in the Console matches a file in Downloads; this export is an audit input, not a data backup.
3. From the repository root, run the targeted remote inspection and optional audit:

```powershell
node --env-file=.env scripts/inspect-couchdb-recovery.mjs `
  --database YOUR_CHURCH_KEY `
  --document-id YOUR_CREDITS_DOCUMENT_ID `
  --local-audit 'C:\Users\YOU\Downloads\worship-sync-local-leaves.json'
```

The script performs only GET requests plus bounded POST requests to CouchDB's supported `_revs_diff` endpoint. It emits the served CouchDB version, database info and revision limit, current leaves and each returned `_revisions` ancestry length, then compares each local unique leaf ID against CouchDB. Use the same database key and credits document ID as the browser runs. Omit `--local-audit` if only checking remote version, revision limit, and ancestry. Credentials come from the ignored local `.env` and are not printed.

The browser audit reports PouchDB metadata availability flags but does not read local bodies or attachment blobs. `_revs_diff` says whether CouchDB recognizes a revision ID; it does not prove a retrievable body or attachment is available. Any request errors, invalid rows, exclusions, or unknown body status must stay visible in the recovery decision. Keep the downloaded export private: it contains local document IDs and revision IDs, but no bodies.

### Decide whether the affected replica can be rebuilt

- If the affected and incognito browser diagnostics show the pathological tree only in the affected profile, the current remote document has ordinary ancestry, and the affected audit reports zero CouchDB-missing revisions with zero request errors, this is evidence of a local-profile problem. Review exclusions and confirm there are no unsaved drafts or pending application mutations. A clean `_revs_diff` result is a leaf-revision identity comparison, not a body-integrity certificate.
- If CouchDB reports any local leaf revision as missing, treat it as unsynchronized work. Preserve the complete original Chrome profile and do not delete the database until that revision is successfully synced or separately exported and verified. A missing ID may be a conflict or tombstone; preserve it regardless of whether the operator recognizes it.
- If the local audit has errors or exclusions that are not understood, do not infer that the replica is clean. Rerun after quiescing writers or resolve the specific access or format issue first.
- Drafts held in React, Redux, or editor component memory are not included in IndexedDB metadata. Copy or save each draft and wait for queued mutations to settle before the audit. No metadata-only script can prove those drafts are absent.

### Operator-assisted standard replica recreation

Proceed only after the audit gate above is clear and drafts are saved.

1. In Chrome, open `chrome://version` and note the affected profile's **Profile Path**. Close every Chrome window and verify Chrome has exited so the backup is consistent. Copy the entire profile directory to a separate backup location with enough free space. Check that the copy contains the profile's `Preferences` and `IndexedDB` data and that the copy operation completed. Keep this backup unchanged for rollback.
2. Reopen Chrome in the affected profile and the WorshipSync origin. Open DevTools > **Application** > **IndexedDB**. Select only `worship-sync-<activeDatabaseKey>` and use **Delete database**. Wait until DevTools shows it removed, then reload. Do not clear all site data. If deletion is blocked, close other WorshipSync windows and retry once; if still blocked, stop rather than clearing unrelated site data. This is the only destructive step and is manually initiated by the operator after backup and audit.
3. Reload WorshipSync. The existing initializer recreates the normal `worship-sync-<activeDatabaseKey>` local database using its default PouchDB revision limit and pulls through the standard replication path. Do not create an alias, change `revs_limit`, edit checkpoints, or run tree repair.
4. Wait for initial content replication to complete. Verify the credits document and representative offline content render correctly; rerun the browser diagnostic and compare its leaf IDs and counts with the healthy incognito profile and remote report. Close and reopen once, then verify the normal replica still loads and syncs.
5. If setup fails, content is incomplete, or the fresh tree again becomes pathological, stop editing and close Chrome. Restore the backed-up whole profile directory, then reopen the original installation. Keep the backup until the rebuilt profile has passed normal operation.

If the real remote response and fresh incognito remain healthy at the default limit, ordinary recreation of the affected local content database is the recovery priority. The old reconstructed fixture does not justify custom database aliases, elevated limits, remote changes, checkpoint editing, or structural rewrites.
