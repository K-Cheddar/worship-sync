# WorshipSync Initial Sync Performance and Reliability Hotfix

**Investigation date:** December 5, 2026  
**Production baseline:** v2.54.0, `62b8faededa750418ac3fe550a5af1e228ced784`  
**Implementation branch:** `hotfix/initial-sync-performance-reliability`, created directly at the production commit.

## 1. Executive summary

The reported moderate 28-leaf batch crosses the production bounded-write threshold in v2.54.0 even though its measured metadata complexity is only 15,339. Repeated real-browser runs show that splitting this workload into four-revision writes made it slower and used more memory. Raising the selective threshold to 50,000 returns this workload, and ordinary content, to PouchDB's native single-write path. The 175-leaf workload remains bounded and retains a large peak-memory reduction.

This confirms a performance regression mechanism for the moderate workload. It does not establish that this mechanism caused the Android six-minute stall. The iPhone events are consistent with IndexedDB failure, but the original device failure and exact read operation were not reproduced. A controlled IndexedDB abort did validate closing and reopening the same local database and resuming from its valid checkpoint without losing committed revisions.

The hotfix also cancels the revision writer before restoring its method, serializes replacement pulls behind a retired active write, detects a foreground-pending local write without pretending to abort it, and adds one bounded local-database reopen attempt. Startup distinguishes bounded local revision processing from remote content synchronization.

## 2. Historical regression analysis

The original checkout was on `in-progress` at `6c7628357f38`, which is not based on the production release. The production worktree was `master` at v2.54.0. A separate hotfix worktree was created at the exact production commit so later feature work is not included. A subsequent sibling checkout contains account, security, and mobile work; it was reviewed for relevant context but not merged into this release branch.

| Commit | Observed change relevant to startup |
| --- | --- |
| `533850d0e2ae` (Nov 20) | Baseline before the startup optimization sequence. |
| `e8c9d4c673d7` (Nov 24) | Item-cache drain/hydration and Redux selector/store optimizations; startup diagnostic mode support. |
| `5c5f2d4089a1` (Nov 27) | Continued persistence and rendering optimization, startup isolation modes, and the first browser benchmark/report. |
| `c2c321f4790e` (Nov 27) | Added selective revision-write planning, four-document bounded writes, revision diagnostics, and real Chromium fixture benchmarking. The threshold was 8,000 metadata units and at least eight leaves. |
| `46e3f89d95d5` (Nov 29) | Changed replication lifecycle, database ownership, cache and checkpoint diagnostics. |
| `62b8faed` (Dec 3) | Production v2.54.0 release marker; the relevant revision writer still used the 8,000 threshold. |

The reported 28-leaf document has complexity 15,339 and therefore selected bounded writes under v2.54.0. With 74 ordinary documents, the wrapper performs the ordinary write and then starts separate four-revision writes for the conflict-heavy document. Other startup work (Bible replication, item-cache hydration/drain, Redux changes, and Song V2 reads) remains concurrent in the normal plan. The existing initial content settings (`150 x 15`), Bible settings (`1000 x 25`), live settings, and HTTP 413 recovery were preserved.

The selective writer is the only measured regression boundary established in this investigation. No evidence identifies the server, authentication, item-cache drain, Song V2 projection, or replication batch sizes as the cause of the reported Android delay. Full concurrent church startup was not benchmarked here.

## 3. Confirmed root causes and supporting evidence

### Confirmed

- The 28-leaf/15,339-complexity shape is unnecessarily split by the production 8,000 threshold.
- In the provided replication metrics, the ordinary 74-document write took about 46 ms (`16,799,776 ms` total write time minus the `16,799,730 ms` maximum transaction). The next bounded four-revision transaction accounts for the reported approximately 4 h 40 min elapsed failure. This elapsed duration is not evidence of 4 h 40 min of active CPU time.
- In PouchDB Browser 9.0.0, the IDB abort/timeout helper wraps IndexedDB errors as PouchDB's `indexed_db_went_bad` error and carries the browser error name/message. The installed `idbAllDocs()` implementation also calls `seqStore.index('_doc_id_rev')` after opening a transaction; a transaction-state exception at that call is consistent with the Sentry `InvalidStateError`. This makes the observed two-error sequence plausible, but does not prove which operation caused the production exception.
- `replication.cancel()` stops replication activity; it is not an abort handle for an already-entered IndexedDB transaction. Pouch checkpoints follow completed batches, so interrupted writes without a checkpoint can be replayed. Successfully committed revisions are idempotently reused on resume.

