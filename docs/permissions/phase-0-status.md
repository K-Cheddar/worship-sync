# Phase 0 Security Remediation and Readiness Status

**Updated:** 2026-12-03 (America/New_York)
**Checkout:** `worship-sync-4`, branch `in-progress-4`
**Reviewed base HEAD:** `ebb5e3a59bf81607dfcf776196fb84326993581c`
**Commit status:** This increment is uncommitted.
**Scope:** Local source and synthetic/local test fixtures only. No deployment, production data/configuration, or live service was accessed.

## Follow-up note (2026-12-05)

The status table and readiness assessment below are a historical Phase 0 snapshot; Phase 0 was not reopened or rerun for this follow-up. In response to the separate AUTH-001 request, the current checkout now contains the isolated evaluator foundation, legacy adapter, shadow wiring, focused tests, RTDB baseline/candidate emulator suite, and evidence updates described in the [implementation tracker](implementation-tracker.md). This does not change the historical Phase 0 acceptance state or close SEC-001/SEC-008 production release gates. The supplied Firestore and RTDB screenshots are recorded in [database authorization evidence](database-authorization-evidence.md).

## Overall status

**Implementation status: INCOMPLETE.** Shared authenticated Teams/Services streams, independent Firestore revisions, cross-instance emulator verification, access-loss handling, and administrator transaction emulator tests are implemented and verified in focused runs. A single known same-instance schedule change refreshes only selected schedule detail; broader cases safely fall back. Representative workload measurements remain open. Board-only browser/Electron acceptance and broad repository regression are also unverified.

Production security severity is separate from implementation progress. SEC-001 remains Critical, and SEC-008 remains an evidence gap. Those production blockers do not require delaying isolated AUTH-001 development once this increment's own required source and verification gates are closed.

| Workstream | Status | Evidence and remaining gate |
|---|---|---|
| SEC-001 CouchDB containment | **Critical production blocker remains** | `/db` returns 410 and `/api/getDbSession` requires an app session. It still issues the shared CouchDB session to existing replication clients; direct PouchDB replication remains. No isolated CouchDB configuration or hostile-client verification was run. |
| SEC-002 board visibility/ownership | **HTTP boundary implemented; direct database gap remains** | Public projections filter hidden content; moderator APIs require same-church moderation; attendee edit credentials are random, hashed server-side, and retained in tab `sessionStorage`. Direct Couch access bypasses the HTTP boundary. |
| SEC-003 Board Moderation | **Application source implemented; acceptance incomplete** | Focused client and server account, navigation, route, board, and destructive-guard tests passed. Browser fixture failed before launch at the sandbox filesystem boundary. Electron acceptance was not run. |
| SEC-004 board CSRF | **Source implemented; transport acceptance incomplete** | Focused route tests passed. Browser, Electron/workstation, and deployed proxy header verification remain. |
| SEC-005 invitation defaults | **Source and focused lifecycle tests passed** | Board grant survives invitation normalization/edit/acceptance. Full server suite and supported-client caller inventory remain. |
| SEC-006 last administrator | **Firestore transaction behavior verified locally** | Five Firestore emulator tests passed, including concurrent reductions, sole-admin rejection, audit rollback, church isolation, and recovery promotion. Local Firebase CLI was 15.13.0; CI pins 14.4.0. |
| SEC-008 database/storage evidence | **Not verified** | No deployed Firestore, RTDB, CouchDB, object-storage, session-topology, or provider policy was accessed. |
| SEC-009 active streams | **Shared lifecycle and cross-instance bridge implemented; increment incomplete** | Teams/Services use a common fresh-authorization SSE lifecycle. Independent Firestore family counters and two-instance emulator recovery tests pass. Same-instance single-schedule refresh is targeted; representative workload measurements remain open. |
| AUTH-001 | **Not started in this increment** | No general evaluator was implemented. The current compatibility policy stays resource-specific. |

## Behavior before and after

Before, Services used a separate stream lifecycle, and a single Firestore revision could lose which resource families changed across missed snapshots. Teams and Services event authorization/lifecycle behavior differed.

