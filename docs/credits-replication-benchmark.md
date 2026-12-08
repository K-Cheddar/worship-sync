# Credits revision replication benchmark

**Date:** December 8, 2026
**Runtime:** Chromium 156, PouchDB 9.0.0, fresh IndexedDB targets, local HTTP fixture handler

## Exact fixture and safety

One authenticated GET retrieved the authorized `open_revs=all&revs=true` response for the credits document. The fixture is saved outside the repository at `%LOCALAPPDATA%\Temp\worshipsync-credits-eliathah-open-revs.json`. The production connection was closed immediately afterward. The benchmark used only that local file, fresh disposable browser IndexedDB databases, and a request-intercepted local CouchDB-style endpoint. It made no production replication or checkpoint request and did not write to the source document.

The fixture contains 175 live leaf revisions, no deleted leaves, and revision histories up to 1,000 generations. The saved response is 5,291,607 bytes. Exact document IDs and bodies are kept out of this document and the repository.

Each run checked all 175 stored leaf bodies, revision IDs and full revision paths, the winning revision, and the post-run sequence. A warm pull wrote zero documents and did not advance the sequence. The harness bundles the production `revisionReplication.ts` writer and measures sampled `performance.memory.usedJSHeapSize`, whole pull duration, PouchDB metadata JSON serialization, and target bulk-write transaction counts. Each local fixture strategy uses a fresh Chromium process. Heap sampling ran every 25 ms; it can miss brief peaks.

## Established-device reconciliation

The harness creates an established IndexedDB target by pulling the exact 175-live-leaf fixture, then running a zero-write push so both pull and push checkpoints exist before reconciliation. It creates an optional legitimate unsynchronized local edit only after that baseline. It then changes the local CouchDB-style fixture to one live winning revision plus 174 ordinary deletion revisions. Each deletion revision descends from its original losing leaf and carries a shortened 20-entry ancestry. The verifier checks every fixture ID and leaf, confirms each incoming deletion path against its original fixture leaf, then checks stored ancestry through the configured local revision limit. The fixture retains ancestor revision IDs in its revision-tree index while making only current leaf bodies retrievable. It does not call CouchDB `_purge`, change a real database's `revs_limit`, or run compaction; this is a controlled model of conflict deletion and shortened ancestry, not an actual CouchDB maintenance run.

The earlier live benchmark setup created only the pull checkpoint. PouchDB therefore started the live push from local sequence zero and replayed the already-existing local history while pull writes were arriving. The 2,526.7 MiB sample is repeatable in that setup, but that setup does not represent an established bidirectional replication checkpoint. The corrected harness records and asserts both baseline checkpoints before measurement; fixture setup, baseline push, optional edit creation, warm pull, and integrity inspection remain outside the measured interval.

| Established catch-up strategy | Peak sampled heap | Reconciliation | Target write transactions | Max docs per write | Metadata parse / stringify | Integrity |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Unbounded (`limit 0`, prior comparable run) | 3,460.8 MiB | 109.1 s | 1 | 174 | 6.0 s / 40.7 s | Pass |
| Bounded at 1 revision | 1,407.2 MiB | 109.1 s | 174 | 1 | measured in same scenario | Pass |
| Bounded at 2 revisions | 437.9 MiB | 109.2 s | 87 | 2 | measured in same scenario | Pass |
| Bounded at 2 revisions, repeat | 564.9 MiB | 108.0 s | 87 | 2 | 7.0 s / 37.6 s | Pass |
| Bounded at 4 revisions | 596.1 MiB | 111.0 s | 44 | 4 | 7.3 s / 42.0 s | Pass |
| Bounded at 4, interrupted then resumed | 623.0 MiB | 110.5 s | 44 | 4 | measured in same scenario | Pass after retry |

The corrected limit-4 run made one local `revsDiff` call for 174 missing revisions (162 ms), fetched 174 tombstone bodies in one `_bulk_get`, and verified all 175 current leaves, the winning revision, the offline edit, the final checkpoint, and a zero-write warm pull. Limit 4 is retained: limit 2 sampled less heap in both runs, with the repeat at 564.9 MiB, but required twice as many transactions; limit 1 used substantially more memory than limits 2 or 4. The 31 MiB difference between the repeated limit-2 result and the limit-4 result is modest compared with run-to-run variation, and results are not a device memory guarantee.

