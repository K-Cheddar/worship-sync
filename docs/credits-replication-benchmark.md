# Credits revision replication benchmark

**Date:** December 8, 2026
**Runtime:** Chromium 156, PouchDB 9.0.0, fresh IndexedDB targets, local HTTP fixture handler

## Exact fixture and safety

One authenticated GET retrieved the authorized `open_revs=all&revs=true` response for the credits document. The fixture is saved outside the repository at `%LOCALAPPDATA%\Temp\worshipsync-credits-eliathah-open-revs.json`. The production connection was closed immediately afterward. The benchmark used only that local file, fresh disposable browser IndexedDB databases, and a request-intercepted local CouchDB-style endpoint. It made no production replication or checkpoint request and did not write to the source document.

The fixture contains 175 live leaf revisions, no deleted leaves, and revision histories up to 1,000 generations. The saved response is 5,291,607 bytes. Exact document IDs and bodies are kept out of this document and the repository.

Each run checked all 175 stored leaf bodies, revision IDs and full revision paths, the winning revision, and the post-run sequence. A warm pull wrote zero documents and did not advance the sequence. The harness bundles the production `revisionReplication.ts` writer and measures sampled `performance.memory.usedJSHeapSize`, whole pull duration, PouchDB metadata JSON serialization, and target bulk-write transaction counts. Each local fixture strategy uses a fresh Chromium process. Heap sampling ran every 25 ms; it can miss brief peaks.

## Established-device reconciliation

The harness now creates an established IndexedDB target by first pulling the exact 175-live-leaf fixture and making a legitimate unsynchronized local edit. It then changes the local CouchDB-style fixture to one live winning revision plus 174 ordinary deletion revisions. Each deletion revision descends from its original losing leaf and carries a shortened 20-entry ancestry. The fixture retains those ancestor revision IDs in its revision-tree index while making only current leaf bodies retrievable. It does not call CouchDB `_purge`, change a real database's `revs_limit`, or run compaction; this is a controlled model of conflict deletion plus shortened ancestry, not an actual CouchDB maintenance run.

| Established catch-up strategy | Peak sampled heap | Reconciliation | Target write transactions | Max docs per write | Metadata parse / stringify | Integrity |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Unbounded (`limit 0`, prior comparable run) | 3,460.8 MiB | 109.1 s | 1 | 174 | 6.0 s / 40.7 s | Pass |
| Bounded at 1 revision | 1,407.2 MiB | 109.1 s | 174 | 1 | measured in same scenario | Pass |
| Bounded at 2 revisions | 437.9 MiB | 109.2 s | 87 | 2 | measured in same scenario | Pass |
| Bounded at 2 revisions, repeat | 564.9 MiB | 108.0 s | 87 | 2 | 7.0 s / 37.6 s | Pass |
| Bounded at 4 revisions | 596.1 MiB | 111.0 s | 44 | 4 | 7.3 s / 42.0 s | Pass |
| Bounded at 4, interrupted then resumed | 623.0 MiB | 110.5 s | 44 | 4 | measured in same scenario | Pass after retry |

The corrected limit-4 run made one local `revsDiff` call for 174 missing revisions (162 ms), fetched 174 tombstone bodies in one `_bulk_get`, and verified all 175 current leaves, the winning revision, the offline edit, the final checkpoint, and a zero-write warm pull. Limit 4 is retained: limit 2 sampled less heap in both runs, with the repeat at 564.9 MiB, but required twice as many transactions; limit 1 used substantially more memory than limits 2 or 4. The 31 MiB difference between the repeated limit-2 result and the limit-4 result is modest compared with run-to-run variation, and results are not a device memory guarantee.

The unbounded established run reached about 3.46 GiB in the controlled Chromium renderer but completed; the production Chrome crash has **not** been reproduced. In the corrected limit-4 run, browser long tasks totaled 105.9 seconds over a 111.0-second reconciliation, with a 1.62-second maximum. Bounded writes materially reduce peak sampled heap in this fixture, but do not solve the long blocking work. The PouchDB-only harness does not measure app cache updates, controller subscribers, Electron process memory, or the target Android device.