After, both use one authenticated SSE lifecycle with separate Teams and Services authorization/event policies. Protected events are generic invalidations; a same-instance single-schedule update may also include the ID for authorized broad Teams viewers so the client can refresh only that selected schedule. Current authorization is checked at admission, before protected delivery, and on a bounded heartbeat. Per-church Firestore documents have independent Teams, service-plan, and template counters and contain no resource IDs. Client checkpoints advance only after the matching authorized REST reconciliation succeeds.

Behavior intentionally unchanged: no permission-version shortcut or generic grant evaluator was added; service-timezone revision SSE retains its separate narrow payload; legacy CouchDB replication remains available to existing clients pending a compatible tenant-scoped migration; no deployment or production access occurred.

## Verification evidence

Runtime used: Node `v24.12.0`, npm `11.15.0`, Temurin Java `21.0.13.1`, local Firebase CLI `15.13.0`, Firestore emulator `1.20.4`. CI pins Node 24, Java 21, and Firebase CLI `14.4.0` for emulator tests.

- Shared authenticated SSE transport, lifecycle, and route tests: **18/18 passed**.
- Focused Services plan stream API test: **1/1 passed**; full `server/teamsApi.test.js`: **320 passed, 0 failed, 2 skipped**.
- Teams/Services two-instance Firestore bridge: **2/2 passed**.
- Administrator Firestore transaction suite: **5/5 passed**.
- Focused client Teams/Services streaming and state suites: **277/277 passed**, plus authenticated stream utility **6/6 passed**. The updated Teams page-state suite passed **37/37**, including detail-only targeted refresh, broad fallback for multiple schedule IDs, and local-edit interruption protection.
- Focused Board-only/account/navigation/route/client suites: **315 passed** across the two focused runs; `App`, `GlobalInfo`, and `ControllerInfo`: **139/139 passed**.
- Client `npm run lint:check` and `npm run type-check`: passed.
- Focused server app-session, board-policy, board-route, invitation, audit, and destructive-route guard checks passed as recorded in [implementation tracker](implementation-tracker.md).

The board-controller browser fixture (`npm run test:e2e:board-controller-mobile --prefix client`) failed before launching a browser: Vite/esbuild could not traverse the sandboxed parent directory and then could not resolve package files. This is an environment blocker, not a passing end-to-end result. Electron was not run. The full repository server suite did not complete because an existing desktop-broker test attempted a Firebase network request that the environment denied (`EACCES`) and timed out. The complete client suite was not run.

The local emulator tests passed using CLI 15.13.0, not the workflow-pinned CLI 14.4.0; CI confirmation remains. Mocked incremental client counts after page load measured a single targeted schedule update at 0 bootstrap + 1 detail request, and a multi-schedule fallback at 1 bootstrap + 1 detail. A mocked transport emitted one Firestore `set` for 100 rapid mixed-family invalidations; the emulator test observed fewer than 40 writes for 40 mixed events. These are reproducible synthetic checks, not representative workload measurements. Multi-subscriber authorization/Firestore reads, contention, payload sizes, latency, and refresh frequency were not measured.

## Remaining work

1. Measure representative scheduling workloads across rapid/batch edits, multiple viewers, multiple server instances, and reconnect. Record authorization/Firestore reads, invalidation writes/listeners/contention, REST request types, payload sizes, latency, and refresh frequency. Include the targeted one-schedule path and broad fallback behavior.
2. Complete Board-only acceptance in a supported browser and Electron/workstation path, including transport headers and access boundaries.
3. Run broad repository regression in an environment with the required Firebase network dependency and run CI's pinned Firebase CLI emulator jobs.
4. Resolve SEC-001 with an isolated, compatible tenant-scoped CouchDB design. The approved board direction is read-only replication from private per-church board databases for moderators, with server-mediated edits/admin and restricted public/display projections. Do not disable the legacy shared session until its callers have a compatible replacement.
5. Obtain authorized, redacted deployment evidence for SEC-008. Keep SEC-001 Critical and do not infer production safety from local source/emulator tests.

## AUTH-001 development gate

Under the requested complete-before-AUTH-001 sequence, the evaluator is **not yet ready to begin**: representative workload evidence, Board-only browser/Electron acceptance, broad repository regression, and CI-pinned emulator confirmation remain open, so this increment's verification criteria are not all complete. AUTH-001 was not started here. After those in-scope gates are completed or explicitly rescoped, SEC-001/SEC-008 production cutover is not a prerequisite for isolated AUTH-001 development.
