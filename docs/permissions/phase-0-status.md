# Phase 0 Security Remediation and Readiness Status

**Date:** 2026-12-03 (America/New_York)
**Checkout:** `worship-sync-4`, branch `in-progress-4`
**Scope:** Source changes and local tests only. No deployment, production settings, secrets, customer data, or live service was accessed.

## Status by workstream

| Workstream | Status | Evidence and remaining gate |
|---|---|---|
| 0A CouchDB containment | **Partially remediated** | The unrestricted `/db` proxy now returns 410. `/api/getDbSession` now requires an app session. It still issues a shared CouchDB identity to any eligible signed-in app session, and current PouchDB replication still connects directly to CouchDB. Tenant isolation, database grants, validators, and production configuration remain unverified. See [CouchDB branch compatibility](couchdb-branch-compatibility.md) and the [deployment evidence checklist](deployment-evidence-checklist.md). |
| 0B Public boards | **Partially remediated** | Public list/display APIs omit hidden posts; attendee edits/deletes require a scoped random owner credential; hidden moderation routes require an active human church-admin session, full access, and board database ownership. Tests exercise the mounted Express router. Direct PouchDB replication and coordinated deployment compatibility remain open. |
| 0C Invitations/admins | **Implemented in source; runtime and distributed verification pending** | Invite role must be explicit, member access defaults to none, admin access defaults to full only when admin is explicitly selected. Firestore last-admin demotion checks and its audit event are in the transaction. Local fallback locking is process-local, not cross-instance. Node 24 and Firestore-emulator transaction/race checks remain required. |
| 0D Database evidence | **Source inventory prepared; deployed evidence pending** | This checkout contains deny-all Firestore client rules and no production RTDB rule declaration. RTDB is used directly by the client; production rules and claims are unknown. Provider-specific source findings are in [database authorization evidence](database-authorization-evidence.md). |
| 0E Active streams | **Assessment prepared; finding remains open** | Teams SSE authenticates on connect, then sends full schedule documents without revalidation or revocation-driven closure. See [active-stream assessment](active-stream-containment.md). |
| Authorization contract and schedule prototype | **Updated for owner review** | Accepted decisions and a Phase 2C mutation prototype are recorded in the [authorization contract](authorization-contract.md) and [schedule mutation prototype](schedule-mutation-prototype.md). No granular permissions or schedule redesign was implemented. |

## Implemented changes

- Retired arbitrary-method/path `/db` proxy requests with HTTP 410 and no-store headers.
- Placed the legacy shared CouchDB session route behind application-session authentication. This is containment only; it does not create tenant-scoped CouchDB authorization.
- Added a mounted public board API router with safe attendee/display projections, authenticated moderator operations, per-post owner credentials, expiry checks, and abuse limits.
- Stored only SHA-256 owner-credential hashes in server-side Firestore records. The raw credential is returned on successful creation and retained by the submitting tab in `sessionStorage`.
- Required explicit invite role and made role-specific omitted-access defaults safe.
- Put Firestore last-admin demotion checks and the `admin_removed` audit event inside the demotion transaction. Added a per-church in-process lock for the non-Firestore fallback.

## Verification evidence

The active runtime is Node `v22.23.1`; this repository declares Node `24.x`. No usable Node 24 runtime was available. `fnm list` could not inspect its user version directory because access was denied, `nvm list` returned no version data, and the local Docker engine was inaccessible. No runtime was installed. Results below are useful source-level evidence only and are **not supported-runtime verification**.

| Command / boundary | Result under Node 22 |
|---|---|
| `node --import tsx --test server/legacyCouchRoutes.test.js server/boardPostRoutes.test.js server/boardPostOwnerCredentialStore.test.js server/boardService.test.js server/appSessionGuards.test.js` | 28 passed, 0 failed. Includes actual Express route enforcement, admin/device denial, credential redaction, and credential-store helper coverage. |
| `node --import tsx --test server/accountTeamLeads.test.js server/authInviteLifecycle.test.js server/authLifecycleGuards.test.js server/authLifecycleHappyPath.test.js` | 157 passed, 0 failed, 17 skipped by existing test guards. |
| Original Phase 1 server group A (`teamAccess`, `teamsBootstrapProjection`, `sharedDataAuthClaims`, `volunteerProjection`, `volunteerOperations`, `couchContentDatabase`, `servicePlanPublic`) | 91 passed, 0 failed. |
| Original Phase 1 server group B (`authLifecycleGuards`, `authInviteLifecycle`, `authInviteRevoke`, `teamScheduleOccurrenceOwnershipTransaction`, `scheduleResponses`, `assignmentResponseToken`) | 168 passed, 0 failed, 17 skipped by existing guards. |
| `node --import tsx --test server/destructiveRouteGuards.test.js server/teamsApi.test.js` | 326 passed, 0 failed, 2 skipped. |
| Client targeted Jest suites: board credential helper, board utilities, and `BoardPage` | 42 passed, 0 failed. |
| Client `lint:check` | Passed. |
| Client `type-check` | Passed. |
| `git diff --check` | Passed at the time of the recorded run; rerun after final documentation edits. |

The existing Phase 1 record of 276 passing tests under Node 22 remains historical evidence, not a rerun in this task. CouchDB integration, Firebase emulator rules, full server/client regression, browser/Electron behavior, Node 24, and deployment configuration were not verified.

## Required remaining work

1. Run targeted and full relevant suites under Node 24, including the original Phase 1 authorization suites.
2. Validate the candidate scoped CouchDB chain in an isolated supported CouchDB container; review exact client/server compatibility and stage/rollback procedure before considering integration.
3. Resolve the direct PouchDB board replication path through the tenant-scoped Couch authorization design; the current public router does not protect a separate database connection.
4. Obtain authorized, redacted production evidence for CouchDB grants, RTDB rules and claims, storage provider policies, session topology, and live deployment versions.
5. Implement and test active-stream invalidation/revalidation and cross-instance delivery in its planned phase; F-10 remains open.
6. Run Firestore transaction/race tests against an emulator or equivalent isolated environment and decide whether unsupported in-memory fallback paths need distributed locking or should fail closed.
7. Complete the independent review and deployment runbook without deploying from this workstream.

## Phase boundary

Phase 2 implementation has not begun. The evaluator, permission schema, schedule mutation, category migration, RTDB rules changes, active-stream changes, and deployment changes remain future work. No finding is marked resolved solely because code changed locally or another branch contains a candidate design.