The established reconnect scenario uses a one-shot pull after the same remote change and completed at 576.6 MiB in 113.0 seconds, with 44 writes of at most four revisions. The corrected live scenario completed at 527.9 MiB in 128.0 seconds while pulling the same deletion group and pushing the offline edit. It made 56 changes-feed requests, fetched 174 deletion bodies in one request, and used the same 44 writes of at most four revisions. In both, a subsequent warm pull wrote zero documents and all 175 current leaves and the offline edit were verified. The live fixture waits briefly for changes during empty long-poll requests rather than returning them in a tight loop. The controller test separately exercises a manual pull while confirming that the database retains the shared writer.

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

Ordinary batches still require a metadata-only pass to estimate revision complexity. This pass inspects IDs, revision IDs, document type and `_revisions.ids.length`; it does not stringify or walk document bodies, attachments, or trees. In the ordinary fixture, total duration did not increase and no additional transaction was issued. The measured codec serialization time was 1.3 ms unmodified and 0.6 ms with the selective writer, within the noise of a short run. The metadata-only scan and production diagnostics overhead were not independently timed; the scan is linear in the incoming batch size, while ordinary batches are not written to local diagnostic history or sent to Sentry. The production five-second heap sampler reuses the existing startup sampler.

## Selected processing policy

The content local database receives one shared bounded writer immediately after construction and before any replication starts. It therefore covers initial pulls, live sync, manual pulls, reconnection, and retries. The shared writer serializes incoming `new_edits: false` writes across all replication paths for that target database; local edits still use the original bulk writer. Releasing the initial-pull diagnostics lease does not remove the database-level writer. Existing content `batch_size: 150`, `batches_limit: 15`, live-sync `40 x 5`, and Bible `1000 x 25` remain unchanged.

A revision group is selected for bounded processing when it has at least 8 incoming leaves **or** an estimated history complexity of at least 8,000 **or** an incoming deletion revision. For a multi-document batch, aggregate history complexity of at least 8,000 also selects the batch. History complexity sums `_revisions.ids.length` (or `_rev` generations when ancestry is unavailable); it is a workload heuristic, not a count of unique tree nodes. Selected revisions are written in chunks of at most four, combining selected documents across IDs; an aggregate-selected batch is entirely chunked. Unselected ordinary documents retain one bulk write. This catches shortened conflict histories and partially outstanding deletion revisions without inspecting every stored tree. Winning-revision selection, tombstones, attachments, losing revisions, and ancestry are passed through unchanged. A retryable write failure rejects the bulk write so PouchDB cannot checkpoint while writes are incomplete. Permission-denied rows are returned to PouchDB after all chunks finish, preserving its existing denied-event handling.

`client/src/utils/revisionReplication.test.ts` and `client/src/context/controllerInfo.test.tsx` cover ordinary fast-path behavior, shortened and deleted revision groups, aggregate complexity, shared-writer lifecycle, concurrent writes, PouchDB's `new_edits: false` result semantics, attachments, failed writes, denied rows, and cancellation. Disposable IndexedDB browser scenarios cover established catch-up, live, reconnect, and interrupted/resumed replication; the controller test covers the manual pull lifecycle.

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

The harness intercepts all browser requests and uses new in-memory targets per run. To test workloads individually, set `BENCH_WORKLOAD` to `ordinary` or `mixed`, and use `BENCH_WRITE_LIMITS` for the desired limits. Keep the fixture outside Git and do not print or upload it.

To replay an established database catch-up, set `BENCH_SCENARIO` to `established-catchup`, `established-live`, `established-reconnect`, or `established-interrupted`, and set `BENCH_WRITE_LIMITS` to a single limit such as `4`. Optional `BENCH_BATCH_SIZE` and `BENCH_BATCHES_LIMIT` values change changes-feed row buffering; the fixture's 175 revisions still arrive in one row.

## Fresh desktop and tablet staging runbook

Use a staging database copied with revision history intact, including the credits conflict group. Point the client only at the staging CouchDB endpoint and sign in with a staging test account. Do not run PouchDB replication against production; its checkpoints are writes.

