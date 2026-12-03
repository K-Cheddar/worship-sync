# Permissions Implementation Tracker

**Updated:** 2026-12-03 (America/New_York)  
**Checkout:** `worship-sync-4`, branch `in-progress-4`  
**Reviewed base HEAD:** `ebb5e3a59bf81607dfcf776196fb84326993581c`
**Current HEAD:** `ebb5e3a59bf81607dfcf776196fb84326993581c` (increment changes are uncommitted).
**Commit status:** No commits created for this increment.
**Deployment status:** No deployment or production data/configuration access was performed.

Implementation progress is separate from security severity. A Critical or High finding remains open at that severity until its acceptance criteria and operational evidence are satisfied.

## SEC-001 — CouchDB tenant isolation

- **Description:** Eliminate shared CouchDB authority and direct database access that bypasses church-scoped application policy.
- **Severity:** Critical; production release blocker.
- **Implementation status:** Partially remediated in earlier source work. Arbitrary `/db` proxy access is retired, but the shared Couch identity and direct PouchDB replication remain.
- **Verification status:** This increment did not access a CouchDB service or run isolated CouchDB integration or hostile-client tests. `/db` is retired and `/api/getDbSession` remains application-session guarded, but the route still issues the shared CouchDB session needed by existing synchronization clients. No safe compatible scoped credential path is integrated in this checkout.
- **Deployment status:** Not deployed; live grants and configuration are unknown.
- **Dependencies:** Integrate and validate the existing tenant-scoped branch chain (`33dd9c7f1`, `e67c09929`, `b056bc250` on `in-progress-2`); compatible client migration; isolated CouchDB configuration and authorized operations evidence.
- **Acceptance:** Raw client credentials cannot read/write across tenants or bypass board, content, and resource projections; validators and database grants enforce ownership.
- **Approved board replication direction:** Preserve read-only replication for authorized moderators from private per-church board databases. Route moderation edits and all board administration through server APIs. Keep public attendee and display access on restricted projections. Client selectors and replication filters are not confidentiality boundaries.
- **Required configuration evidence:** Exact CouchDB version and node auth settings; `require_valid_user`; database `_security`; validators and enforced read-only roles; CORS; JWT issuer/audience/expiry and key custody; per-church and board database provisioning; deployed client versions and replication checkpoints.
- **Integration recommendation:** Produce a file-level dependency map for the three existing `in-progress-2` commits, carry the independent Board Moderation grant into that complete chain, and validate two synthetic churches plus board and shared Bible access before any cutover. Do not cherry-pick token issuance alone or replace board replication with REST/SSE without evidence.
- **Source evidence:** `server.js`, `client/src/boards/BoardSyncContext.tsx`, [critical finding](critical-finding-couchdb-proxy.md), [database evidence](database-authorization-evidence.md), [branch compatibility plan](couchdb-branch-compatibility.md).
- **Owner / target date:** Unassigned; assign a responsible owner and remediation or decision date.
- **Blockers:** Shared Couch identity/session issuance and direct replication remain an independent Critical gap. Required configuration and deployment evidence is unavailable. The legacy session route was not disabled because current Controller/Board replication callers depend on it; disabling it without the compatible tenant-scoped client/server chain would break those workflows and would not enforce read-only board access.
- **Relevant commits:** None for this increment.

## SEC-002 — Board visibility and attendee ownership

