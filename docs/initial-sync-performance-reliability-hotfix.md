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

After the final lifecycle corrections, the three-run Chromium replay repeated the ordinary, moderate, and exact 175-leaf cases. The interrupted/resume and IndexedDB-abort/reopen/resume cases also passed three runs each. Exact medians, ranges, and the throughput trade-off are recorded in Section 6. These runs validate the local replication fixture, not complete application startup.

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

Limit 4 reduced sampled peak heap by about 64% versus native, at about 9.4% more elapsed time. Limit 8 reduced it about 67%, and limit 16 about 49%. Long-task count and total duration remained similar; bounded writes primarily improve peak memory, not main-thread scheduling. All four modes passed revision-tree/body verification. Limit 8 had the lowest sampled peak in this run. Limit 4 remains selected because it completed faster overall and limits individual writes to four; this policy does not claim the lowest measured peak heap.

The previous benchmark report's native/limit-4 results were 22.12 s/24.45 s and 1,117.8/427.3 MiB. The new run is close in direction and magnitude, but browser-run variability means these are not a full-app or device guarantee.

### Repeated verification after final lifecycle corrections (December 6)

Each strategy ran three times in fresh Chromium processes against synthetic ordinary/moderate fixtures or the saved, sanitized 175-leaf local export. All runs used IndexedDB, verified every source leaf body and complete revision path, compared the winning revisions, and confirmed zero writes on the warm pull. Bracketed values are min–max across the three runs.

| Workload and policy | Duration median [range] | Peak heap median [range] | Target write transactions | Result |
| --- | ---: | ---: | ---: | --- |
| 150 ordinary docs, native | 51.1 ms [40.0–73.1] | 5.62 MiB [5.61–5.99] | 1 | All 150 revisions verified; warm writes 0. |
| 150 ordinary docs, selective writer installed (limit 4) | 43.4 ms [37.6–45.8] | 5.73 MiB [5.71–5.74] | 1 | No bounded writes; all revisions verified; warm writes 0. |
| 28-leaf/15,339-complexity mixed workload, native | 149.9 ms [142.9–166.0] | 16.03 MiB [14.19–17.13] | 1 | The single write contained all 102 incoming revisions. |
| Same moderate workload, selective writer installed at the 50,000 cutoff | 120.8 ms [118.1–127.6] | 14.68 MiB [13.97–14.68] | 1 | No bounded writes; all 102 revisions verified; warm writes 0. |
| Exact 175-leaf fixture, native | 24.459 s [23.904–26.543] | 1,148.10 MiB [1,135.07–1,155.64] | 1 | All 175 revisions verified; warm writes 0. |
| Exact 175-leaf fixture, limit 4 | 30.332 s [27.702–34.223] | 313.42 MiB [312.46–368.21] | 44 | All 175 revisions verified; warm writes 0. |
| Exact fixture, interrupted then resumed at limit 4 | 25.547 s [24.473–25.664] | 354.48 MiB [327.39–392.82] | 44 | Injected failure and resume; all revisions verified; warm writes 0. |
| Exact fixture, injected IndexedDB abort/reopen/resume at limit 4 | 24.781 s [23.774–25.315] | 430.60 MiB [392.66–432.40] | 45 | Rejected transaction, committed data reused after reopen, all revisions verified, warm writes 0. |

The 28-leaf workload remained on the native single-write path, and the 175-leaf fixture remained bounded to four revisions per transaction. In these final runs, ordinary and moderate workloads showed no measured duration regression from installing the selective writer. On the exact extreme fixture, the final limit-4 median was 24% slower than the native median while sampling 73% less peak heap; its duration also exceeded the earlier limit-4 median of 25.363 seconds. The timing is materially different from that earlier run and should be rechecked under controlled staging hardware before making a throughput claim. The memory reduction and correctness checks held across all three runs; the 175-leaf timing is not claimed to have remained unchanged.

To isolate the final lifecycle edits from run variability, the same harness and fixture were also run three times with the checked-out pre-follow-up writer from commit `17798ff254b70a8589155db1422e96ec4f885ee5`. Its limit-4 median was **26.621 s [25.941–28.871]**, compared with **30.332 s [27.702–34.223]** for the final writer. The ranges overlap, and this small sample does not establish that the lifecycle edits caused a slowdown. The final writer sampled less peak heap (**313.42 MiB [312.46–368.21]**) than the pre-follow-up replay (**383.99 MiB [318.21–384.15]**); heap sampling and timing both vary across fresh Chromium processes. The broader staging run should repeat this comparison on fixed hardware.

## 7. Memory and throughput trade-offs

The measured benefit is selective: ordinary and moderate batches avoid transaction splitting, while the 175-leaf graph remains split into four-revision writes. This retains the large memory reduction where it is useful without paying that transaction overhead for the 28-leaf case. Limit 8 sampled a lower peak than limit 4 in the extreme fixture, while limit 4 completed sooner and used shorter individual transactions. Limit 16 used more memory than limit 4 and had similar elapsed time.

The wrapper still summarizes incoming revision metadata before choosing a path. Ordinary workload measurements put that overhead near the 10% provisional boundary in a short 150-document test. Longer production-like ordinary startup measurements are required before calling the overall startup target achieved.

## 8. Replication lifecycle findings

In v2.54.0, cancellation restored `bulkDocs` without calling the wrapper's `cancel()`. A currently executing wrapper could therefore continue its bounded loop after the replication had been retired. The hotfix now cancels first, allows the entered IDB write to settle against the database instance it started with, and checks cancellation before each following transaction.