The unbounded established run reached about 3.46 GiB in the controlled Chromium renderer but completed; the production Chrome crash has **not** been reproduced. The corrected limit-4 run measures full reconciliation duration separately from accumulated transaction time. Browser long tasks remain substantial; see the responsiveness experiment below. Bounded writes materially reduce peak sampled heap in this fixture, but do not by themselves make a large IndexedDB transaction responsive. The PouchDB-only harness does not measure app cache updates, controller subscribers, Electron process memory, or the target Android device.

The earlier 2,526.7 MiB live peak repeated in two runs with the current writer (130.4 s and 132.8 s) and once with the previous hotfix writer from `0604439c2` (130.5 s). A paced run with that same pull-only baseline also sampled 2,526.7 MiB. The original 178.7-second duration and 9.9-second maximum event-loop delay did not repeat; repeated maximum event-loop probes were 6.5–6.8 seconds. This comparison does not support a regression from the recently added readiness or scheduling code.

### Focused established-device comparison

These runs used the same saved fixture, fresh Chromium 156 process, PouchDB 9.0.0, IndexedDB target, four-revision write limit, `150 × 15` feed settings, and reconciliation-only measurement boundary. Each row is a single run. The no-pacing live-with-edit case is one corrected-baseline run; repeat the device scenario during staging before release.

| Scenario | Pending edit | Pacing | Peak / settled JS heap | Time | Event-loop p95 / max | Max long task | Max write | Yields |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Established one-shot pull | Yes | None | 605.6 / 9.9 MiB | 110.5 s | 640 / 1,555 ms | 1,482 ms | 5.19 s | 0 |
| Live sync | Yes | None | 1,092.2 / 10.1 MiB | 121.9 s | 628 / 1,640 ms | 1,659 ms | 5.41 s | 0 |
| Live sync | Yes | 16 ms | 1,312.4 / 10.1 MiB | 121.8 s | 595 / 1,614 ms | 1,531 ms | 5.36 s | 43 |
| Live sync | No | None | 706.4 / 10.1 MiB | 121.5 s | 610 / 1,595 ms | 1,518 ms | 5.24 s | 0 |

All four corrected-baseline runs preserved all 175 leaves and the winner, retained deletion ancestry, and had 44 incoming writes of at most four revisions with maximum concurrency one. The one-edit live runs pushed that edit once and pulled all 174 deletion revisions from one `_bulk_get`; the no-edit run pushed zero documents. The baseline push and pull checkpoints were `175` and `1`. After reconciliation they were `350` and `3` with the edit, and `349` and `2` without it. The warm pull resumed from the durable pull checkpoint and wrote zero documents. The live handles were cancelled by the harness after the initial change had been applied and both directions paused without error; their final outcomes reported zero write failures.

The live local IndexedDB changes feed processed 89 rows / 526,229 leaf-revision entries with the pending edit and 88 rows / 526,228 entries without it. PouchDB 9.0.0 starts push and pull together for `sync()`. Its local `style: "all_docs"` changes path calls `collectLeaves(metadata.rev_tree)` for each emitted row; the live feed alone saw 44 rows and 263,114 leaf-revision entries while incoming writes were applied. This confirms substantial repeated revision-tree work during live catch-up, but it does not isolate how much of the transient heap peak that work accounts for. The feed used `include_docs: false`; body retention by the local push feed was not observed.

The 16 ms schedule did not reduce the sampled peak in the corrected comparison, and duration was effectively unchanged. The p95 event-loop probe was lower in the paced run, but the maximum write still took 5.36 seconds. The 40 × 5 production live-feed settings were also checked once with pacing and a pending edit: 1,172.3 MiB peak / 10.1 MiB settled heap, 121.9 seconds, 638 ms p95 / 1,551 ms max event-loop delay, and a 5.23-second maximum write. This spot-check also passed the same integrity and checkpoint assertions.