The adapter details above were checked against the installed `pouchdb-browser@9.0.0` bundle. [PouchDB's replication API](https://pouchdb.com/api.html) documents cancellation on the replication handler, and the [IndexedDB transaction lifecycle](https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction) explains why an inactive transaction rejects later requests.

### Not confirmed

- The Android 6:23 startup stall was not reproduced on the phone or a full application dataset. We cannot attribute it to IDB, metadata work, the bounded writer, or concurrent startup activity with the available evidence.
- The original iPhone sequence was not reproduced on physical iOS. The benchmark's injected abort is a controlled local write failure, not proof that it matches the reported `UnknownError` or the uncaught `InvalidStateError`.
- The global `InvalidStateError` may be emitted outside the replication error path. Automatic recovery can act when PouchDB surfaces a classified failure to the pull or local write callback; an unrelated uncaught browser exception alone cannot be safely recovered by this handler.

## 4. Remaining hypotheses and limitations

The moderate-workload measurements support repeated revision-tree processing and serialization as overhead of splitting one complex document across transactions. The fixture's safe JSON stringify time was approximately 11.8 seconds in both native and four-document-limit extreme runs; bounded processing also parsed metadata between writes. Transaction elapsed time includes waiting and browser scheduling, not just storage CPU. This does not prove that repeated serialization caused the mobile stall.

The browser-abort test did not reproduce iOS WebKit's storage engine behavior. Chromium is the only Playwright browser installed here; WebKit is unavailable. No physical phone/tablet, full church startup, temporary network loss, auth-refresh failure, or browser-suspension performance run was available in this environment.

## 5. Reproduction results

The existing `scripts/experiments/credits-replication.mjs` harness was extended and used with real Chromium, PouchDB Browser, and IndexedDB. It compares native writes with bounded limits 4, 8, and 16. The test database is isolated and uses a local fixture endpoint. No fixture IDs or document bodies are included in this report or committed to the repository.

| Workload | Result |
| --- | --- |
| Ordinary content | 150 unique documents, five revision-history entries each; native and selected limit-4 both use one transaction. |
| Moderate conflict batch | 75 unique documents, 102 incoming leaves, 28-leaf document with depth up to 1,000, total complexity 15,339, plus 74 ordinary documents. |
| Extreme credits fixture | Supplied 175-leaf fixture, history depth about 1,000, measured metadata complexity 146,986. Verified every body, revision ID, ancestry, and winner. |
| Interrupted then resumed | Injected a failure after the first committed transaction; three runs resumed with the already committed four revisions reused, then verified all 175 leaves and the winning revision. |
| Aborted IndexedDB transaction | Aborted the second target write transaction, closed and reopened the same database name, and resumed. The earlier durable commit remained readable and all 175 revisions verified. One controlled run. |

Warm runs wrote zero revisions and kept the final sequence unchanged. The abort harness captured the rejected replication as a generic `Error` with an empty message, so it validates the recovery mechanics only, not the production Sentry error identity.

The full church startup workload (including live app cache processing, Bible, Song V2, and route readiness) was not run. Fixture timing is not a substitute for time-to-usable-app measurement.

## 6. Comparative benchmark results

Values below are desktop Chromium measurements. Repeated figures are medians of three runs with ranges where available. Memory is reported as sampled peak heap; it is not total process or device memory.

### Ordinary and moderate workloads

| Workload and policy | Duration | Peak heap | Target write transactions | Notes |
| --- | ---: | ---: | ---: | --- |
| 150 ordinary docs, native | 39.1 ms median (37.0–46.8) | 5.62 MiB | 1 | No long tasks observed. |
| 150 ordinary docs, wrapper installed (limit 4) | 42.9 ms median (37.3–43.8) | 5.71 MiB | 1 | About 9.7% above native in this short, noisy workload; within the provisional 10% target. |
| 28-leaf batch, native | 129.7 ms median (122.6–171.8) | 15.64 MiB | 1 | Before threshold change. |
| 28-leaf batch, old 8,000 cutoff / limit 4 | 176.8 ms median (173.8–196.8) | 26.04 MiB | 8 total | About 36% slower and 67% higher peak heap than native. Seven four-revision writes plus one ordinary write. |
| 28-leaf batch, 50,000 cutoff / limit 4 selected | 126.0 ms median (123.9–127.8) | 14.67 MiB | 1 | The workload now takes PouchDB's native path; native comparison in this run was 131.1 ms median. |

The 50,000 cutoff sits above the 40,000-complexity exploratory workload, where limit 4 was 22% slower and 23% higher peak heap than native, and below the 80,000-complexity workload, where limit 4 was 4.6% slower and 15% lower peak heap. Those 40,000/80,000 figures are single exploratory runs, not acceptance measurements.

### Extreme 175-leaf fixture

| Policy | Duration | Peak heap | Transactions | Maximum transaction elapsed | Long tasks (count / total / max) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native | 23.179 s (23.037–23.480) | 1,151.65 MiB (1,112.2–1,155.8) | 1 | One long transaction | 168 / 20.476 s / 215 ms |
| Limit 4 | 25.363 s (25.055–25.648) | 409.5 MiB (380.1–427.35) | 44 | 1.696 s | 172 / 21.508 s / 267 ms |
| Limit 8 | 26.219 s (25.825–26.655) | 378.84 MiB (371.1–383.3) | 22 | 3.538 s | 168 / 22.114 s / 283 ms |
| Limit 16 | 25.668 s (25.286–26.455) | 593.21 MiB (538.97–671.42) | 11 | 6.827 s | 169 / 21.363 s / 280 ms |

Limit 4 reduced sampled peak heap by about 64% versus native, at about 9.4% more elapsed time. Limit 8 reduced it about 67%, and limit 16 about 49%. Long-task count and total duration remained similar; bounded writes primarily improve peak memory, not main-thread scheduling. All four modes passed revision-tree/body verification. The selected limit remains 4 to retain the strongest measured memory protection.

The previous benchmark report's native/limit-4 results were 22.12 s/24.45 s and 1,117.8/427.3 MiB. The new run is close in direction and magnitude, but browser-run variability means these are not a full-app or device guarantee.

## 7. Memory and throughput trade-offs

The measured benefit is selective: ordinary and moderate batches avoid transaction splitting, while the 175-leaf graph remains split into four-revision writes. This retains the large memory reduction where it is useful without paying that transaction overhead for the 28-leaf case. Limits 8 and 16 did not provide a better balance: they used more memory than limit 4 and had similar or longer elapsed time.

The wrapper still summarizes incoming revision metadata before choosing a path. Ordinary workload measurements put that overhead near the 10% provisional boundary in a short 150-document test. Longer production-like ordinary startup measurements are required before calling the overall startup target achieved.

## 8. Replication lifecycle findings

In v2.54.0, cancellation restored `bulkDocs` without calling the wrapper's `cancel()`. A currently executing wrapper could therefore continue its bounded loop after the replication had been retired. The hotfix now cancels first, allows the entered IDB write to settle against the database instance it started with, and checks cancellation before each following transaction.

Replacement initial pulls wait up to 120 seconds of foreground time for a retired writer. A timeout is treated as “still pending,” never as an abort. The replacement pull does not start while that old writer is pending. Teardown also stays finite: after the same foreground wait it avoids flushing or destroying the database while the write is still active, and defers existing logout cleanup until the old writer settles. If a newer session has already opened a handle with the same database name, deferred cleanup skips destruction rather than deleting the replacement's database. That rare edge can leave logout cleanup incomplete and needs explicit same-church account-switch validation. Wrapper restoration skips already-restored predecessors so an older wrapper cannot replace a newer one.

Focused provider tests cover cancellation between transactions, cancellation during an outstanding write, account/church replacement, deferred database teardown, stale checkpoint isolation, and resumed local writes. A transaction that remains unresolved indefinitely cannot be forcibly repaired in JavaScript; the UI reports the pending write and asks for a reload, which is the safe terminal action available without risking overlapping writes.

## 9. IndexedDB failure and recovery findings

The new recovery path distinguishes recognized local IndexedDB failures (`indexed_db_went_bad`, status-500 `UnknownError`, `InvalidStateError`, and `TransactionInactiveError`) from network and authentication failures. If the replication surfaces one, it retires the pull, prevents further bounded writes, waits for the active write to settle, closes the old Pouch handle, waits one second, and opens the same local database name. It does not destroy the database. Pouch resumes using its existing valid checkpoint; readiness still requires successful completion.

There is one automatic reopen attempt per database session. A repeated storage error, failed reopen, or still-pending transaction produces a clear terminal status and reload/support instructions. A foreground-only two-minute per-write monitor reports a local write that never settles, cancels further replication work, and does not race a replacement transaction. Its timer pauses while the document is hidden.

The browser abort/resume fixture confirmed that committed partial revisions remain readable and are reused after reopen. It did not reproduce the exact iPhone exception, nor does an emitted-error handler catch a browser-level exception that bypasses PouchDB's replication callbacks. Those are remaining limits.

## 10. Authentication and database reuse findings

Normal reload/restart can reuse the church content database and its checkpoints. Explicit logout already destroys content and Bible databases in both the November 20 baseline and v2.54.0; normal teardown still does this. The unresolved-write edge described above may skip deferred destruction if a new owner has opened the same database name, to avoid deleting the replacement's database. Session identity continues to include church, user, and broadcast-database identity, and stale callbacks remain guarded by the current session.

The hotfix does not retain private church data across explicit logout or permission changes and does not remove existing database destruction. It also does not claim to eliminate every full pull after authentication recovery; that behavior needs staging validation across session expiry, refresh failure, account switch, church switch, shared workstation, and permission revocation.

## 11. Implemented changes and rationale

- Raise the selective bounded-write complexity threshold from 8,000 to 50,000, based on the moderate regression and 40,000/80,000 exploratory comparison. Keep the eight-leaf minimum and four-revision write limit.
- Preserve current content, Bible, live replication, and HTTP 413 settings.
- Make the writer's selection threshold injectable only for unit tests of chunk mechanics; production uses the exported 50,000 default.
- Cancel retired writer wrappers before restoration; track in-flight operations, expose an idle wait, and preserve correct nested-wrapper unwind behavior.
- Add finite foreground waits and a safe pending-write failure state. No timeout calls `Promise.race`, aborts IDB, or starts a parallel write.
- Add one local IDB recovery attempt with a one-second backoff and same-name reopen; keep all existing local documents and checkpoints.
- Report bounded local processing and recovery as distinct startup stages without showing a misleading 99% number during the bounded transaction.
- Extend the existing Chromium benchmark with abort/reopen/resume coverage; no second diagnostics system was added.

## 12. Automated regression and build results

The complete server suite passed: **1,499 passed, 89 skipped, 0 failed** (1,588 tests across 114 files). The complete client run finished with **10,210 passed, 28 failed, and 3 skipped**; all 28 failures were in `outlineSwitch.integration.test.tsx` after one test exceeded its 20-second timeout. That file passed alone (**31/31**, 166.8 seconds), and the hotfix-focused suites passed again (**61/61**). The isolated pass suggests a resource-sensitive timeout, but the complete client run remains a failed verification result. TypeScript and the complete zero-warning lint check passed. Final web and Electron Vite production builds passed; they emitted the existing dynamic-import and large-chunk warnings. The Windows Electron package passed with `--publish never` and produced `WorshipSync-Setup-2.54.0.exe` locally. No Sentry upload token was present, and no source maps were uploaded.

## 13. Before-and-after startup performance

No full application startup before/after measurement was available. The benchmark reports replication fixture completion, heap, transactions, serialization, and long tasks. It does not include actual item-cache hydration, Bible availability, Song V2 initialization, route-specific readiness, or time until a controller can be used.

On measured fixtures, the moderate path moved from 176.8 ms/26.04 MiB with the old cutoff to 126.0 ms/14.67 MiB with the new cutoff, and returned from eight write transactions to one. Extreme-fixture protection remains: limit 4 used 409.5 MiB instead of native's 1,151.65 MiB. Warm fixture runs wrote no revisions. These figures do not establish warm-start or full-startup performance on mobile.

## 14. Remaining production risks

- Android's long pending startup and iPhone's exact iOS storage failure need reproduction on their physical devices.
- The full church workload and concurrent startup scheduling have not been measured end to end.
- Desktop Chromium results do not prove T65 memory safety or iPhone WebKit recovery.
- If a local IDB error escapes PouchDB's replication callback, this targeted recovery path cannot safely intercept it.
- A permanently pending browser storage operation cannot be aborted from the web page; recovery requires the user to reload or restart the application after the app has stopped starting new writes.
- Explicit logout normally requires a fresh content pull by existing policy; the rare unresolved-write/same-name replacement edge needs security review because safe deferred destruction is skipped.

## 15. Physical-device validation plan

Use a staging candidate and dedicated test accounts/profiles. Do not clear an operator's current database. For true fresh sync, use an isolated browser profile, dedicated workstation, or test church. Capture the application version, browser/OS, startup timestamps, content/Bible readiness, connection retries, and any terminal message.

For each of Android phone, T65 tablet, iPhone, desktop Chromium, and Windows Electron:

1. Run a fresh initial sync and keep the app foregrounded. Record time to content ready, Bible ready, and usable controller route separately. Exercise Presentation Controller, Aux Controller, normal content edits, and Bible search/display.
2. Reload and restart the browser/app to measure warm reuse. Then sign out/in and record that explicit logout follows the current fresh-sync policy.
3. During a dedicated test run, interrupt the network briefly and restore it. Confirm reconnection and continued live sync without duplicate content.
4. Background the app during a large sync, resume it, and verify progress continues. Do not infer a failure solely from wall-clock time while it is backgrounded.
5. If startup stalls or storage recovery appears, leave the app open long enough to capture the current stage and any retry/failure message before reloading.

To enable normal-mode diagnostics from the browser console, run `window.__worshipSyncStartupDiagnostics?.setMode("normal")`; it stores the mode in `sessionStorage` and reloads. After the run, copy `JSON.stringify(window.__worshipSyncStartupDiagnostics?.snapshot(), null, 2)` from the console. Set mode back to `off` with `window.__worshipSyncStartupDiagnostics?.setMode("off")`. The isolation modes are `content-only`, `replication-only`, `bible-only`, `sequential`, and `skip-databases`; use these only when comparing a staging run. Review captures before sharing and remove any sensitive content or identifiers.

Desktop Chromium and Windows Electron can verify desktop IndexedDB and app behavior, but desktop WebKit is not a substitute for physical iPhone testing. Record failures with the sanitized diagnostics snapshot, not document bodies, credentials, raw private IDs, or church content.

## 16. Release recommendation and status

**Recommendation:** proceed to staging validation only. Do not mark this release production-ready until the full client suite passes without timeout, the physical Android, T65, and iPhone checks pass, the same-name account-switch teardown edge is validated, and a representative full-church startup is measured. The code is isolated on a production-based branch; the logout behavior exception during an unresolved same-name database writer needs specific security review.

| Area | Status |
| --- | --- |
| Regression root cause | **Confirmed for unnecessary bounding of the 28-leaf workload; Android stall cause unconfirmed.** |
| Performance improvement | **Measured on browser fixtures; full startup and device target not yet confirmed.** |
| Replication lifecycle correctness | **Targeted fixes and tests pass; same-name teardown edge and device behavior need staging validation.** |
| IndexedDB recovery | **Controlled abort/reopen/resume works; exact iOS failure path remains unconfirmed.** |
| Automated verification | **Server, focused client, isolated flaky file, TypeScript, lint, production builds, and Windows package pass; full client invocation failed on one timed-out suite.** |
| Physical-device acceptance | **Not run.** |
| Production readiness | **Incomplete; staging-only recommendation.** |