- **Description:** Keep hidden/private board data behind moderator APIs and attendee mutations bound to unguessable per-post ownership proof.
- **Severity:** High while direct database reads remain available.
- **Implementation status:** HTTP application boundary is implemented. Owner credentials remain per-post, random, hashed server-side, board/session scoped, and expire after 90 days. The browser retains them in tab `sessionStorage`.
- **Verification status:** Mounted Express board tests, owner-credential routes and focused BoardPage tests passed under Node 24. Browser reopen, Electron webview, cross-tab, and live CouchDB tests remain outstanding.
- **Deployment status:** Not deployed.
- **Dependencies:** SEC-001 for direct database confidentiality; browser/Electron compatibility review.
- **Acceptance:** Public projections omit hidden/private fields; participant IDs never authorize edits; legacy posts without proof stay read-only and direct attendees to a moderator.
- **Source evidence:** `server/boardPostRoutes.js`, `server/boardService.js`, `client/src/boards/boardPostOwnerCredentials.ts`, `client/src/pages/BoardPage.tsx`, [board security design](board-security-design.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Direct Pouch replication bypasses the REST projection. Tab closure can end attendee edit access by design.
- **Relevant commits:** None for this increment.

## SEC-003 — Independent Board Moderation permission

- **Description:** Grant human board moderation independently of Controller, Teams, and Services access, while preserving inherited grants.
- **Severity:** High authorization priority.
- **Implementation status:** Implemented in source with additive `permissions.boards.moderate`, a shared effective policy, Account/invite controls, board-only route/nav support, and separate destructive board administration checks.
- **Verification status:** Board-only route, global-context, Home/navigation, Account, BoardSync, BoardPage, BoardController, route-access, and owner-credential focused client suites passed (315 tests across the two focused runs). Server app-session, effective policy, board routes, destructive-route guards, and invitation/access suites passed. The browser fixture failed before launch because Vite/esbuild could not traverse the sandboxed parent directory and then could not resolve package files; Electron acceptance was not run. These results establish application-layer behavior, not the CouchDB boundary.
- **Deployment status:** Not deployed.
- **Dependencies:** SEC-001 remains a board-data boundary dependency; later migration into AUTH-001.
- **Acceptance:** Admin, Full human Controller, eligible Full workstation, or explicit human grant can moderate in their own church; explicit grant alone cannot create/reset/delete/configure boards or enable unrelated application areas.
- **Source evidence:** `server/boardAccessPolicy.js`, `server/appSessionGuards.js`, `authService.js`, `client/src/pages/Account`, `client/src/utils/sessionRouteAccess.ts`, `client/src/pages/BoardController.tsx`, [authorization contract](authorization-contract.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Browser/Electron board-only acceptance and direct database confidentiality remain outstanding. The shared Couch identity is a SEC-001 release blocker. Invitation create/edit/acceptance is covered by focused local tests.
- **Relevant commits:** None for this increment.

## SEC-004 — Board CSRF protection

- **Description:** Protect authenticated moderation and board-administration mutations with current CSRF and approved-origin checks; require an approved Origin on public attendee mutations.
- **Severity:** High authorization priority.
- **Implementation status:** Implemented in source across moderation, create/rename/reset/delete/configuration routes and public create/update/delete routes. Explicit bearer/workstation-token flows retain their existing non-cookie request path.
- **Verification status:** Focused route tests passed for missing/invalid CSRF, unauthorized Origin, missing public Origin, and valid request behavior. Electron/workstation transport tests remain outstanding.
- **Deployment status:** Not deployed.
- **Dependencies:** Existing server CSRF, CORS allowlist, and supported Electron/workstation auth flows.
- **Acceptance:** Cookie-authenticated mutation requires valid CSRF and approved Origin; missing/null/unapproved Origin is not a blanket exemption; public mutation is origin-bound.
- **Source evidence:** `server.js`, `server/boardPostRoutes.js`, `server/boardPostRoutes.test.js`.
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Verify actual browser, Electron, and workstation headers on supported entry points.
- **Relevant commits:** None for this increment.

## SEC-005 — Safe invitation defaults

- **Description:** Require an explicit invitation role and least-privilege member defaults; preserve explicit independent Board Moderation through invite edits and acceptance.
- **Severity:** Medium.
- **Implementation status:** Core source behavior existed before this increment; the new board permission is now included in invitation normalization, responses, edits, and acceptance.
- **Verification status:** Client invite serialization and focused Node 24 server lifecycle/edit/acceptance tests passed. The full server suite is blocked by a network-dependent desktop broker test in this environment.
- **Deployment status:** Not deployed.
- **Dependencies:** SEC-003 permission shape; older supported client call sites.
- **Acceptance:** Missing/invalid role is rejected; explicit admin/member roles work; omitted member access is least privilege; board grant survives pending edits and acceptance; unrelated updates do not clear it.
- **Source evidence:** `authService.js`, `server/accountTeamLeads.test.js`, `client/src/pages/Account/accountInviteAccess.ts`.
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Full server verification in an environment with the Firebase network dependency; supported client caller inventory before release.
- **Relevant commits:** None for this increment.

## SEC-006 — Last-administrator invariant

- **Description:** Keep at least one active administrator across concurrent demotions/removals and commit the audit event atomically.
- **Severity:** Medium continuity/security risk.
- **Implementation status:** Firestore transaction path and process-local fallback guard were implemented earlier; emulator transaction tests were added in this increment.
- **Verification status:** All five Firestore emulator tests passed under Node `v24.12.0`, Java Temurin `21.0.13.1`, local Firebase CLI `15.13.0`, and Firestore emulator `1.20.4`. Coverage includes concurrent demotion/removal, sole-admin rejection, stale reduction, audit rollback, church isolation, and recovery promotion/count. The CI workflow remains pinned to `firebase-tools@14.4.0`; local verification used the installed 15.13.0 CLI and should be repeated by CI on its pinned version.
- **Deployment status:** Not deployed.
- **Dependencies:** CI Firestore emulator verification on the workflow-pinned Firebase CLI; documented distributed fallback limits.
- **Acceptance:** Concurrent operations cannot leave an active church without an administrator; transaction retries recalculate counts; successful mutations and audit records commit together.
- **Source evidence:** `authService.js`, `server/adminTransactions.firestore.test.js`, `server/accountTeamLeads.test.js`.
- **Owner:** Unassigned; requires assignment.
- **Blockers:** No local emulator blocker remains. CI confirmation on its pinned CLI and full repository regression are still pending.
- **Relevant commits:** None for this increment.

## SEC-007 — Existing pending administrator invitation audit

- **Description:** Provide a read-only audit of pending admin invites without exposing invite tokens, emails, or credentials.
- **Severity:** Medium operational review priority.
- **Implementation status:** Read-only script and synthetic summarizer are prepared. No invitation was queried in production.
- **Verification status:** Synthetic audit and loopback-endpoint refusal tests passed. No real Firestore emulator dataset or production data was inspected.
- **Deployment status:** Not deployed; script runs locally only.
- **Dependencies:** Authorized administrator review for any flagged invite; historical evidence may not prove whether role selection was explicit.
- **Acceptance:** Report church/invite IDs, dates, initiator, status, role, evidence, and review reason only; never mutate invitations or automatically classify/revoke them.
- **Source evidence:** `scripts/audit-pending-admin-invites.js`, `server/pendingAdminInviteAudit.js`, `server/pendingAdminInviteAudit.test.js`.
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Historical explicit-role telemetry may be unavailable; authorized review remains manual.
- **Relevant commits:** None for this increment.

## SEC-008 — Database and storage security evidence

- **Description:** Verify deployed Firestore, RTDB, CouchDB, object storage, and provider authorization rather than infer safety from source configuration.
- **Severity:** High evidence priority; includes potential cross-tenant exposure.
- **Implementation status:** Source inventory exists; no deployment evidence changed.
- **Verification status:** No live service or production policy was accessed.
- **Deployment status:** Unknown; no deployment performed.
- **Dependencies:** Authorized operations owner and redacted configuration/test evidence.
- **Acceptance:** Rules, claims, database grants, storage policies, session topology, and deployed version are captured and tested in isolated environments.
- **Source evidence:** [database authorization evidence](database-authorization-evidence.md), [deployment evidence checklist](deployment-evidence-checklist.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** No authorized deployment evidence supplied.
- **Relevant commits:** None for this increment.

## SEC-009 — Active-stream authorization

- **Description:** Use one authenticated Teams/Services SSE lifecycle, minimize invalidation data, and revalidate current authority before protected delivery.
- **Severity:** High.
- **Implementation status:** Shared source lifecycle, independent Services authorization, generic protected invalidations, atomic per-family counters, cross-instance listener sharing, bounded retry/coalescing, and client checkpoint-after-success recovery are implemented. A same-instance update for one schedule carries only its ID to the broad Teams channel and refreshes selected schedule detail; multiple IDs, unselected schedules, structural/deletion changes, and cross-instance revisions without resource IDs use the broader authorized bootstrap fallback.
- **Verification status:** Shared lifecycle/transport/route tests passed (18/18), including targeted schedule projection, duplicate suppression, and mixed-family origin handling; the selected-schedule client state suite passed (37/37), including stale detail after a local edit; Services-only API stream authorization passed; full `server/teamsApi.test.js` passed (320 passed, 2 skipped); two-instance Firestore stream tests passed (2/2); admin Firestore transactions passed (5/5); focused client streaming/Services/Teams tests passed (277/277 plus authenticated stream utility 6/6); Board-only/account/navigation/route/client suites passed (315 focused tests); `App`, `GlobalInfo`, and `ControllerInfo` passed (139/139); client lint and TypeScript passed. The browser board-controller fixture could not run because Vite/esbuild hit the workspace filesystem boundary before browser launch. The full repository server suite and broad browser/Electron regression are not verified.
- **Targeted refresh and performance status:** The Service Plan Editor/viewer refreshes only the active plan; Teams shares one Services summary read and refreshes templates through the Services stream. Teams requests only selected schedule detail for a single known same-instance schedule update; the broad authorized fallback remains for other events. Mocked incremental counts after page load measured one selected-schedule event at 0 bootstrap + 1 detail request, versus 1 bootstrap + 1 detail for a multi-schedule fallback. A mocked 100-event mixed-family burst emitted 1 Firestore `set`; the two-instance emulator test observed fewer than 40 writes for 40 mixed events. These are reproducible checks, not representative workload measurements. Authorization/Firestore reads, contention, payload sizes, latency, and refresh frequency across multiple subscribers were not measured.
- **Access-loss behavior:** Explicit revocation and confirmed 403 clear the affected Teams or Services state and invalidate pending results. Stream 401 uses the existing single recovery flow; connectivity/5xx failures preserve authorized state and retry. Account/church identity changes reset scoped state. A disconnected device cannot be remotely wiped.
- **Deployment status:** Not deployed.
- **Dependencies:** Existing authoritative membership/device and Services-view helpers; Firestore emulator verification is complete locally but CI confirmation on its pinned CLI remains. No permission-version shortcut is introduced.
- **Acceptance:** Teams and Services receive only authorized minimum invalidations; schedule identifiers are limited to broad Teams viewers and never included in the cross-instance revision document. Independent revisions survive missed snapshots and reconnect; each family checkpoint follows a successful authorized refresh; confirmed access loss clears affected state and stale responses cannot restore it. Production behavior and measured workload performance remain release evidence, not inferred source guarantees.
- **Source evidence:** `server/authenticatedSseRoute.js`, `server/teamsStreamRoute.js`, `server/teamsAuthHandlers.js`, `server/teamsSse.js`, `client/src/utils/authenticatedSse.ts`, `client/src/pages/Services/useServicePlanLiveSync.ts`, `client/src/pages/Teams/hooks/useTeamsLiveSync.ts`, [stream containment](active-stream-containment.md).
- **Owner:** Unassigned; assign a performance/release evidence owner.
- **Blockers:** Representative workload measurements; board-only browser/Electron acceptance; broad repository regression. Cross-instance Teams revisions intentionally omit schedule IDs and therefore use the broad fallback. Residual event race is the interval after a successful authoritative check and before the generic event write. Timezone revision SSE was reviewed and left unchanged because it sends only a narrow settings revision to church members/displays and does not carry Teams or Services projections.
- **Relevant commits:** None for this increment.

## AUTH-001 — Centralized permission evaluator

- **Description:** Implement a deny-by-default evaluator for subject, capability, resource ownership/state, scope, restrictions, and expiry.
- **Priority:** High; future foundation.
- **Implementation status:** Not started by design. The board policy is a narrow compatibility function, not the evaluator.
- **Verification status:** Not applicable; no evaluator implementation.
- **Deployment status:** Not deployed.
- **Dependencies:** Approved authorization contract, stable grant representation, migration and test strategy.
- **Acceptance:** Each matching grant keeps capability and scope associated; authoritative current state is evaluated at request/transaction time.
- **Source evidence:** [authorization contract](authorization-contract.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Separate implementation increment.
- **Development readiness:** Under the requested complete-before-AUTH-001 sequence, this increment is not ready to close because representative workload evidence, Board-only browser/Electron acceptance, broad repository regression, and CI-pinned emulator confirmation remain open. Once those development gates are completed or explicitly rescoped, SEC-001/SEC-008 production cutover is not a prerequisite for isolated AUTH-001 development.
- **Relevant commits:** None.

## AUTH-002 — Durable authentication and sessions

- **Description:** Resolve production session persistence, multi-instance behavior, expiry, logout, and revocation semantics.
- **Priority:** High operational foundation.
- **Implementation status:** Not started in this increment.
- **Verification status:** Existing source assessment only.
- **Deployment status:** Unknown; no live configuration inspected.
- **Dependencies:** Deployment topology and platform owner decision.
- **Acceptance:** Documented durable session/credential model with tested restart, cross-instance, logout, CSRF, and revocation behavior.
- **Source evidence:** [session architecture recommendation](session-architecture-recommendation.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Operations topology and storage decision.
- **Relevant commits:** None.

## AUTH-003 — Scoped schedule mutation prototype

- **Description:** Prototype team/category/position-scoped schedule writes with commit-time authorization, expected-cell checks, and idempotency.
- **Priority:** High; future authorization phase.
- **Implementation status:** Not started in this increment; current team-wide schedule behavior is unchanged.
- **Verification status:** Prior source-level design only; no new scoped mutation test.
- **Deployment status:** Not deployed.
- **Dependencies:** AUTH-001, stable category entities, migration plan.
- **Acceptance:** Mixed unauthorized batches reject atomically; current grant/resource ownership is bound through transaction commit; undo/redo is reauthorized.
- **Source evidence:** [schedule mutation prototype](schedule-mutation-prototype.md), [mutation architecture](mutation-architecture.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Separate implementation increment.
- **Relevant commits:** None.

## AUTH-004 — Permission migration infrastructure

- **Description:** Safely migrate legacy role/team-lead fields into durable grants with dry-run, conflict reporting, rollback, and audit.
- **Priority:** High before evaluator rollout.
- **Implementation status:** Not started.
- **Verification status:** Not verified.
- **Deployment status:** Not deployed.
- **Dependencies:** AUTH-001, owner-approved mapping, stable entity IDs.
- **Acceptance:** Idempotent migration preserves current access, reports ambiguous records, supports rollback, and does not infer authority from labels.
- **Source evidence:** [migration roadmap](migration-roadmap-and-acceptance.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Grant model and product mapping are not implemented.
- **Relevant commits:** None.

## TEAM-001 — Stable category entities

- **Description:** Replace free-text position grouping labels with stable church/team-owned categories.
- **Priority:** High prerequisite for scoped leadership.
- **Implementation status:** Not started.
- **Verification status:** Existing source audit only.
- **Deployment status:** Not deployed.
- **Dependencies:** AUTH-001 and migration report for ambiguous legacy labels.
- **Acceptance:** Stable IDs, ownership, lifecycle, revisions, and server-validated position references; ambiguous labels do not broaden access.
- **Source evidence:** [authorization contract](authorization-contract.md), `client/src/api/authTypes.ts`.
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Separate category migration increment.
- **Relevant commits:** None.

## TEAM-002 — Category and position leadership

- **Description:** Assign category/position leaders and authorize only their matching schedule, roster, and mutation projections.
- **Priority:** High privacy/authorization work.
- **Implementation status:** Not started.
- **Verification status:** Not verified.
- **Deployment status:** Not deployed.
- **Dependencies:** AUTH-001, AUTH-003, TEAM-001.
- **Acceptance:** No cross-category draft, contact, availability-reason, or write access; moves and revocations are rechecked at commit.
- **Source evidence:** [authorization contract](authorization-contract.md), [data and revocation](data-and-revocation.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Stable categories and evaluator are prerequisites.
- **Relevant commits:** None.

## SVC-001 — Service-type permissions

- **Description:** Scope service planning, participants, equipment, and live service operation independently by service type.
- **Priority:** Medium/high product and privacy work.
- **Implementation status:** Not started.
- **Verification status:** Existing source audit only.
- **Deployment status:** Not deployed.
- **Dependencies:** AUTH-001 and service-type ownership model.
- **Acceptance:** Services authority does not imply Teams schedule writes or expose unrelated volunteer details.
- **Source evidence:** [authorization contract](authorization-contract.md), F-09 in [findings](findings.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Separate implementation increment.
- **Relevant commits:** None.

## VOL-001 — Volunteer permissions and privacy

- **Description:** Define privacy-safe volunteer, contact, availability, qualification, and self-service projections.
- **Priority:** High privacy work.
- **Implementation status:** Not started as a unified capability model.
- **Verification status:** Existing source inventory only.
- **Deployment status:** Not deployed.
- **Dependencies:** AUTH-001 and scoped leadership capabilities.
- **Acceptance:** Private availability reasons and unrelated volunteer data remain unavailable; contact exposure and mutation rights are independently granted.
- **Source evidence:** [data and revocation](data-and-revocation.md), [authorization contract](authorization-contract.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Capability and field policy design.
- **Relevant commits:** None.

## UI-001 — Permission management experience

- **Description:** Manage effective access, grants, inheritance, expiry, delegation, and review in the account UI.
- **Priority:** High usability/security work.
- **Implementation status:** Partial. Account/invite sheets support the independent Board Moderation capability; no general grants UI is implemented.
- **Verification status:** Focused Account tests passed; full suite and browser/Electron review pending.
- **Deployment status:** Not deployed.
- **Dependencies:** AUTH-001 and an approved grants schema.
- **Acceptance:** Show effective and inherited grants, preserve unrelated access, support explicit revocation/review, and explain conflicts safely.
- **Source evidence:** `client/src/pages/Account`, [authorization contract](authorization-contract.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** General evaluator/grant model is not implemented.
- **Relevant commits:** None for this increment.

## NOTIF-001 — Permission-aware notifications

- **Description:** Revalidate notification recipients and content against current grant, consent, and resource scope at send time.
- **Priority:** Medium/high privacy work.
- **Implementation status:** Not started as a permission-aware delivery contract.
- **Verification status:** Existing notification behavior tests do not establish the future scoped model.
- **Deployment status:** Not deployed.
- **Dependencies:** AUTH-001, VOL-001, TEAM-002, SVC-001.
- **Acceptance:** Queued notifications do not disclose data after access revocation; recipients, consent, and message fields match current scope.
- **Source evidence:** [authorization contract](authorization-contract.md), [data and revocation](data-and-revocation.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Future grants and field-level notification policies.
- **Relevant commits:** None.