Windows `Get-Process` samples of the fresh `chrome-headless-shell` process family, aggregated every two seconds, peaked at 1,762–1,919 MiB working set across the four-way comparison and 1,738 MiB for the 40 × 5 spot-check. These are process-family samples, not per-renderer memory measurements, and can miss short peaks. In the corrected runs, explicit GC after the warm pull reduced sampled JS heap to about 10 MiB, so the high peak was transient in this isolated harness; this does not rule out a larger peak or renderer crash in the full app or on Android.

`established-reconnect` injects a failed incoming write after a target chunk is committed but before PouchDB can checkpoint, then starts a new pull against the same target. The corrected run retained checkpoint `1` through interruption, resumed to checkpoint `2`, verified all leaves and ancestry, and wrote zero documents on the warm pull. It measured 582.8 MiB peak sampled heap, 136.6 s reconciliation, 739 ms p95 event-loop delay, and a 6.44 s maximum write transaction. This covers interrupted-pull resume using a shared IndexedDB database; it does not simulate a network reconnect or app-process restart.

Smaller feed-buffer experiments used `25 x 2` and `1 x 1` with limit 4. Both still returned the single changes-feed row containing 174 missing revisions and used the same 44 bounded writes. They measured 505.5 MiB / 112.6 seconds and 576.6 MiB / 110.3 seconds respectively, versus 596.1 MiB / 111.0 seconds at `150 x 15`. The variation is not a consistent improvement, and the extreme `1 x 1` setup did not reduce either the revision-body batch or transaction duration. Production feed settings therefore remain unchanged.

## Exact fixture results

| Strategy | Peak sampled heap | Initial pull | Local bulk-write transactions | Metadata JSON serialization | Correctness |
| --- | ---: | ---: | ---: | ---: | --- |
| Unmodified (`limit 0`) | 1,164.7 MiB | 34.23 s | 1 | 20.50 s | Pass |
| Bounded at 1 revision | 397.0 MiB | 36.12 s | 175 | 19.06 s | Pass |
| Bounded at 2 revisions | 396.9 MiB | 36.54 s | 88 | 19.93 s | Pass |
| Bounded at 4 revisions | 314.2 MiB | 37.04 s | 44 | 20.63 s | Pass |
| Bounded at 8 revisions | 394.4 MiB | 36.59 s | 22 | 20.47 s | Pass |
| Bounded at 4, interrupted then resumed | 320.1 MiB | 36.42 s | 44 | 20.21 s | Pass; all 175 leaves verified after resume |

The earlier standalone investigation reported a 23.293-second pull and 11.367 seconds in metadata serialization. This integrated harness measured 34.23 seconds and 20.50 seconds for its unmodified baseline. Treat the rows above as the comparable before/after set; the earlier timing came from a separate run and harness context.

The 4-revision limit was selected as a balance: it had the lowest peak in this isolated matrix and used half as many IndexedDB transactions as limit 2. The 1-, 2-, and 8-revision runs also fell below 400 MiB in this matrix, though repeated same-code limit-4 runs, including interruption, ranged up to 425 MiB. The measured pull took 1.9 to 2.8 seconds longer with bounded writes than the unmodified run; serialized metadata time was similar. These measurements vary between runs and are not a memory guarantee for all machines or complete application startup.

## Ordinary and mixed workloads

The ordinary fixture contained 150 unique documents with five-revision histories. A December 8 repeat measured 5.65 MiB / 34.1 ms unmodified and 5.74 MiB / 32.1 ms with the selective writer, with one 150-document write transaction in both cases. The ordinary documents were not split.

The mixed workload combined the exact conflict group and 150 ordinary documents. Unmodified measured 1,659.8 MiB, 31.16 seconds, and two write transactions. Limit 4 measured 439.1 MiB, 37.39 seconds, and 46 transactions (44 bounded writes plus two ordinary writes). An interrupted/resumed limit-4 run measured 489.1 MiB. All 325 leaves and ordinary documents passed verification, and the warm pull wrote nothing. The mixed result is close to the upper end of the 400 to 500 MiB target; full application startup may consume additional memory.

