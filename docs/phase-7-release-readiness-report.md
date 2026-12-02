# Phase 7 — Final Synchronization Consolidation, Performance, and Release Readiness

**Review date:** December 1, 2026

**Repository:** `worship-sync`, branch `in-progress`

**Starting commit:** `5a4ad41e9394922732b62423133c86cde15b7de4`

**Release status:** Not ready for production release

## Executive assessment

The Phase 7 Song V2 integrity correction, replication stress coverage, and local build verification are complete in this worktree. No commit, push, deployment, publication, production database write, or rules change was made.

Release remains blocked because a normal configured browser production bundle embeds the Cloudinary API secret. That value was also inadvertently included in a local command result during this audit. The value is not reproduced in this report. Treat it as exposed: rotate or revoke it and remove the browser-side secret before release.

The client suite passed in full with a four-worker cap. The emulator-backed server suite has one browser integration failure that also fails when run alone. No staging URL or RTDB rules emulator was configured for this audit; low-end Android and physical presentation checks were not run.

## Phase 7 change

A disposable two-replica PouchDB test reproduced a structural Song V2 integrity failure: after offline edits and independent replication, the selected arrangement manifest could reference a slide whose selected revision was a tombstone. Hydration then failed because the current winning reference graph could not be resolved.

The baseline-aware interactive writer now retains removed arrangement and slide documents while a song root is live. It still updates winning manifests, and hydration still uses only those references. Active-song cleanup tokens can be retired without deleting their targets. Physical cleanup is left to the separate whole-song deletion path. This keeps native PouchDB winner selection and avoids adding generation IDs or branch-merging logic.

The tradeoff is higher storage and replication volume from unreferenced children until whole-song deletion. A live root and its current references cannot prove that every offline replica has stopped publishing an older manifest.

The real-IndexedDB replica coverage now includes concurrent slide and arrangement edits, regenerated lyric slides, arrangement additions, root-first and child-first partial replication, deletion races, apply-all and individual edits, and offline removal/reorder branches. The writer and cleanup docs were updated in `docs/song-schema-v2.md` and `docs/features/song-audio-conflicts.md`.

## Cross-feature synchronization audit

- **Credits:** saved PouchDB state feeds the Firebase display projection automatically. Publisher sequence tickets reserve and commit at `/churchData/{churchId}/credits`; displays consume `publishedList`. No-op and empty projections avoid redundant parent transactions. Local policy/model tests do not prove deployed RTDB authorization or transaction behavior; staging rules checks remain required.
- **Preferences and overlays:** authored settings and incoming controller projections retain separate ownership. Remote application does not create a second local persistence write, and retry paths remain guarded. Changes are covered by the monitor and overlay tests in the client suite.
- **Custom services, outlines, and registries:** the earlier phases consolidated their saved shape, no-op writes, and scoped cache feeds. The final client suite passed, but no universal cross-feature event-count budget or end-to-end network measurement exists.
- **Invalidation and notifications:** `itemCacheSync` batches PouchDB change feeds. `controllerInfo` replication updates and the compatibility `BroadcastChannel` remain because isolated contexts and older clients still need them. The reviewed duplicate invalidation paths are coalesced reads and do not make receiver-side persistence writes; no new shared event framework was introduced.
- **Song recovery:** durable, owner-scoped Song V2 recovery checkpoints the intended draft before physical writes, serializes same-song writes across same-origin windows, and records partial progress. The tests exercise partial commits, lost acknowledgments, remote publication, cancellation, and cleanup. The audit did not inject failure at every browser/storage boundary or validate all account/church/navigation switches on devices.

The Phase 1–2 credits work is documented in `docs/credits-persistence-pilot.md`; Phases 3–6 are recorded in `docs/phase-3-stability-findings.md`, `docs/phase-4-outline-sync.md`, `docs/phase-5-outline-sync.md`, and `docs/phase-6-implementation-report.md`. Their phase-specific metrics are not added together here.

## Automated verification

| Check | Result |
| --- | --- |
| Client type check (`npm run type-check --prefix client`) | Passed after final TypeScript edits |
| Client lint (`npm run lint:check --prefix client`) | Passed after assertion-style fixes |
| Five focused client Jest suites covering Song V2, audio drawer, and monitor changes | Passed: 5 suites, 93 tests |
| Full client Jest suite, capped at four workers | Passed: 839 suites, 10,157 tests |
| Emulator-backed server suite | 1,563 passed, 1 failed, 23 skipped (1,587 total); failing browser test reproduced in an isolated emulator run |
| Auth recovery/session policy E2E tests | Passed: 24 tests |
| Scheduling isolation policy E2E tests | Passed: 6 tests |
| Controller fixture and Firebase isolation policy E2E tests | Passed: 14 tests |
| `git diff --check` | Passed; Git reported line-ending normalization warnings for three edited files |