Replacement initial pulls wait up to 120 seconds of foreground time for a retired writer. A timeout is treated as “still pending,” never as an abort. The replacement pull does not start while that old writer is pending. Teardown records a persistent cleanup barrier before asynchronous cancellation, cache flushing, or destruction. Each open tab holds a shared Web Lock for its local database; cleanup releases its lease only after replication is cancelled and the writer/cache state is settled, then requires an exclusive lock before destroying the database. A new owner cannot adopt a database while its cleanup barrier is pending. If the browser cannot coordinate locks, cleanup stays fail-closed and local data is preserved. Wrapper restoration skips already-restored predecessors so an older wrapper cannot replace a newer one.

Focused provider tests cover cancellation between transactions, cancellation during an outstanding write, account/church replacement, deferred database teardown, stale checkpoint isolation, and resumed local writes. A transaction that remains unresolved indefinitely cannot be forcibly repaired in JavaScript; the UI reports the pending write and asks for a reload, which is the safe terminal action available without risking overlapping writes.

## 9. IndexedDB failure and recovery findings

The new recovery path distinguishes recognized local IndexedDB failures (`indexed_db_went_bad`, status-500 `UnknownError`, `InvalidStateError`, and `TransactionInactiveError`) from network and authentication failures. It handles classified errors from terminal replication errors and `paused(error)`, including an IndexedDB error associated with the just-failed local write when PouchDB later pauses without an error payload. It retires the pull, prevents further bounded writes, waits for the active write to settle, closes the old Pouch handles, waits one second, reopens the same local database name, and verifies the reopened handle with `info()`. It does not destroy the database. Pouch resumes from its existing valid checkpoint; startup readiness also requires the local verified-checkpoint write to succeed.

There is one automatic reopen attempt per database session. A repeated storage error, failed close/open/verification, failed checkpoint write, or still-pending transaction produces a clear terminal status and reload/support instructions. The app removes the affected database from the active controller state while preserving the underlying local database, checkpoint, and write lease. A foreground-only two-minute per-write monitor reports a local write that never settles and does not race a replacement transaction. Its timer pauses while the document is hidden; a late transaction settlement does not grant readiness automatically.

The browser abort/resume fixture confirmed that committed partial revisions remain readable and are reused after reopen. It did not reproduce the exact iPhone exception, nor does an emitted-error handler catch a browser-level exception that bypasses PouchDB's replication callbacks. Those are remaining limits.

## 10. Authentication and database reuse findings

Normal reload/restart can reuse the church content database and its checkpoints. Explicit logout and session/permission changes still destroy the affected private content and Bible databases after their owner releases them and the exclusive lock is acquired. If a prior owner cannot confirm a safe flush, cleanup remains pending and the next owner receives an actionable fail-closed startup state. Session identity includes church, user, broadcast-database, session kind, device/operator, access, role, and permission state; stale recovery callbacks cannot adopt a reopened handle after an owner change.

The hotfix does not retain private church data across explicit logout or permission changes and does not remove existing database destruction. It also does not claim to eliminate every full pull after authentication recovery; that behavior needs staging validation across session expiry, refresh failure, account switch, church switch, shared workstation, and permission revocation.

## 11. Implemented changes and rationale

- Raise the selective bounded-write complexity threshold from 8,000 to 50,000, based on the moderate regression and 40,000/80,000 exploratory comparison. Keep the eight-leaf minimum and four-revision write limit.
- Preserve current content, Bible, live replication, and HTTP 413 settings.
- Make the writer's selection threshold injectable only for unit tests of chunk mechanics; production uses the exported 50,000 default.
- Cancel retired writer wrappers before restoration; track in-flight operations, expose an idle wait, and preserve correct nested-wrapper unwind behavior.
- Add finite foreground waits and a safe pending-write failure state. No timeout calls `Promise.race`, aborts IDB, or starts a parallel write.
- Add one local IDB recovery attempt with a one-second backoff and same-name reopen; keep all existing local documents and checkpoints.
- Add persistent per-database cleanup barriers and shared/exclusive browser locks so logout, account, permission, and cross-tab transitions cannot delete a database another tab still owns.
- Require bounded completion for remote/local close, reopen verification, checkpoint writing, and item-cache drain before readiness; keep the affected database unavailable after a terminal local-storage failure.
- Report bounded local processing and recovery as distinct startup stages without showing a misleading 99% number during the bounded transaction.
- Extend the existing Chromium benchmark with abort/reopen/resume coverage; no second diagnostics system was added.

## 12. Automated regression and build results

The earlier follow-up verification snapshot passed the complete server suite (**1,499 passed, 89 skipped, 0 failed**, 1,588 tests across 114 files) and the four-worker client suite (**848 suites passed, 1 skipped; 10,267 passed, 2 skipped, 0 failed**). Its focused provider, ownership, and transaction suites passed **79/79**. A prior client run had one preferences-projection convergence failure; that file passed alone (**14/14**) and the subsequent full run did not reproduce it. TypeScript, zero-warning client lint, web/Heroku/Electron Vite builds, and a local Windows installer build passed. The earlier combined `electron:build:win` command failed on a redundant second Vite config-resolution attempt, while direct electron-builder packaging succeeded. Section 18 records the later verification run after saved-content UI coverage was added. No Sentry upload token was present, and no source maps were uploaded.