The deletion-heavy established workload starts from 2,266 unrelated live document IDs with five-entry histories, performs a successful baseline pull, then publishes one tombstone revision per ID. The run compares unmodified PouchDB (`limit 0`), bounded limit 4 without scheduling, an event-loop yield, and the selected 16 ms paced yield. It records sampled heap, full reconciliation time, transaction counts, event-loop probe delay, long tasks, revision ancestry, and the warm checkpoint. In local fixture runs, limit 0 completed in 0.410 s at 29.76 MiB peak sampled heap with 16 writes (maximum 150 docs); limit 4 without scheduling took 0.630 s at 30.26 MiB and 574 writes (maximum four docs); limit 4 with the gated paced policy took 0.648 s at 29.79 MiB, with zero scheduled yields for this ordinary workload. The latest run preserved all 2,266 tombstones and their ancestry, had 2.6 ms p95 / 9.6 ms maximum event-loop probe delay, and its warm pull wrote zero docs. These were single local runs, not device guarantees.

For the 175-leaf complex catch-up with limit 4, the unscheduled, event-loop, and 16 ms paced runs measured 115.47 s, 113.81 s, and 114.41 s respectively. Their sampled event-loop probe p95 delays were 683 ms, 637 ms, and 633 ms; accumulated long-task time was 110.33 s, 108.84 s, and 108.56 s. The paced run's largest individual bounded write took 5.23 s. The live-sync and interrupted-resume runs above also had multi-second write transactions and large event-loop delays. Yielding between writes modestly improved the catch-up p95 but cannot prevent one large IndexedDB transaction from blocking the main thread. Each policy was measured once. Pacing is limited to expensive established-device batches; fresh startup and ordinary deletion-heavy batches stay unpaced.

Ordinary batches still require a metadata-only pass to estimate revision complexity. This pass inspects IDs, revision IDs, document type and `_revisions.ids.length`; it does not stringify or walk document bodies, attachments, or trees. In the ordinary fixture, total duration did not increase and no additional transaction was issued. The measured codec serialization time was 1.3 ms unmodified and 0.6 ms with the selective writer, within the noise of a short run. The metadata-only scan and production diagnostics overhead were not independently timed; the scan is linear in the incoming batch size, while ordinary batches are not written to local diagnostic history or sent to Sentry. The production five-second heap sampler reuses the existing startup sampler.

## Selected processing policy

The content local database receives one shared bounded writer immediately after construction and before any replication starts. It therefore covers initial pulls, live sync, manual pulls, reconnection, and retries. The shared writer serializes incoming `new_edits: false` writes across all replication paths for that target database; local edits still use the original bulk writer. On a database with an existing verified initial-replication checkpoint, expensive bounded writes yield between chunks with a 16 ms delay. Fresh initial pulls and ordinary writes are not paced. Releasing the initial-pull diagnostics lease does not remove the database-level writer. Existing content `batch_size: 150`, `batches_limit: 15`, live-sync `40 x 5`, and Bible `1000 x 25` remain unchanged.

A revision group is selected for bounded processing when it has at least 8 incoming leaves **or** an estimated history complexity of at least 8,000 **or** an incoming deletion revision. For a multi-document batch, aggregate history complexity of at least 8,000 also selects the batch. History complexity sums `_revisions.ids.length` (or `_rev` generations when ancestry is unavailable); it is a workload heuristic, not a count of unique tree nodes. Selected revisions are written in chunks of at most four, combining selected documents across IDs; an aggregate-selected batch is entirely chunked. Unselected ordinary documents retain one bulk write. This catches shortened conflict histories and partially outstanding deletion revisions without inspecting every stored tree. Winning-revision selection, tombstones, attachments, losing revisions, and ancestry are passed through unchanged. A retryable write failure rejects the bulk write so PouchDB cannot checkpoint while writes are incomplete. Permission-denied rows are returned to PouchDB after all chunks finish, preserving its existing denied-event handling.

`client/src/utils/revisionReplication.test.ts`, `client/src/utils/revisionReplication.pouch.test.ts`, and `client/src/context/controllerInfo.test.tsx` cover ordinary fast-path behavior, shortened and deleted revision groups, aggregate complexity, shared-writer lifecycle, concurrent writes, PouchDB's `new_edits: false` result semantics, attachments, failed writes, denied rows, and cancellation. Disposable IndexedDB browser scenarios cover established catch-up, live, and interrupted/resumed pulls; the controller test covers the manual pull lifecycle.