The server failure is `server/volunteerBrowser.firestore.test.js`, test “built public My Schedule works on mobile HTTPS with actual routes, Firestore and verified recovery.” The browser remained on “Getting WorshipSync ready / Preparing your workspace…” and timed out waiting for the “Alex Volunteer” button; the captured requests did not include `/api/auth/me`. A separate run of this one test under the Firestore emulator failed the same way. The cause was not established. The local run used Firebase CLI 15.26.0; the CI workflow pins 14.4.0. Diagnose and pass this test in the supported CI environment before release.

The first full client run with Jest's default worker count failed `ServiceManager.schedule.integration.test.tsx` when its spawned Node process timed out and failed the Song V2 remote-title/partial-save assertion in `store.test.ts`. Both individual test cases passed when rerun alone, and the complete suite passed on a four-worker rerun. This establishes the final code/test state as green under the capped run; the default-worker failures did not reproduce in isolation or in the capped full suite.

The staging Playwright projects were not run because `E2E_BASE_URL` was not configured. The policy suites above do not exercise a connected staging application.

## Builds

- `npm run build:heroku --prefix client` completed. The generated web bundle was built with `VITE_CLOUDINARY_SECRET` overridden by a harmless marker. A check of generated assets found the configured secret absent and the marker present.
- `npm run electron:build:win -- --publish never` completed and generated `client/dist/WorshipSync-Setup-2.41.2.exe` plus its block map. The renderer used the same harmless marker. The packaged `app.asar` scan checked 280 renderer JavaScript, module, and CSS assets: zero contained the configured secret; one contained the marker. The installer was built locally and not published.
- Both builds emitted a CSS parser warning for a `javascript:alert(1)` test-fixture string. They also reported that `songV2Writer.ts` is both statically and dynamically imported, so the dynamic import does not split it. Bundle-size warnings included large chunks; the Electron `lazyRoute` chunk was about 4.2 MB, the Tabler icon chunk about 3.4 MB, and the DisplayWindow chunk about 1.9 MB. These were non-fatal; no comparable baseline build-size artifact was available for a size-delta claim.
- A follow-up scan found the test-fixture URL in one generated web CSS file as a `background-image` declaration. The corresponding Electron CSS scan did not find it. The fixture text originates in test inputs. Exclude test files from production CSS source scanning or otherwise remove the rule, then rebuild and inspect the release CSS. Browser execution of that URL was not tested; treat its presence as a release hygiene/security issue.

The web build was intentionally sanitized because a normal configured build embeds `VITE_CLOUDINARY_SECRET` in browser code. `client/.env` is tracked, and `client/src/context/controllerInfo.tsx` passes the variable into the Cloudinary client. Do not ship a build with that value. Rotate or revoke it, then move upload signing to a trusted server path or use a suitably restricted unsigned upload preset. Rebuild and scan the actual release artifact after remediation.

## Credits replication benchmark

Three fresh Chromium 156 runs per workload replayed the 5,291,607-byte local fixture at `%LOCALAPPDATA%\Temp\worshipsync-credits-eliathah-open-revs.json`. The harness used disposable IndexedDB databases and a local request-intercepted endpoint. It made no production replication or checkpoint request. Each run verified leaf bodies, revision IDs and ancestry, winner selection, zero write failures, a zero-write warm pull, and an unchanged sequence after warm pull.

The table reports medians of the three runs. Heap is sampled renderer heap, not total process memory. `Interrupted` means the limit-4 run was interrupted once and resumed. Ordinary workload intentionally has no interrupted variant.

| Workload | Strategy | Peak sampled heap | Pull duration | Write transactions | Correctness |
| --- | --- | ---: | ---: | ---: | --- |
| Complex: 175 leaves, history depth 1,000 | Unmodified | 1,117.8 MiB | 22.12 s | 1 | Pass |
| Complex | Limit 4 | 427.3 MiB | 24.45 s | 44 | Pass |
| Complex | Limit 4, interrupted/resumed | 430.9 MiB | 24.27 s | 44 | Pass |
| Ordinary: 150 documents, history depth 5 | Unmodified | 5.74 MiB | 37.2 ms | 1 | Pass |
| Ordinary | Limit 4 | 5.60 MiB | 34.1 ms | 1 | Pass |
| Mixed: 175-leaf complex document plus 150 ordinary documents | Unmodified | 1,436.2 MiB | 20.99 s | 2 | Pass |
| Mixed | Limit 4 | 439.1 MiB | 24.07 s | 46 | Pass |
| Mixed | Limit 4, interrupted/resumed | 450.6 MiB | 24.48 s | 46 | Pass |

Limit 4 reduced median sampled heap by about 62% in the complex fixture and 69% in the mixed fixture. Run-to-run variation was material: complex limit-4 peaks ranged from 423.2 to 684.8 MiB, and mixed limit-4 peaks ranged from 438.9 to 560.4 MiB. In the mixed run, 44 transactions covered the complex document and ordinary documents remained together in a batch of 149. The ordinary fixture did not split. These are local Chromium fixture measurements, not a whole-application or Android memory guarantee. The mixed workload also remains above 400 MiB in every bounded run.