## 13. Before-and-after startup performance

No full application startup before/after measurement was available. The benchmark reports replication fixture completion, heap, transactions, serialization, and long tasks. It does not include actual item-cache hydration, Bible availability, Song V2 initialization, route-specific readiness, or time until a controller can be used.

On measured fixtures, the moderate path moved from 176.8 ms/26.04 MiB with the old cutoff to 126.0 ms/14.67 MiB with the new cutoff, and returned from eight write transactions to one. Extreme-fixture protection remains: limit 4 used 409.5 MiB instead of native's 1,151.65 MiB. Warm fixture runs wrote no revisions. These figures do not establish warm-start or full-startup performance on mobile.

## 14. Remaining production risks

- Android's long pending startup and iPhone's exact iOS storage failure need reproduction on their physical devices.
- The full church workload and concurrent startup scheduling have not been measured end to end.
- Desktop Chromium results do not prove T65 memory safety or iPhone WebKit recovery.
- If a local IDB error escapes PouchDB's replication callback, this targeted recovery path cannot safely intercept it.
- A permanently pending browser storage operation cannot be aborted from the web page; recovery requires the user to reload or restart the application after the app has stopped starting new writes.
- Explicit logout normally requires a fresh content pull by existing policy. Device validation must confirm that deferred cleanup barriers and Web Locks behave as expected on iOS WebKit, Android Chromium, and the packaged Electron runtime.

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

**Recommendation:** proceed to staging validation only. Do not mark this release production-ready until the physical Android, T65, and iPhone checks pass, Web Lock cleanup is confirmed in the target browser/app versions, and a representative full-church startup is measured. The code is isolated on a production-based branch. The full client and server suites pass in this follow-up run.

| Area | Status |
| --- | --- |
| Database ownership and security | **Ownership barriers and cross-tab lock behavior pass focused tests; browser-specific lock behavior remains for staging.** |
| Replication lifecycle correctness | **Focused lifecycle regressions and the full client suite pass; target-browser behavior remains for staging.** |
| IndexedDB recovery | **Injected abort/reopen/resume passes three runs; exact iPhone failure remains unconfirmed.** |
| Stall detection | **Transaction-specific foreground watchdog tests pass; physical suspension behavior remains unverified.** |
| Performance regression protection | **Ordinary and 28-leaf fixtures retain one-write behavior. The final extreme limit-4 run retains the memory reduction. A same-harness comparison to the pre-follow-up writer measured 26.621 s [25.941–28.871] versus 30.332 s [27.702–34.223] after corrections; the ranges overlap, so the added lifecycle cost is inconclusive and needs staging confirmation.** |
| Complete automated verification | **Client/server suites, focused suites, type check, strict lint, web/Heroku/Electron Vite builds, and Windows installer artifact pass. The combined Windows script's redundant Vite step failed on access denial; direct packaging succeeded.** |
| Staging readiness | **Candidate is built; validate the extreme-fixture timing and cross-tab cleanup in staging before broader staging acceptance.** |
| Physical-device acceptance | **Not run. Android, T65, and iPhone remain required before production.** |
| Production readiness | **Incomplete; staging-only recommendation.** |

## 17. Final reliability and security follow-up (December 6, 2026)

The final pass closes the same-name ownership gap that was previously left as a staging follow-up. Session identity now includes account, church, workstation/device, access, role, and permissions. Before teardown yields, it writes a durable per-database cleanup barrier and retires content/Bible references and Redux cache state. Each open tab holds a shared Web Lock; teardown waits for replication cancellation, remote-client close, active revision writes, and the item-cache flush before marking cleanup ready. It releases its shared lease and requires an exclusive lock before destroying the exact database. A new owner cannot open the database while an earlier barrier is unresolved. Browsers without Web Locks fail closed and retain the local database.

Local IndexedDB recovery now routes classified errors from both `error` and `paused(error)` through one per-replication recovery attempt. It also handles PouchDB's pause-without-payload case when the immediately preceding local write established the failure class. Recovery cancels the retired pull, closes remote/local handles, waits for the affected write, backs off, reopens the same database, and verifies it before adoption. A second error, rejected/late close, failed `info()` verification, failed verified-checkpoint write, or failed item-cache drain leaves local data in place and removes the database from active controller state. A late transaction or recovery completion cannot grant readiness after the owner changes. The transaction watchdog reports only a single unresolved foreground transaction; time spent hidden does not count, and it never aborts or overlaps the underlying write.

New focused regressions exercise tokenized cleanup barriers, shared/exclusive browser locks, fail-closed unsupported-lock behavior, transaction deadlines and visibility handling, error/pause recovery, local/remote close failures, non-settling close and verification stages, checkpoint persistence, stale recovery completion including provider unmount, permission change, same/different-account transitions, different-church sign-in, reload with pending cleanup, pending-write logout, and data preservation. At this earlier checkpoint, the focused set passed **79/79** and the four-worker client suite passed **10,267 tests**; section 18 contains the later totals. The server suite passed **1,499 tests**. TypeScript and zero-warning lint passed. The default web build, Heroku-mode web build, and Electron Vite build passed. The Windows installer was produced with `--publish never`. The scripted `electron:build:win` invocation failed on its second Vite config-resolution attempt (`Cannot read directory "../../../..": Access is denied`); video-tool preparation had completed, and direct packaging succeeded using the fresh Electron bundle. The later direct packaging attempt and its final artifact are recorded in section 18.