## Diagnostic example

Production Sentry events use generic messages and sanitized numeric or categorical batch context. IDs and document bodies are excluded. Church and device identifiers are SHA-256 hashed before inclusion; the existing app initializes Sentry with `sendDefaultPii: true`, so no user or URL is added by this reporting code.

```json
{
  "message": "WorshipSync detected an expensive initial content replication batch",
  "level": "warning",
  "runtime": {
    "applicationVersion": "2.41.2",
    "browser": "<browser user agent>",
    "platform": "<platform>",
    "availableDeviceMemoryGiB": 4,
    "churchIdentifierHash": "<sha256 prefix>",
    "deviceIdentifierHash": "<sha256 prefix>"
  },
  "replication_batch": {
    "databaseCategory": "content",
    "replicationKind": "initial-pull",
    "pendingChangeRows": 8,
    "uniqueDocumentCount": 1,
    "totalIncomingLeafRevisions": 175,
    "maxLeafCountPerDocument": 175,
    "maxRevisionHistoryDepth": 1000,
    "estimatedMetadataComplexity": 146986,
    "boundedWriteProcessingActivated": true,
    "writeTransactionCount": 44,
    "boundedWriteTransactionCount": 44,
    "maxWriteTransactionSize": 4,
    "highestSampledHeapMb": 314.2,
    "outcome": "writes-complete"
  }
}
```

Actual failures use an error-level message; performance and suspected-interruption events use warning level. Per scope and issue, events have a 15-minute cooldown and the module limits reporting to five events per session. Routine batches produce no Sentry event. The snapshot's `likelyContributors` list contains document IDs and is available only in explicitly enabled local diagnostics; it is not persisted or sent to Sentry.

An explicitly enabled local snapshot includes the detail needed to correlate a complex workload. The document ID below is a placeholder; the real value stays in the local tab's memory:

```json
{
  "expensiveReplicationBatches": [{
    "databaseCategory": "content",
    "replicationKind": "initial-pull",
    "batchNumber": 7,
    "uniqueDocumentCount": 1,
    "totalIncomingLeafRevisions": 175,
    "maxLeafCountPerDocument": 175,
    "maxRevisionHistoryDepth": 1000,
    "estimatedMetadataComplexity": 146986,
    "likelyContributors": [{
      "documentId": "<local-only document ID>",
      "documentType": "credits",
      "incomingLeafRevisionCount": 175,
      "maxRevisionHistoryDepth": 1000,
      "estimatedMetadataComplexity": 146986
    }],
    "boundedWriteProcessingActivated": true,
    "writeTransactionCount": 44,
    "boundedWriteTransactionCount": 44,
    "maxWriteTransactionSize": 4,
    "outcome": "complete"
  }],
  "boundedRevisionWriteStatistics": {
    "batches": 1,
    "transactions": 44,
    "revisionWrites": 175,
    "maxTransactionsPerBatch": 44
  },
  "recoveredInterruptedReplicationBatches": []
}
```

Local diagnostic entries are limited to the newest 15 entries, at most 16 KiB of UTF-16 localStorage data, and a 14-day retention. Only potentially expensive batches are stored. A five-minute stale threshold and a two-minute active-tab lease avoid treating a live second tab as a crash. Recovery is labelled `suspected-interruption`, not a confirmed crash.

## Replaying the local fixture

From the repository root, the exact fixture can be benchmarked without contacting CouchDB:

```powershell
$env:BENCH_LOCAL_FIXTURE = "1"
$env:BENCH_WRITE_LIMITS = "0,1,2,4,8"
node scripts/experiments/credits-replication.mjs `
  "$env:LOCALAPPDATA\Temp\worshipsync-credits-eliathah-open-revs.json"