### Desktop

1. Use a dedicated Windows user profile or fresh desktop test installation with no local WorshipSync edits. In PowerShell, from `client`, point the local Electron app to the staging endpoint and launch it:

   ```powershell
   $env:VITE_COUCHDB_HOST = "<staging CouchDB base URL>"
   npm.cmd run electron
   ```

2. Open DevTools (`Ctrl+Shift+I`), select Console, and enable detailed full-startup diagnostics before the fresh startup:

   ```js
   sessionStorage.setItem("worshipsync.startup-diagnostics.mode", "normal");
   location.reload();
   ```

3. Sign into the staging test account, wait for content and Bible sync plus application startup to finish, then export the snapshot:

   ```js
   copy(JSON.stringify(window.__worshipSyncStartupDiagnostics.snapshot(), null, 2));
   ```

   Check `recentEvents` for the `startup` / `application.ready` event, `activeReplications` for both databases settling to zero, and `expensiveReplicationBatches` for successful checkpoint outcomes. Record `heap.peakUsedMb`, browser/build, fixture state, and wall-clock duration. The five-second samples are approximate and may miss short peaks.

4. Repeat once with a separate fresh profile to confirm the result. If full startup fails before you can isolate the content pull, use a third fresh profile with `replication-only`, which skips Bible, cache hydration, and live sync. Return the test profile to regular behavior with `sessionStorage.setItem("worshipsync.startup-diagnostics.mode", "off"); location.reload();`.

### Low-end Android tablet

After the desktop staging run passes, deploy the same commit to the staging app. On the tablet, use a dedicated staging test account and a fresh app/browser profile with no unsynced local edits. Confirm the staging endpoint before signing in. Run a fresh sync and leave WorshipSync in the foreground until content and Bible synchronization finish; repeat after a cold app restart to check warm-start stability.

For a Chrome-based staging app, connect the tablet to a desktop with USB debugging enabled and open `chrome://inspect/#devices`. Inspect the staging tab, run the same `normal` session-storage command in its Console, and export the startup snapshot from the inspected tab. For an installed app with no inspectable Chrome tab, record Android app version, available device memory, completion/crash status, and Android system memory/ANR logs; enable the diagnostic mode through that app's WebView DevTools if available.

Pass criteria: both fresh syncs complete without the process being killed or restarted; the initial content pull and Bible sync settle; the credits document's incoming leaf revisions are written in groups of at most four and preserve all 175 fixture leaves; the subsequent warm startup does not rewrite those completed leaves. A tablet crash, incomplete sync, lost revision, or write failure is a fail. Keep detailed snapshot exports local because contributor document IDs are included.

### Existing-device catch-up rehearsal

Use a staging account and the same client profile/IndexedDB that already contains the established conflict document and at least one legitimate local edit. Keep the client pointed only at staging. Update the installed app in place; do not clear the site data, reinstall the PWA, recreate the local database, or reset checkpoints. Enable `normal` diagnostics before reconnecting. Confirm that the toolbar shows `Syncing` during content reconciliation, the expensive batch snapshot reports a successful checkpoint with a maximum of four revisions per bounded write, the offline edit remains, and no resolved branch appears as a live conflict. Close and reopen the app against the same profile; the warm pull should not repeat the completed reconciliation. Repeat with a manual pull and after an interrupted disposable staging run. Save the local diagnostics snapshot and browser/device memory and timing details.

After staging passes, use one approved affected existing production device for the first release validation. Update in place with its local database and unsynchronized changes preserved, allow the device to remain foregrounded until content replication settles, then verify the same revision, winner, local-edit, and warm-restart conditions. Record memory, duration, crash/restart status, and diagnostic checkpoint outcomes. Expand rollout only after this validation passes; never use the production database for synthetic benchmark writes.

## Remaining acceptance work

The fixture replay is isolated and does not include the full desktop application, its Bible pull, application cache, or other startup consumers. The mixed fixture also remained above the target. The desktop and Android staging runbook above remains to be completed; tablet completion without crashing is still the acceptance criterion.