The earlier benchmark report in `docs/credits-replication-benchmark.md` records a separate Nov. 27 measurement. Do not combine its rows with these runs; runtime and sampled peak values vary.

## Release blockers and required staging evidence

### Security

- Rotate/revoke the exposed Cloudinary secret.
- Remove browser access to the Cloudinary API secret and provide a server-signed upload flow or restricted unsigned preset.
- Build web and Electron artifacts with release configuration and verify the actual artifacts contain no secret.
- Verify source-control history and any previously distributed builds according to the organization’s credential response process.

### RTDB credits rules

No RTDB emulator or RTDB rules file is configured in this repository; `firebase.json` configures Firestore only. Rules were not inspected or changed. The benchmark is not an RTDB rules test.

In staging, verify that only authorized same-church controllers can read the sequence parent `/churchData/{churchId}/credits` and commit the publisher’s transaction. Verify that ordinary viewers and cross-church accounts cannot read or write that parent. Verify that display clients can read `/churchData/{churchId}/credits/publishedList` and cannot write it. Exercise malformed payloads and stale/out-of-order tickets, and confirm rules do not grant broad church-root writes.

### Desktop and device checklist

Use a staging database with revision history preserved, a dedicated staging account, and an isolated browser profile. Never point the replica benchmark or destructive tests at production. Keep exported diagnostic snapshots local because detailed contributor entries can include document IDs.

1. **Fresh and warm desktop startup:** run the web client in fresh and existing profiles; repeat in a separate profile. Capture startup duration, completion state, sampled heap, active replications, and error logs. Repeat with two tabs and two independent desktop installations.
2. **Startup diagnostics:** before pairing or authentication, run `sessionStorage.setItem("worshipsync.startup-diagnostics.mode", "normal"); location.reload();`. Export with `copy(JSON.stringify(window.__worshipSyncStartupDiagnostics.snapshot(), null, 2));`. Confirm the `startup` / `application.ready` event, content and Bible replications settling to zero, and completed batch outcomes. Use `replication-only` to isolate content replication; use `content-only`, `bible-only`, or `sequential` when the snapshot points to one subsystem.
3. **Low-end Android:** install the staging PWA on the target tablet with a clean staging profile. Capture a fresh sync and a cold-restart warm sync. Use `chrome://inspect/#devices` with USB debugging where available; record app version, heap samples, long tasks, `adb shell dumpsys meminfo`, completion, and any Android crash/ANR evidence. Confirm the foreground service remains usable and no “Aw, Snap” or process kill occurs. Do not clear an operator profile that may contain unsynced edits.
4. **Electron and presentation outputs:** install the locally built candidate only against staging. Test controller edits, projector/monitor output, stream output, overlays, media/video backgrounds, and OBS capture. Confirm transitions, reconnect, and display recovery after controller restart.
5. **Cross-client editing and recovery:** use independent accounts/devices to edit different slides, the same slide, arrangements, generated lyric slides, and audio metadata. Include offline edits, reorder/removal, interruption during save, reconnect, a lost acknowledgment, and account/church switches. Confirm each winning manifest hydrates and no current reference is missing.
6. **Credits and permissions:** verify controller ticket ordering, display refresh, empty/no-op publishing, viewer denial, cross-church denial, and recovery after disconnect. Confirm any old client that lacks sequence tickets is refreshed before multiple publishers are enabled.
7. **Save evidence:** record build ID, browser/device/app versions, staging fixture identity, cold and warm outcomes, diagnostic snapshot summaries, and permission results. Keep raw IDs and snapshots local.

The diagnostics sampler runs every five seconds, so it can miss brief memory peaks. The content replication batch size is 150 rows and Bible batch size is 1,000 rows; `batches_limit` is a queued-batch limit, not a document count. Do not tune these settings based only on this isolated fixture.

## Rollout and rollback

After the Cloudinary issue is fixed and staging evidence passes, deploy the server first, then the web client, then Electron. Refresh installed PWAs and older clients before enabling all active credit publishers, because older clients do not participate in the sequence-ticket ordering protocol. Verify one controller publisher and one display consumer in staging before broad rollout.

If a release regression appears, stop expanding rollout and return application clients to the last known build. Preserve CouchDB revision history and local recovery data; do not purge orphan revisions or remove retained Song V2 child documents while a song root remains live. Investigate sync state before any data repair. No production deployment or data mutation occurred during this audit.

## Change size and final scope

Compared cumulatively with baseline `46e3f89d95d5e6de4ef8a8cb6743dc7d0838ab35`, the `client/src` and `server` production-source boundary has 3,762 additions and 6,280 deletions, a net reduction of 2,518 lines. The corresponding test-source boundary has 3,651 additions and 4,418 deletions, a net reduction of 767 lines. This cumulative measurement includes overlapping earlier phases and should not be added to individual phase reports.

The repository remains uncommitted on the starting branch and commit. The Phase 7 report and code/test/doc edits are local. No production database, RTDB rules, Firestore rules, deployment, publication, push, or revision purge was performed.