The final repeated benchmark retained native single-write behavior for ordinary and 28-leaf workloads and bounded the 175-leaf workload, verifying all revision bodies, IDs, ancestry, winners, interruption resume, and warm zero-write behavior. The current limit-4 extreme result sampled a lower peak than native, with a longer duration. Compared with the same-harness pre-follow-up writer replay, the duration ranges overlap, so these runs do not establish a lifecycle-induced slowdown; controlled staging timing remains necessary. Historical limit-8 results are retained accurately: limit 8 sampled lower peak heap than limit 4 in the prior matrix, while limit 4 remained selected for prior validation, shorter transactions, and slightly better prior completion time. The 50,000 threshold, eight-leaf minimum, four-write limit, replication settings, and data policies were unchanged.

Full church startup, physical-device behavior, exact iOS WebKit error reproduction, and validation of Web Locks on target mobile versions remain unverified. The full startup run needs a representative staging database and test account; no staging credentials or isolated full dataset were available here. No production database was accessed or mutated.

## 18. Supplied review corrections and final disposition (December 6, 2026)

### Before and after behavior

**Before:** Teardown work could be associated with mutable current state instead of the database instance and owner that started it. Cleanup records and leases could be lost or released early, stale handles could survive recovery, and a reload during pending cleanup could block every later sign-in. The fullscreen startup surface also hid an already-hydrated local workspace while the first pull was incomplete.

**After:** Each open content or Bible database is tracked by its concrete handle and authorized session owner through opening, active use, retirement, recovery/cleanup, and release. Cleanup remains fail-closed and token-scoped until accepted work settles and the exclusive destruction step completes. The exact original owner may reauthenticate to recover a cleanup interrupted before readiness; a different owner stays blocked. Once that authorized owner's local item cache is hydrated, existing content remains visible during an incomplete pull while controller editing and bootstrap creation remain disabled until the existing verification boundary is satisfied.

**Behavior intentionally unchanged:** Explicit logout and permission changes still retire private local databases under the existing policy. Normal reload can reuse an already-verified database. Content and Bible replication sizes, live replication behavior, HTTP 413 handling, PouchDB checkpoint/revision semantics, the 50,000 metadata threshold, eight-leaf minimum, and four-revision write limit are unchanged.

### Disposition of supplied findings

| Request section | Disposition | Result |
| --- | --- | --- |
| 3. Teardown scoped to concrete owner | Corrected | Cleanup deduplicates on the captured database lifecycle; unrelated owners retire independently. |
| 4. Preserve ownership after hiding a handle | Corrected | Retired handles and leases remain in the lifecycle record until finalization; they are not returned to consumers. |
| 5. Barrier persistence failure | Corrected | Storage failure keeps a per-database in-memory block and fails closed; unrelated database names remain independent. |
| 6. Atomic cleanup records and lock ordering | Corrected | Token creation/transitions converge under a per-database coordination Web Lock. Completion removes the token under the exclusive database lock without reacquiring coordination, avoiding the queued-opener deadlock. |
| 7. Lease and accepted-write settlement | Corrected | Each lifecycle holds its own lease through replication cancellation, accepted revision writes, local cache flush, and cleanup readiness; release and destruction are tied to that lifecycle. |
| 8. Abandoned cleanup | Corrected with the requested owner policy | A ready record may proceed to destruction only under exclusive ownership. A pending record requires exact-owner reauthentication followed by a one-way push whose replication result reports success, no denied rows, and no partial failures. The owner tuple includes session kind, device, and workstation operator; the server binds the CouchDB session response to that tuple. No replacement-account credentials are used. The user explicitly approved same-owner reauthentication on December 6; that approval does not cover another account or changed permissions. |
| 9. Readable saved content | Corrected | The provider exposes `savedContentAvailable` only for the current authorized, unblocked, hydrated database. Incomplete pulls use a nonblocking status strip; the controller remains inert until verified. Terminal checkpoint/cache failure keeps the local view read-only and bootstrap blocked. |
| 10. Hide old handle during recovery | Corrected | Consumer and global references are retired before closing; the captured lifecycle retains the old handle, owner, and lease until a verified replacement can be published. |
| 11. Bible lifecycle and leases | Corrected | Bible opening handles and per-lifecycle leases are tracked separately from published state. Content and Bible cleanup/failure paths remain independent when only one database is affected. |
| 12. Cleanup error ownership | Corrected | Cleanup errors are recorded against the original database/token and reported to a successor only when that successor needs the blocked database. Cleanup recovery clears only the corresponding cleanup failure. |
| 13. Shared lease timeout | Corrected | Coordination and shared lease acquisition have bounded waits and actionable errors; a timed-out request cannot adopt a late lock. |
| 14. Web Locks support | Decision documented; target-runtime testing remains | Unsupported Web Locks fail closed with recovery guidance. Browser references and the actual Chromium multi-page check are below; packaged Electron and physical mobile runtimes were not directly exercised. |
| 15. Revision replication wrappers | Corrected | Foreground write budgets use a monotonic clock; restored predecessor wrappers are skipped for new writes while entered writes settle; native unsplit non-permission error rows propagate and reach failure reporting. Replication tunables remain unchanged. |
| 16. Recovery UI | Corrected | Recovery uses “Recovering local database access”; stale percentages are suppressed outside actual sync; failure, retry, reconnect, and saved-content states remain distinct. |
| 17. Benchmark interpretation | Corrected | The §6 historic measurements are retained. The abort fixture is preflighted and only runs when it can produce the required second target transaction. The early-batch abort proves uncheckpointed replay and durable revision preservation; it does not prove continuation from an already-advanced checkpoint. That separate scenario was not implemented or claimed. |
| 18. Existing regression weaknesses | Corrected | Same/different owner reauthentication, deferred original destruction, replacement admission, late watchdog window, native write errors, and settled-versus-stalled writes have direct assertions. |
| 19. Lifecycle regression matrix | High-risk authorization and storage paths covered; physical runtime permutations remain | Provider tests cover logout, account/church/permission/operator changes, active and waiting recovery, token replacement, denied writes, timeouts, and provider unmount. The Chromium fixture now exercises real PouchDB push recovery over IndexedDB, including conflicting leaves, filtered media, and retry after a completed push. Physical background/termination cases remain staging/device work. |
| 20. Maintainability | Consolidated | One lifecycle record now associates each concrete database, owner, handle, lease, operations, and cleanup promise. This replaces competing global teardown/retired-writer/lease bookkeeping and duplicated cleanup release paths; no database framework or second ownership subsystem was added. |

