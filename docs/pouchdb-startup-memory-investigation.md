# PouchDB startup memory investigation

> Status note, December 8, 2026. The bounded writer is installed for the lifetime of each local content database, so initial, live, manual, reconnect, and retry pulls share one serialized `new_edits: false` writer. The reported 2,526.7 MiB live peak repeated three times with the current and previous revision writer, but the benchmark had seeded only a pull checkpoint. PouchDB therefore started push at sequence zero and re-read the existing local history. After the harness seeded and verified both directions, the same four-revision workload measured 605.6 MiB for one-shot catch-up, 706.4 MiB for live without a pending local edit, and 1,092.2 MiB for live with one; a single paced run measured 1,312.4 MiB. The peak is transient in these isolated runs and the closeout changes did not cause the 2.53 GiB result. Live local changes-feed tree work remains substantial, and full-app desktop, low-end Android, and Electron staging acceptance remain outstanding. Results and the staging procedure are in [credits replication benchmark](credits-replication-benchmark.md).

**Scope:** investigation and implementation on `hotfix/existing-device-replication-memory-resilience`. PouchDB and replication option values are unchanged. A database-lifetime content writer selectively bounds complex incoming revision groups. Startup diagnostics are opt-in and default to off; the revision inspector is read-only.

## Findings so far

### Confirmed implementation and hot path