```

The harness intercepts all browser requests and uses new in-memory targets per run. To test workloads individually, set `BENCH_WORKLOAD` to `ordinary` or `mixed`, and use `BENCH_WRITE_LIMITS` for the desired limits. For the established deletion-heavy workload, set `BENCH_WORKLOAD=ordinary-deletions` and `BENCH_SCENARIO=established-catchup`; the default `BENCH_DELETION_COUNT=2266` publishes one unrelated tombstone revision per document after a durable baseline pull. `BENCH_WRITE_SCHEDULE` accepts `none`, `event-loop`, or `paced`. Keep the fixture outside Git and do not print or upload it.

To replay an established database catch-up, set `BENCH_LOCAL_FIXTURE=1`, choose `established-catchup`, `established-live`, `established-reconnect`, or `established-interrupted`, and set `BENCH_WRITE_LIMITS` to a single limit such as `4`. `BENCH_PENDING_LOCAL_EDIT` defaults to `1`; set it to `0` for a no-edit comparison. `BENCH_REVISION_SOURCE` can point to a temporary copy of another revision writer for a local code comparison; keep that file outside the repository. The two interrupted scenarios inject a failed write before checkpointing and resume on the same target; they do not simulate a network reconnect or app-process restart. Optional `BENCH_BATCH_SIZE` and `BENCH_BATCHES_LIMIT` values change changes-feed row buffering; the conflict fixture's 175 revisions still arrive in one row. Established scenarios are rejected before any database creation unless local-fixture mode is enabled.

## Existing-installation staging runbook

These are procedures for staging validation; no physical Chrome, Android PWA, or Electron device has been tested as part of this investigation. Use existing **staging** app installations whose origin/build points only to a staging CouchDB database, along with a staging account and established local IndexedDB data. Confirm the client points to staging before reconnecting. Never redirect a production installation or use production for synthetic changes.

### Prepare the established staging database

1. Start from a staging copy that retains the conflict document's revision history. On each existing staging installation, use its current Chrome profile, installed PWA profile, or Electron user-data directory with its current IndexedDB database. Confirm the local conflict leaves are present and that normal sync has completed. Do not clear site data, recreate the database, or reset checkpoints.
2. Record the starting app version, device/OS, available memory, local sequence/checkpoint diagnostics if available, and a diagnostics snapshot. Keep snapshot files local because opt-in contributor details can contain document IDs.
3. Take the target app offline. Make one small legitimate local content edit and confirm it remains visible after navigation. Leave it unsynchronized. This tests local-edit preservation and ordinary push during catch-up.
4. In the **staging CouchDB only**, create one ordinary deletion revision for each losing conflict leaf while retaining the winning leaf. Use the current losing leaf's `_rev` as the parent. For example, send the equivalent of this request to the staging database's `_bulk_docs` endpoint:

   ```json
   {"docs":[
     {"_id":"<staging document id>","_rev":"<losing leaf revision>","_deleted":true}
   ]}
   ```

   Check every response row for `ok`, record the staging database `update_seq`, and verify the winner remains live. Do not call `_purge`, change `revs_limit`, compact the database, or delete the winning revision. Keep the target installation offline until the staging writes are complete.
5. Reconnect the same app installation to staging. Leave the app foregrounded while the existing local database catches up.

### Existing desktop Chrome installation

1. Open the same Chrome profile and WorshipSync origin that contains the established IndexedDB database. Do not use Incognito or clear site data. Enable opt-in diagnostics in the app tab's DevTools Console, then reload that same tab to start the reconciliation with diagnostics active:

   ```js
   sessionStorage.setItem("worshipsync.startup-diagnostics.mode", "normal");
   location.reload();
   ```

2. Keep the page in the foreground. While the toolbar reports `Syncing`, navigate, search, and make a normal local edit. Note pauses, input delay, tab reloads, renderer crashes, or error messages. Observe Chrome's Task Manager (`Shift+Esc`) for the WorshipSync tab's memory; DevTools Performance recordings may help identify long tasks. Treat sampled JS heap as approximate.
3. Wait for the staging update to finish. Confirm the offline edit remains locally visible and is pushed to staging. Check the sync status reaches `Synced` only after active content replication settles, and reports failure/disconnection accurately if the staging connection is interrupted.
4. Capture `copy(JSON.stringify(window.__worshipSyncStartupDiagnostics.snapshot(), null, 2))`. Record `heap.peakUsedMb`, expensive-batch write sizes/outcomes, active replications, event-loop/long-task measurements, elapsed time, and Chrome renderer memory. Verify the expected winner and tombstones on staging and no losing branch is resurrected as a live conflict.
5. Close and reopen the same Chrome profile. Confirm the warm sync starts from the settled checkpoint, writes no already-completed revisions, and does not repeat an expensive reconciliation.

### Existing low-end Android PWA installation

1. Open the already-installed WorshipSync PWA on the same Android user/profile and origin containing its IndexedDB database. Do not uninstall/reinstall, clear app storage, or sign in with a fresh profile. Verify staging endpoint and staging account before reconnecting.
2. If the PWA runs in Chrome and remote inspection is enabled, connect USB debugging, open `chrome://inspect/#devices` on the desktop, select the existing PWA tab, and set diagnostics in its Console:

   ```js
   sessionStorage.setItem("worshipsync.startup-diagnostics.mode", "normal");
   location.reload();
   ```

   If remote DevTools is unavailable, still perform the usability and integrity checks below and record app version, Android version, device memory, completion/error state, and any crash or ANR evidence available in Android system/app diagnostics.
