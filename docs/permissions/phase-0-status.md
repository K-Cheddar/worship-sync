# Phase 0 Security Remediation and Readiness Status

**Updated:** 2026-12-03 (America/New_York)
**Checkout:** `worship-sync-4`, branch `in-progress-4`
**Base HEAD:** `633b3a30624a9cf8182233bdd63eee1ced8da396`
**Scope:** Local source and synthetic/local test fixtures only. No deployment, production data, production configuration, or live service was accessed.

## Current status

| Workstream | Status | Evidence and remaining gate |
|---|---|---|
| 0A / SEC-001 CouchDB containment | **Partially remediated; Critical blocker remains** | Arbitrary `/db` proxy access is retired and `/api/getDbSession` requires an app session. A broad shared Couch identity and direct PouchDB replication remain, so application REST projections do not provide complete tenant or board confidentiality. No CouchDB emulator/live deployment test was run. |
| 0B.1 / SEC-002 board visibility and ownership | **HTTP boundary implemented; direct-database gap remains** | Public routes filter hidden content; moderation routes return private posts only to an authorized same-church moderator; attendee edits require per-post random credentials stored hashed server-side and retained in tab `sessionStorage`. The existing design is retained; tab closure can end edit access, and the UI gives a moderator-help path. Direct PouchDB access remains outside this boundary. |
| 0B.1 / SEC-003 independent Board Moderation | **Implemented in source** | Additive `permissions.boards.moderate`, shared effective policy, account/invite controls, board-only route/navigation/startup, and separate destructive administration checks. Full Controller/admin/workstation inherited behavior remains. Browser/Electron acceptance is not complete. |
| 0B.1 / SEC-004 board CSRF | **Implemented in source** | Cookie-authenticated board mutations use CSRF and approved Origin validation; public attendee mutations require an approved Origin. Explicit bearer/workstation-token flows remain available. Browser, Electron and deployed proxy header verification remains. |
| 0C / SEC-005 invitations | **Implemented in source; focused verification passed** | Explicit invitation roles and safe member defaults remain; board permission is preserved through invite edits and acceptance. Supported-client inventory and full server regression remain. |
| 0C / SEC-006 last administrator | **Transaction tests prepared; emulator gate blocked** | Firestore transaction tests cover races, final-admin rejection, audit write/rollback and church boundaries. They could not run because Java is unavailable; Firebase CLI remote metadata also could not be reached. The in-memory tests are not a substitute. |
| 0D / SEC-008 database evidence | **Source inventory only** | No deployed Firestore, RTDB, CouchDB, object-storage, session-topology or provider policy was accessed. |
| 0E / SEC-009 active streams | **Implemented in source; operational verification pending** | Teams SSE now sends generic invalidations, refreshes current authorization before delivery and on heartbeat, bounds connections, bridges cross-process changes through opaque Firestore revision documents, and clients use debounced/coalesced authorized REST refreshes. Protected bootstrap and schedule-detail responses send `Cache-Control: private, no-store`. Emulator propagation, measured cost/latency, browser reconnect and deployed topology remain unverified. |
| AUTH-001 / AUTH-003 / category migration | **Not started by design** | The general evaluator, scoped schedule mutation prototype, and category migration remain outside this increment. |

## Implemented changes

- Added an additive Board Moderation membership grant. Admins and Full Controller humans retain inherited moderation; eligible paired Full workstations retain their existing grant; an explicit human grant alone does not authorize board administration or unrelated church areas.
- Added the grant to account and invite UI, bootstrap normalization, invitation persistence, and permission summaries. Board-only users can open the board controller without initializing unrelated Controller resources.
- Separated routine moderation from board creation, rename, reset, deletion and persistent configuration changes.
- Applied CSRF and Origin checks to board mutations, including public attendee create/update/delete.
- Kept the existing per-post owner capability design after evaluating persistent storage, board-scoped credentials and HttpOnly cookies. Raw credentials are unguessable, returned once, hashed server-side, scoped to board/session/post, expire after 90 days, and stay in tab `sessionStorage` on the client.
- Changed Teams SSE to payload-free scoped invalidations with fresh authorization checks and bounded connections. Added cross-instance revision propagation and a client REST refresh path with debounce, coalescing and stale-response protection.
- Marked authorized Teams bootstrap and schedule-detail JSON responses `private, no-store` so shared HTTP caches cannot retain restricted projections.
- Added a read-only pending administrator-invite audit script and synthetic fixtures. No real invitation data was read or changed.
- Added Firestore emulator tests for administrator reduction transactions and existing admin recovery promotion; they are not counted as passing until run against an emulator.

## Verification evidence

The supported runtime is Node 24. The executable was `C:\Program Files\nodejs\node.exe`, version `v24.12.0`, with npm `11.15.0`; the repository CI workflows also pin Node 24. The focused server authorization/route/stream/audit/invitation batch passed: **51 passed, 0 failed, 5 Firestore-emulator cases skipped**. The complete `server/teamsApi.test.js` suite passed: **320 passed, 0 failed, 2 skipped**. A targeted Teams API test for the protected bootstrap/detail cache headers passed: **1 passed, 0 failed**. Focused client route, Home, Account, BoardPage and Teams state tests passed: **160 passed, 0 failed**; Controller plan source and Service Plan editor suites passed **187/187**; Teams/Services stream hooks plus Teams state passed **53/53**. Client `lint:check` and `type-check` passed after the final consumer changes. `node --check` passed for `authService.js`, `server.js`, `server/boardMutationOrigin.js`, `server/teamsSse.js`, `server/teamsAuthHandlers.js`, `server/teamsApi.test.js`, and the Firestore test file. The full client Jest suite was started but stopped after it produced no suite output or progress; only the focused client results are claimed.

The repository-wide `npm run checks` did not complete. Its sequential server run reached an existing desktop broker test that attempted a Firebase network request and failed with `EACCES` because outbound access is blocked in this environment; the run was stopped after its 600-second test timeout. This is an environment-blocked run, not a passing full suite.

The Firestore emulator command could not start: `firebase-tools` reported `spawn java ENOENT` because Java is not installed. Firebase CLI remote MOTD/config access also failed under restricted network access. No Firestore emulator transaction result is claimed.

No authenticated browser or Electron end-to-end session was available for board-only acceptance. No real Firestore read/write counts, SSE refresh volume, latency or production behavior were measured. The synthetic stream test coalesces 100 local changes in the 100 ms window into one Firestore revision transaction; this is a test result, not a production cost estimate.

## Required remaining work

1. Run the Firestore transaction suite under Node 24 with Java and an isolated Firestore emulator available.
2. Run repository-wide server/client checks in an environment with the Firebase network dependency available, plus relevant browser/Electron workflows.
3. Measure Firestore reads/writes, REST refresh traffic and latency under representative multi-instance load.
4. Resolve SEC-001's shared Couch identity and direct PouchDB path; test hostile cross-tenant and board reads/writes against isolated CouchDB before calling board visibility complete.
5. Obtain authorized, redacted deployment evidence for database rules/grants, storage providers, session topology, live versions and incident history.
6. Keep SEC-001 Critical and SEC-002 partial until the database bypass is removed and deployment evidence is reviewed. No production release is approved by this source change.

## Phase boundary

The centralized evaluator, category migration, scoped schedule mutations, deployment changes, and production data/configuration work remain out of scope. The active increment has no commit yet and is not deployed.