### Lifecycle and security guarantees

The lifecycle registry is keyed by a concrete physical database name plus a session identity that includes church, account, database, session kind/device or workstation operator where applicable, access, role, and permissions. Each record carries its concrete PouchDB handle, owner/session key, phase, leases, accepted operations, replication state, and cleanup promise. Content and Bible have independent records and may retire independently.

Admission takes a bounded per-database coordination lock before checking the durable cleanup barrier and acquiring a shared use lease. Cleanup establishes a durable token before yielding, retires new application access promptly, then waits for its own accepted work and flushes. It marks only the same token ready after preparation succeeds. Destruction occurs under exclusive ownership and the token is removed only after destruction completes. Unsupported Web Locks or unavailable/corrupt storage leave the database blocked and preserve local data.

An abandoned pending record is not evidence that local edits were uploaded. Reauthentication for recovery must match the original tuple: church, account, database, session kind, device, workstation operator, access, role, and permissions. The `/api/getDbSession` response is bound to that tuple before the service cookie is renewed. Each recovery PouchDB request checks the live owner and lifecycle before using the browser's CouchDB cookie, and authorization retirement aborts active requests and waiting lock acquisition.

Recovery uses one-way local-to-remote replication with the existing content or Bible throughput and document selector. It does not download remote contents immediately before destroying the local database. PouchDB `revs_diff` identifies remote-missing local leaves, and its native revision insertion preserves revision IDs, bodies, ancestry, and conflicts. Recovery sets `checkpoint: false`, so an interrupted retry rescans local leaves and lets `revs_diff` skip revisions already present remotely. A cleanup becomes ready only when the one-way replication promise completes with `status: "complete"`, a valid `docs_written` count and `last_seq`, no denied event, and no errors or write failures. A permission denial, partial write, cancellation, or uncertain result keeps the durable cleanup record pending. The guarantee applies to revisions already committed to local PouchDB; application-only drafts are not claimed as preserved.

Each recovery stage has a 30-second user-facing deadline for session verification, exclusive ownership, replication, handle close, readiness persistence, and physical destruction. If a stage times out, the UI receives an actionable failure while unresolved database work retains exclusive ownership until it actually settles. The recovery path removes the previous `info()` checks because database accessibility does not prove that local revisions were uploaded. Cleanup record removal remains synchronous while exclusive ownership is held.

Normal provider unmount now uses non-destructive retirement: it stops new work, cancels subscriptions and replication, lets accepted saves settle, closes handles, and releases its lease without creating a cleanup barrier or destroying the database. React Strict Mode cleanup/replay is fenced by a mount generation. A same-owner remount can reuse saved content and PouchDB checkpoints. Logout, account or church changes, permission revocation, and workstation operator changes retain destructive security cleanup. If security cleanup already began, unmount preserves that operation and its barrier.

### Saved-content and startup behavior

`ControllerInfoProvider` marks saved content available after `startItemCacheSync` completes the local snapshot for the current authenticated/guest database owner. Authorization, cache readability, write availability, initial pull completion, verified checkpoint persistence, bootstrap eligibility, and live sync status stay separate. This value does not change `canCreateBootstrapDocuments`.

Presentation, auxiliary, overlay, and standalone credits surfaces now pass that availability to the startup UI. Before verification, the full-screen blocker is replaced with a narrow status strip and the workspace remains inert. During synchronization it keeps the real sync percentage; local processing and storage recovery have distinct messages. If the database is unusable or closing, the handle is still hidden and the existing owner/lease recovery path remains responsible for it.

### Browser compatibility evidence