3. Keep WorshipSync in the foreground on the low-end device while catch-up runs. Navigate between ordinary views, search, and perform a normal local edit. Record whether interaction remains usable, plus stalls, app reloads, OS process kills, memory pressure, or ANRs. Do not rely on desktop fixture memory as a substitute for this device measurement.
4. Confirm the pending local edit remains and reaches staging, all expected deletion revisions are applied while the winning revision remains live, and sync status remains accurate. Capture the diagnostics snapshot when inspectable; otherwise record a timestamped manual observation log.
5. Close and reopen the same PWA installation without clearing data. Verify the warm sync does not rewrite completed revisions or repeat the expensive catch-up. Keep the app installed and the same database/checkpoint intact throughout.

### Existing Electron installation (where practical)

1. Use an Electron staging build configured for the staging CouchDB endpoint. Update the existing installation in place and retain its current Electron user-data directory and IndexedDB database. Do not launch with a new profile or clear storage.
2. Enable diagnostics in the existing app window's DevTools Console using the same `normal` session-storage setting above and reload that window. Reconnect to staging and follow the same foreground interaction, pending-edit, status, error, and data-integrity checks as the Chrome procedure.
3. Capture the diagnostics snapshot, Electron version, OS, reconciliation duration, long tasks, JS heap, and process memory from the OS process viewer or Electron tooling. Verify a normal close/reopen uses the settled checkpoint and does not repeat the completed writes.

### Acceptance and evidence

For a failure/retry check without resetting state, briefly block only the test app's access to staging while catch-up is active (Chrome DevTools Network Offline, airplane mode on the dedicated Android test device, or an OS/network rule for the Electron test app). Confirm the toolbar does not claim `Synced` while disconnected and shows the existing failure/retry state. Restore staging access and let the same local database resume; recheck the pending edit, revisions, and settled checkpoint before the warm restart.

Pass only when synchronization completes without renderer/application crash or process kill; normal navigation and editing remain possible; the local offline edit survives and is pushed; the staging winner and revision ancestry remain correct with no resolved branch resurrected; toolbar status reflects busy, settled, disconnected, and failed states accurately; and a same-installation restart performs a warm sync without rewriting completed revisions. Temporary slowdown during this exceptional historical catch-up can be recorded, but repeated memory exhaustion or effectively unusable interaction is a failure. Record device, app/build, fixture change count, starting and settled checkpoints/sequences where observable, memory, elapsed time, interaction delays, long tasks, failures, and restart outcome. Physical-device validation remains pending until these steps are actually performed.

## Remaining acceptance work

The fixture replay is isolated and does not include the full desktop application, its Bible pull, application cache, or other startup consumers. The mixed fixture also remained above the target. Desktop Chrome, low-end Android PWA, and Electron staging runs described above are still pending; successful completion without crashes, lost edits, or repeated catch-up is the release acceptance criterion.