- `client/package-lock.json` resolves `pouchdb-browser` to **9.0.0**. The client opens the local database through PouchDB's **IndexedDB** adapter (`api.type()` returns `idb`) and pulls from an HTTP(S) PouchDB remote with `remoteDb.replicate.to(localDb, ...)`.
- The profiled functions map to `safeJsonStringify` at `client/node_modules/pouchdb-browser/lib/index.js:4709` and `safeJsonParse` at `:4697`. `encodeMetadata` (`:4735`) writes the PouchDB metadata object, including the revision tree and winning revision, to `document-store`; `decodeMetadata` (`:4745`) reads it back. This confirms the CPU hotspot is metadata serialization/parsing. It does **not** prove that these strings alone account for the heap peak.
- The remote pull requests `_changes` pages with `limit: batch_size` (`:10127`, `:10189`). In this installed version, `batch_size` counts **changes-feed rows**. Each row can contain several leaf revisions. `batches_limit` gates `batches.length` (`:10131`), which is the queued-batch array; it is not a strict cap on all pending rows, active batches, document bodies, or bytes. A single feed row in the inspected database expands to 175 revision bodies. The API prose describes the product as a maximum number of in-memory docs ([PouchDB replication options](https://pouchdb.com/api.html)); the installed 9.0.0 implementation and this database's multi-leaf rows show why that product is not a strict body or memory limit here.
- Remote revision retrieval is `getDocs` (`:9304`), using `_bulk_get`; the replication path calls `getDiffs`, `getBatchDocs`, `writeDocs`, and `finishBatch` (`:9793`, `:9843`, `:9892`, `:9916`). The local checkpoint is emitted only after `target.bulkDocs` succeeds (`:9843-9914`).
- IndexedDB writes enter `idbBulkDocs` (`:4931`). `processDocs` groups revisions by ID and applies same-ID revisions sequentially (`:4578`); each `updateDoc` merges the incoming tree (`:4508`). `merge` calls `stem` (`:1316`), which flattens and rebuilds paths; the source comments that the extra stemming map work is memory-heavy when revisions are actually removed. The default local revision limit is 1,000 (`:4582`).
- `fetchExistingDocs` (`:5027`) issues a metadata lookup for each incoming document record. With multiple incoming leaves for one ID, repeated lookups and sequential tree merges are concrete work to measure. On a genuinely empty local database, those lookups need not decode existing metadata, so repeated decoding is not established as the cause of a fresh-profile spike.
- The local IndexedDB changes-feed implementation is at `:6245`. In the normal app, the item-cache subscriber starts with `allDocs({ include_docs: true, update_seq: true })` and then follows a local changes feed. Replication-only mode skips that whole subscriber and cache hydration. It also suppresses unrelated app managers, the Bible database, post-pull cache draining, cleanup scheduling, and live sync, while preserving sign-in, database permissions, the complete content pull, and PouchDB checkpoints.
- No automatic compaction or tombstone cleanup was found in this initial-pull path. The diagnostic mode does not call compaction or cleanup.
- PouchDB 9.0.0 `Sync` starts push and pull together (`Sync` near `:10360`). Its local `style: "all_docs"` changes path calls `collectLeaves(metadata.rev_tree)` in `processChange` (`:1475`) for each emitted row. The corrected live replay observed 44 incoming update rows and 263,114 leaf-revision entries in the live local feed (526,229 across all local feed calls). This repeated tree enumeration is confirmed work during incoming writes; its share of the heap peak is not isolated. The live push feed uses `include_docs: false`, so it did not retain whole document bodies in its change events.

### Read-only Eliathah scan

The inspector was run against the configured remote database using `COUCHDB_HOST`, `COUCHDB_USER`, and `COUCHDB_PASSWORD` from the repository's `.env`. It used page size 100, `_bulk_get` chunks of 100 and concurrency 2. It only read database/feed metadata and revision bodies for byte measurement; the script's only POST endpoint is `_bulk_get`. It emitted no bodies or exact document IDs.

Observed in that scan:

- CouchDB reported 4,186 documents including the excluded `media` document. After excluding `media`, there were 4,185 active IDs, 2,266 deleted IDs, and 6,451 unique IDs.
- `_changes?style=all_docs` returned 6,452 feed rows for those 6,451 IDs. It exposed 8,630 current leaf revisions, and all 8,630 requested leaf bodies were returned. This matches the supplied revision totals and shows that feed rows, unique IDs, and leaf revisions are different counts.
- To include the reported stall counts at 8,273 to 8,281 of 8,630 revisions, the corrected inspector was run with a 400-identity tail. It spanned zero-based feed rows 6257-6451 in that scan. Sequence values are opaque CouchDB tokens; do not divide or compare them as revision counts. Feed row positions and order can shift between scans, so use them only with that scan's `lastSequence` and the app's actual batch snapshot.
- The strongest data-shape candidate was one `credits` document (privacy-safe ID hash `c8155a941506177b`) with **175 current leaf revisions in one feed row** (row 6274 in the 400-window scan). Its leaf bodies totalled about 5.29 MB, its largest leaf body was about 35.9 KB, and its revision-history metadata reached 35,022 bytes per leaf at the 1,000-entry history cap. It can expand one `batch_size` row into 175 bodies and repeatedly merge a deep same-document tree.
- Another tail document of type `itemListDetails` had 17 leaves (about 615 KB total); a song and preferences document also had multiple leaves. An untyped document had 62 leaves (about 2.05 MB total), earlier in the feed.
- The largest single returned revision body was an `allItems` revision at about 491 KB; the next largest was a song revision at about 453 KB. The `allItems` document had 18 leaves and about 4.82 MB across them. These are notable data points, but no single body is remotely close to 1 GB.
- The report's largest attachment and embedded-media totals were both zero; attachments and embedded media are not leading outliers in this scan.

The large conflict cluster and deep histories are **confirmed inputs**, not a confirmed explanation for the browser heap peak. About 5 MB of serialized history alone cannot explain a >1 GB heap. Repeated tree work, queued batch bodies, and adapter temporary objects could amplify it. The isolated synthetic benchmark is reported separately; it does not replace a fresh-profile run using the saved church fixture on the target Android device.

### Ranked explanations

1. **Missing push checkpoint in the earlier live fixture (confirmed benchmark defect).** The setup seeded a pull checkpoint, then called `sync()` without first establishing the push checkpoint. PouchDB's push therefore started at local sequence zero and replayed the 175-leaf, deep-history record during the same interval as the incoming tombstones. The 2,526.7 MiB heap sample repeated in three runs, including one using the previous revision writer. Seeding and asserting both checkpoints reduced the corrected live peaks to 706.4–1,312.4 MiB. This explains the benchmark mismatch; it does not establish how an installation with a missing or damaged push checkpoint behaves.
2. **Repeated local revision-tree enumeration during live pull (confirmed work; memory share unisolated).** Each incoming chunk advances the local sequence while Pouch's live push changes feed is listening. The `all_docs` feed traverses the current revision tree and gathers leaves for each row; the corrected fixture counted 526,228–526,229 revision entries across the local feed. The feed has no document bodies. The code path and work are confirmed, but no benchmark isolated its contribution to transient heap or established a safe application-level change.
3. **Revision-tree serialization and local merge work (confirmed hot path).** The established pull fetches 174 deletion bodies in one `_bulk_get`, then applies 44 writes of at most four revisions. The corrected one-shot run took 110.5 seconds, sampled 605.6 MiB, and spent about 42 seconds in metadata stringification. Corrected live runs sampled 706.4–1,312.4 MiB and spent about 42 seconds stringifying; the run with a pending edit also spent about 15 seconds parsing metadata. The process-wide peak was not attributed to one operation, and serialization and leaf collection remain intertwined.
4. **Large ordinary bodies (real but insufficient alone).** The biggest observed leaf bodies were roughly 0.49 MB and 0.45 MB. Many song revisions together could make a queued batch substantial, but the inspector does not prove they were live together at the stall.
5. **Application cache, attachments, and adapter-wide body retention (still open).** The controlled benchmark does not run the app item-cache listener or controller subscribers, and no full-app Chrome trace or Android memory profile was collected. The saved fixture has no attachments or embedded media. Body retention outside the local changes-feed events is not ruled out, but the available evidence does not justify a PouchDB fork or dependency change.

### Established-target replay findings

The saved fixture starts with 175 live leaves in one document and histories up to 1,000 generations. The controlled lifecycle writes those leaves to a disposable IndexedDB database, establishes both durable replication checkpoints with a zero-write push, then optionally preserves a separate local edit. It then replaces the remote current leaves with one live winner and 174 ordinary deletion revisions whose ancestry is shortened to 20 entries. The fixture retains old revision IDs as ancestors, modeling conflict deletion and shortened history without modeling `_purge`. It does not perform an actual CouchDB `revs_limit` change or compaction.

- **Changes feed and diff:** one feed row described all 175 current leaves. Established catch-up made one local `revsDiff` call for 174 missing revisions; it took about 162 ms. Reducing row-based `batch_size` cannot split those 174 leaf bodies while the server presents them in one row.
- **Revision retrieval:** catch-up fetched all 174 deletion bodies in one `_bulk_get` request. The controlled fixture does not show that the production memory spike occurs before the target writer receives the body batch.
- **Local IndexedDB work:** target metadata parse took about 7.3 seconds and stringify about 42.0 seconds with limit 4. The full reconciliation took about 111 seconds; that duration must not be described as the accumulated time of the 44 bounded writes. The 1-revision limit sampled about 1.41 GiB, while limits 2 and 4 sampled about 438 and 596 MiB in their measured established runs; limit 1 is not the safest choice here.
- **Live sync and concurrent directions:** with both baseline checkpoints established, live reconciliation took 121.5–121.9 seconds across three default-feed cases and 121.9 seconds in the one production-feed spot check. Peak sampled JS heap was 706.4 MiB without a pending edit, 1,092.2 MiB with one, 1,312.4 MiB with a 16 ms pace, and 1,172.3 MiB in the paced 40 × 5 spot check. Each live run made 44 incoming writes of at most four revisions, with maximum incoming-write concurrency one. The pending edit was pushed once and preserved. The mock used a short, change-aware wait for empty long-poll responses to avoid an immediate polling loop.
- **Responsiveness:** the corrected comparison measured 595–640 ms event-loop p95, 1.53–1.66 s maximum event-loop delay, and 1.48–1.66 s maximum long tasks. The 16 ms schedule did not reduce sampled peak or materially change total duration; one paced run had a lower p95. Its largest individual IndexedDB write still took 5.36 s, so scheduling between transactions cannot subdivide a transaction. Smaller row-based feed batches cannot subdivide this fixture's single multi-leaf row. Cache hydration, controller subscribers, full application startup, Electron process memory, and Android process memory remain unmeasured.
- **Checkpoint and retry:** all 175 leaves and ancestry, winning-revision selection, no live-conflict resurrection, the local edit, and a zero-write warm pull passed. The corrected harness records the durable baseline checkpoint, injects a failure after the target write and before checkpointing, verifies the old checkpoint remains in place, and resumes against the same IndexedDB database. It separately confirms the warm pull starts at the settled checkpoint. This is an interrupted replication simulation, not a network or app-process reconnect test.
- **Toolbar status:** the “Synced” chip previously observed pending local autosaves only, not active content replication. It now combines that state with the existing content-replication activity signal, so a long content catch-up shows “Syncing” while the target database is busy. It is not a general indicator for Bible replication or every background task.

The unbounded 3.46-GiB run and the earlier 2.53-GiB live runs completed in this renderer. The live result repeated only with a pull-only baseline that caused push to replay existing local history; it is not a comparable established bidirectional-checkpoint run. Corrected live measurements remain higher than one-shot catch-up when a pending edit is present, but do not support a specific runtime correction. The production renderer crash has not been reproduced. Full-app Chrome, low-end Android PWA, and Electron staging runs remain pending. See [credits replication benchmark](credits-replication-benchmark.md) for run-by-run measurements and the staging procedure.

### Upstream version check

The installed browser package is 9.0.0, and the official PouchDB releases page currently labels 9.0.0 as latest. That release already highlights IndexedDB stability and performance improvements. No newer compatible upstream fix was identified, so the dependency remains unchanged: [Apache PouchDB releases](https://github.com/apache/pouchdb/releases).

## Read-only inspector

From the repository root in PowerShell:

```powershell
node --env-file=.env scripts/inspect-couchdb-revisions.mjs `
  --database Eliathah `
  --page-size 100 `
  --bulk-get-size 100 `
  --concurrency 2 `
  --tail-revisions 400 `
  --top 15
```

By default, document IDs are SHA-256 prefixes. The report contains aggregate types, active/deleted leaf counts, body and revision-history sizes, attachment/embedded-media estimates, and the tail identity window. It does not include document bodies. Add `--include-document-ids` only when exact IDs are needed for local correlation; keep that output local because IDs may contain church content. To save the hashed report outside the repository, append `> "$env:TEMP\worshipsync-pouchdb-report.json"`.

The script pages the full feed and measures current leaf bodies, with request chunks and concurrency capped by argument validation. It can take longer for a larger database. It does not call `_purge`, `_compact`, `_bulk_docs`, `put`, or `delete`.

## Fresh-profile startup diagnostics

Use a new browser profile with an empty IndexedDB for a fresh-sync measurement against staging. Do not reset a profile containing local edits or pending changes. For a full startup measurement, set the diagnostic mode in that tab's DevTools Console and reload:

```js
sessionStorage.setItem("worshipsync.startup-diagnostics.mode", "normal");
location.reload();
```

Diagnostics are opt-in and scoped to that browser tab. Production Sentry reporting of significant replication batches works independently of detailed mode. The supported snapshot is available at `window.__worshipSyncStartupDiagnostics.snapshot()`. To export it in Chrome or Edge DevTools, run:

```js
copy(JSON.stringify(window.__worshipSyncStartupDiagnostics.snapshot(), null, 2));
```

The snapshot includes expensive replication batches, likely document contributors, bounded-write statistics, processing and write timings, five-second heap samples, long-task totals, and recovered suspected interruptions. Contributor document IDs appear only in this local detailed snapshot; keep the exported file private. Heap sampling can miss brief peaks, and `performance.memory` is browser-specific. If unsupported, heap fields are `null` and the remaining workload timings are still collected.

Use `replication-only` in a separate fresh profile to isolate the complete content pull from the Bible database, item cache, and live sync:

```js
sessionStorage.setItem("worshipsync.startup-diagnostics.mode", "replication-only");
location.reload();
```

If startup is interrupted, reload the same profile and church, then inspect `recoveredInterruptedReplicationBatches` in the snapshot. A pending record becomes `suspected-interruption` after five minutes without a live two-minute session lease; the page rechecks automatically. It is a suspected interruption, not proof of a browser crash. Switching accounts or churches cancels this tab's unfinished entries and clears the old scope's history when no other tab is active; another active tab's history is preserved.

The initial content pull continues to use `batch_size: 150` and `batches_limit: 15`, and Bible uses `1000` and `25`. These settings do not change with diagnostic mode. Existing live-sync settings are unchanged. To return the test tab to normal startup, set the key to `off` (or remove it) and reload:

```js
sessionStorage.setItem("worshipsync.startup-diagnostics.mode", "off");
location.reload();
```

Compare runs only when the browser/build, dataset, and profile conditions match. Development builds, DevTools recording, and heap sampling affect timing and memory. The exact saved-fixture benchmark and its limitations are in [credits replication benchmark](credits-replication-benchmark.md). Keep the fixture local and run fresh desktop and Android validation through staging; never run a PouchDB replication benchmark against production because it can write checkpoints.

## Changes and verification

- Startup diagnostics are opt-in, session-scoped, and default to `off`. Expensive-batch summaries are stored only for candidate batches; local history is capped at 15 entries, 16 KiB, and 14 days.
- The production initial-pull settings remain content `150 by 15`, live content `40 by 5`, and Bible `1000 by 25`; no production feed settings were reduced.
- `scripts/inspect-couchdb-revisions.mjs` hashes document IDs by default and uses read-only GET plus `_bulk_get` requests.
- One shared writer is installed on the existing local content database before replication and serializes incoming writes across initial, live, manual, reconnect, and retry paths. Updating the app reuses the same database and checkpoint; it does not clear local data, reset checkpoints, or migrate revision history. If a write fails before the durable checkpoint advances, those revisions remain eligible for replay. Automatic retry occurs only on a retry-enabled path for a retryable error; the existing manual pull uses `retry: false`, so it stops on failure and another pull resumes from the durable checkpoint. The writer selects per-document groups with at least 8 leaves, metadata complexity of at least 8,000, or an incoming deletion revision; aggregate multi-document batches at 8,000 complexity are also selected. Selected revisions are written in chunks of at most four, while unselected ordinary batches retain the bulk fast path. For an established database with a verified initial-replication checkpoint, the writer yields for 16 ms between bounded chunks; fresh initial pulls and ordinary writes are not paced.
- The toolbar’s “Synced” state now also observes active content replication. It correctly shows “Syncing” during this reconciliation workload; other services such as Bible replication are outside that status signal.
- Existing `batch_size`/`batches_limit`, local `revs_limit`, and compaction settings are unchanged. No conflict cleanup or `_purge` is performed. The local reproduction passes leaf, ancestry, winner, offline-edit, checkpoint, retry, and warm-pull checks. Full desktop and low-end Android staging validation are still required.

Focused tests, type checks, lint, and build results are recorded in the implementation handoff. They do not replace the required low-end Android fresh-sync verification.