The Web Locks API requires a secure context, and MDN describes it as widely available since March 2022 ([MDN Web Locks API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API)). The current Can I Use table lists Chrome 69+, Edge 79+, Firefox 96+, and Safari/iOS Safari 15.4+ as supported, with 97.25% global usage coverage in its latest snapshot ([Can I Use: Web Locks](https://caniuse.com/wf-web-locks)). Those references describe browser engines, not this application's exact device or embedded-runtime behavior.

The real-browser test `npm run test:e2e:local-database-ownership` passed in Chromium on `127.0.0.1` (a secure context). It opens two pages in one context and exercises simultaneous token registration, a held shared lease, exclusive cleanup completion while a successor waits, and successor admission. It also opens real IndexedDB PouchDB databases, pushes a saved conflicting leaf and an unsynchronized local revision to a routed CouchDB protocol fixture, confirms the media selector, and repeats checkpoint-free recovery to verify already-present revisions are skipped. The fixture verifies local conflict leaves, bodies, and ancestry; it is a focused replication test, not a full provider/app startup. Electron packaging was built, but the packaged Electron renderer was not launched to inspect `navigator.locks`. The shared source has a Capacitor surface-detection seam, but this checkout has no Capacitor runtime dependency/configuration or generated app, so Capacitor behavior is not claimed. Supported actual-device PWA/browser versions still need validation.

### Current automated verification

- Full server suite: **1,502 passed, 89 skipped, 0 failed** (1,591 tests across 115 files).
- Full client suite, four workers: **848 suites passed, 1 skipped; 10,303 passed, 2 skipped, 0 failed** (10,305 tests).
- Focused provider recovery/lifecycle suite: **66/66**; local database ownership helper suite: **11/11**; server owner-binding suite: **3/3**.
- One initial client run made concurrently with the server suite had a timing-sensitive failure in the unrelated preferences projection conflict test. That file passed alone (**14/14**), and the two subsequent full four-worker runs plus this final full run passed.
- TypeScript check passed; strict client lint passed with zero warnings.
- Real Chromium two-page ownership and real IndexedDB PouchDB recovery test passed, including conflicts, filtered media, and checkpoint-free retry.
- Production web, Heroku-mode, and Electron renderer builds passed. The web builds report mixed static/dynamic import and large-chunk warnings; there were no compile errors.
- Windows installer created at `client/dist/WorshipSync-Setup-2.54.0.exe` with `electron:build:win -- --publish never`. The Sentry upload token was absent and publishing was disabled, so no source maps or release were uploaded.
- `git diff --check` passes. Git reports only expected LF-to-CRLF working-tree conversion notices.

### Separate readiness statuses

| Acceptance area | Status |
| --- | --- |
| Abandoned-cleanup authorization fencing | **Pass in exact-owner session binding, per-request authorization checks, token/generation fencing, and provider regressions.** |
| Recovery replication correctness | **Pass for one-way push, native `revs_diff`, conflict leaves, media exclusion, no remote pull, and checkpoint-free retry.** |
| Data preservation verification | **Pass for revisions already committed to local PouchDB, including revision IDs, bodies, ancestry, and conflicts. Volatile application-only drafts are not claimed.** |
| Recovery stage deadlines | **Pass in controlled timeout, stalled replication, local/remote close, and readiness-persistence tests; unresolved operations retain protection until settlement.** |
| Non-destructive provider unmount | **Pass for warm remount, pending save, initial pull, and abandoned recovery; ordinary unmount does not create a barrier or destroy local data.** |
| Security-related teardown | **Pass for logout, account/church, permission, device, and operator transitions; cleanup remains destructive after safe settlement.** |
| Cross-tab coordination | **Pass for helper-level two-page Web Locks and PouchDB recovery in Chromium; full provider/PouchDB cross-tab execution remains unverified.** |
| Saved-content availability | **Pass in provider/cache and page-shell tests; controller writes and bootstrap remain gated by startup verification.** |
| Automated verification | **Pass: complete server/client suites, TypeScript, strict lint, Chromium ownership/recovery, production web, Heroku, Electron, Windows installer, and diff check.** |
| Staging readiness | **Candidate for controlled staging validation; no staging endpoint or representative full-church dataset was available here.** |
| Browser compatibility | **Chromium secure-context helper test passed; supported mobile, PWA, and Electron runtime behavior remains unverified.** |
| Physical-device acceptance | **Not run: Android phone, T65 tablet, iPhone/WebKit, actual desktop-browser startup, and packaged Electron runtime checks remain.** |
| Production readiness | **Not ready; staging and target-runtime acceptance remain outstanding.** |

**Release recommendation:** proceed to isolated staging validation only. Keep the performance settings and local-data policy unchanged. Validate real full-startup timing, cross-tab cleanup, Android/PWA, T65, iPhone/WebKit, and packaged Electron behavior before considering production. No production database was accessed, no source maps were uploaded, and no release was published.

## 19. Final abandoned-cleanup and provider lifecycle corrections (December 6, 2026)

Review of commit `e538280da5ac3c852049392589c2262f428459e1` confirmed four remaining issues: abandoned cleanup used bidirectional replication even though the local database was about to be destroyed; the initial owner check did not fence the browser's replaceable CouchDB cookie throughout the operation; only replication had a bounded user-facing deadline; and ordinary provider unmount entered the destructive security teardown path.

The owner binding now includes church, account, database, session kind, device, workstation operator, access, role, and permissions serialized with locale-independent key ordering. `/api/getDbSession` checks a recovery owner header before provisioning or issuing a CouchDB cookie and returns the verified owner tuple. Each recovery PouchDB HTTP request checks the live authorization, lifecycle generation, and cleanup token, then links the network abort signal to recovery retirement. Waiting exclusive lock requests cancel on retirement. Late results cannot mark the old cleanup ready or clear a replacement token.

Abandoned recovery now performs a one-way `localDb.replicate.to(remoteDb)` push. It reuses existing content/Bible throughput and document filters, uses `style: "all_docs"`, and disables retries and replication checkpoints. PouchDB's `revs_diff` checks each local revision against the remote; native insertion preserves each missing leaf's revision ID, body, ancestry, and conflict relationship. On retry, the no-checkpoint scan runs again and `revs_diff` skips revisions already present. The media exclusion remains intact. Recovery readiness requires a complete replication result, a valid written count and sequence, no `denied` events, no error rows, and zero write failures. Uncertain or partial writes leave the token pending. The guarantee covers locally committed PouchDB revisions, not edits that remained only in application memory.

Because abandoned cleanup has no incoming replication path, the 28-leaf and extreme 175-leaf incoming revision-writer workloads are not needed for this correction; the historical performance measurements in §6 remain unchanged.

The unnecessary local/remote `info()` verification pair was removed. Local accessibility alone could not establish remote preservation. Session verification, exclusive ownership, replication, local/remote handle close, readiness persistence, destruction, and cleanup-token removal now have bounded user-facing stages. On timeout, the UI can leave the loading state with an actionable failure while unresolved work continues to hold the exclusive database lock and cleanup barrier until it settles.

Normal provider unmount now retires handles and subscriptions without registering destructive cleanup. It waits for accepted writes and safe close before releasing the lease, while keeping local data and native replication checkpoints available for an authorized warm remount. A mount-generation guard prevents React Strict Mode's cleanup/replay from retiring the live provider. Logout, account/church changes, permission changes, and workstation operator changes remain security teardown and retain their cleanup barrier even if the provider then unmounts.

Regression coverage in this pass includes exact-owner success and server-response mismatch, Unicode permission-key canonicalization, logout/account/church/permission/operator retirement during active recovery, account change while the exclusive lock is queued, cancellation and late completion, cleanup-token replacement, denied/partial writes and retry, local/remote close rejection and stalls, readiness persistence failure, recovery timeout, abandoned-recovery unmount, pending initial-pull unmount, accepted-save unmount, warm remount, and security logout followed by unmount. The real Chromium test exercises PouchDB and IndexedDB with a saved unsynchronized revision, two conflicting leaves, a pre-existing remote winner, filtered media, and a repeated checkpoint-free push. It confirms no remote pull occurs and an already-present remote revision is not resent.

Automated totals, build results, and residual verification limits are recorded in §18 above. Staging validation and physical-device acceptance remain separate gates; this hotfix is not described as production-ready.

## 20. Final pre-staging recovery corrections (December 7, 2026)

### Review findings and behavior change

The final review found two remaining recovery issues. First, failure finalization could outlive the exclusive-lock callback if a handle close rejected or remained unresolved, allowing another tab to begin work while recovery still owned database handles. Second, the aggregate recovery deadline could reject a slow but steadily progressing push even when no individual operation was stalled.

Recovery now acquires the exclusive lock before checking the token and owner, performs the exact-owner session check and push within that lock, validates the result, and closes every recovery handle from an inner `finally` before the protected callback can finish. A failed or incomplete push leaves the cleanup barrier pending. Readiness is persisted only after preservation is verified and all required handles have confirmed closure. A rejected close is not treated as closure: the original lifecycle retains the handle reference and its exclusive callback stays pending for the rest of that browser context. A close or other operation that exceeds its foreground deadline reports a failure to the user, but the callback continues waiting for actual settlement while retaining the lock. A retired owner cannot mark the token ready.

The startup panel now follows that ownership state. Reload is unavailable while an operation is unresolved. Once late settlement and safe finalization let the operation release its lock, the panel enables a retry for the same authorized owner. A rejected close that never confirms retirement stays in a terminal protected state with instructions to keep the tab open and contact support; it does not offer a reload action that would release the lock.

The aggregate recovery deadline was removed. Waiting for exclusive ownership remains bounded to 30 seconds of foreground time, and each session verification, local/remote database initialization, cancellation/settlement, handle close, readiness write, and physical-destruction operation has its own 30-second foreground deadline. These are user-facing limits, not claims that an underlying operation was aborted. On timeout, new recovery work stops, the cleanup barrier remains, and ownership is held until the operation settles and finalization is safe.

### Recovery timing and progress signals

The push-only replication inactivity budget is 120 seconds of visible foreground time with no meaningful progress. This matches the existing local database write-stall window; it does not extend the per-operation deadlines or change replication throughput settings. The watchdog starts after lock acquisition and handle initialization, so waiting for ownership is not counted as replication time.

Inspection of the installed PouchDB 9 replication implementation confirmed that each completed batch emits a `checkpoint` event carrying the batch sequence even when recovery checkpoint persistence is disabled. Recovery also accepts a `change` event only when cumulative `docs_written` increases. These completed-batch and advancing-write signals reset the inactivity timer. Timer ticks, rerenders, unchanged status, request initiation, `active`/`paused`, `start_next_batch`, `pending_batch`, and `revs_diff` events do not. Thus checkpoint-free retry keeps its prior semantics while a push that makes verified progress may continue beyond 30 seconds overall.

Foreground-aware waits pause while the document is hidden. If the browser resumes after a delayed timer, the timer gets a fresh foreground window instead of treating suspension as an immediate stall. Existing transaction-specific write-stall detection is unchanged. Recovery UI reports the current stage without carrying over a stale synchronization percentage or inventing an estimate.

The earlier §19 statement that the local/remote `info()` pair was removed needs a precise reading: `info()` remains as a bounded initialization operation after opening each PouchDB handle. It is not evidence that remote revisions were preserved. Preservation is established only by a complete, validated push result, with no denied rows or partial failures, followed by safe finalization.

### Ownership, data, and regression coverage

The recovery still binds every request and readiness transition to the original church, account, database, session kind, device, workstation operator, role, access, permissions, lifecycle generation, and cleanup token. Authorization changes abort requests and prevent replacement credentials from being used. Recovery remains a one-way push; conflicting revision leaves, revision IDs, bodies, and ancestry remain under native PouchDB handling. The guarantee covers locally committed PouchDB revisions, not volatile drafts that never reached local storage. Ordinary provider unmount remains non-destructive, and warm verified database reuse and the bootstrap-verification gate are unchanged.

Provider tests now cover initialization failure, rejected and invalid/partial replication, permission denial, owner retirement, lock acquisition timeout, local/remote close rejection, local/remote close timeout and late settlement, reload-action state, readiness/destruction deadlines, multi-minute meaningful progress, misleading activity events, hidden/resumed timing, and unrelated database access. The actual Chromium two-page test uses Web Locks and IndexedDB to hold Tab B outside exclusive cleanup while Tab A's failed-recovery finalization is unresolved; it verifies that the unrelated database remains available and the pending barrier remains after safe release. The existing real PouchDB push fixture continues to cover persisted revisions, conflicting leaves, filtering, and checkpoint-free retry.

### Final automated verification

- Focused recovery, ownership, and loading-overlay suites: **103/103 passed**.
- Full client suite with four workers: **848 suites passed, 1 skipped; 10,317 passed, 2 skipped, 0 failed** (10,319 tests).
- Full server suite: **1,502 passed, 89 skipped, 0 failed** (1,591 tests across 115 files).
- TypeScript check passed; strict lint passed with zero warnings.
- Real Chromium two-page Web Locks and IndexedDB/PouchDB recovery check passed.
- Production web, Heroku-mode, and Electron builds passed. Vite reported the existing mixed static/dynamic import and large-chunk warnings; no build errors occurred.
- Windows installer produced at `client/dist/WorshipSync-Setup-2.54.0.exe` (318,577,446 bytes) with publishing disabled. The normal combined script first failed while resolving the Electron Vite config because this host denied access to `../../../..`. Packaging then succeeded from the already-built renderer and the exact cached Electron 41.10.7 distribution using a temporary config under the ignored client build cache. No release was published and no source maps were uploaded.
- `git diff --check` passed; Git reported only its expected LF-to-CRLF working-tree conversion notices.

### Separate acceptance statuses

| Acceptance area | Status |
| --- | --- |
| Failed-recovery ownership protection | **Pass in lifecycle regressions and the actual Chromium Web Locks race; unresolved work retains exclusive ownership.** |
| Recovery finalization correctness | **Pass for success, rejection, timeout, late settlement, and rejected-close protection; readiness follows confirmed closure only.** |
| Recovery inactivity detection | **Pass in deterministic progress/inactivity tests, including several minutes of progress and misleading events; device timing remains for staging.** |
| Individual operation deadlines | **Pass in deterministic stage and lock timeout tests; timeouts preserve ownership until actual settlement.** |
| Cross-tab recovery serialization | **Pass in the two-page Chromium Web Locks fixture; complete provider recovery across target mobile runtimes remains for staging.** |
| Authorization fencing | **Pass in provider and server owner-binding tests; no replacement-owner credentials are used.** |
| Data preservation | **Pass for locally committed revisions, including revision identity, bodies, ancestry, and conflicts; volatile drafts are not claimed.** |
| Non-destructive provider unmount | **Pass in ordinary unmount, warm remount, pending save, and interrupted recovery coverage.** |
| Saved-content availability | **Pass in provider/page-shell coverage; controller writes and bootstrap remain gated by verification.** |
| Automated verification | **Pass: client/server suites, type check, strict lint, Chromium recovery, three application builds, and the Windows installer.** |
| Staging readiness | **Ready for controlled staging validation; no staging endpoint or representative full-church dataset was available during this work.** |
| Physical-device acceptance | **Not run: Android phone, T65 tablet, iPhone/WebKit, desktop browser, and packaged Windows Electron startup remain.** |
| Production readiness | **Incomplete; staging and target-runtime acceptance remain required. No production database was accessed or changed.** |

### Controlled staging validation plan

1. Deploy this candidate only to an isolated staging environment with a representative full-church dataset and test accounts. Keep production v2.54.0 unchanged for a paired baseline; do not use production data.
2. Measure fresh startup on an Android phone, T65 Android tablet, iPhone, desktop browser, and packaged Windows Electron. Record saved-content visibility, initial content-sync completion, controller-operation readiness, Bible readiness, peak/settled memory where supported, long main-thread tasks, and replication retries.
3. Repeat warm startup after normal reload, browser restart, and provider remount. Confirm verified local content and checkpoints are reused and writes stay gated until verification.
4. Exercise explicit logout and sign-in, same-owner cleanup recovery, account and church switching, multiple tabs, interrupted cleanup, hidden/background and resume, temporary network loss, and a push lasting over 30 seconds while meaningful progress continues. Confirm a different owner remains blocked and one tab cannot destroy or recover while another retains unresolved ownership.
5. Capture existing startup/recovery diagnostics and outcomes. Compare v2.54.0 and the candidate under equivalent devices, accounts, data, and network conditions. Include time until saved content appears, full initial-sync time, controller and Bible readiness, retries, recovery attempts/outcomes, memory, and long tasks in the staging report.

Staging is the next milestone. Keep physical-device and production acceptance open until these measurements and recovery/security scenarios pass on the listed runtimes.
