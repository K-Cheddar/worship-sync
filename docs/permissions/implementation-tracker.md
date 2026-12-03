# Permissions Implementation Tracker

**Updated:** 2026-12-03 (America/New_York)  
**Checkout:** `worship-sync-4`, branch `in-progress-4`  
**Base HEAD:** `633b3a30624a9cf8182233bdd63eee1ced8da396`  
**Commit status:** No commits created for this increment; current changes are uncommitted.  
**Deployment status:** No deployment or production data/configuration access was performed.

Implementation progress is separate from security severity. A Critical or High finding remains open at that severity until its acceptance criteria and operational evidence are satisfied.

## SEC-001 — CouchDB tenant isolation

- **Description:** Eliminate shared CouchDB authority and direct database access that bypasses church-scoped application policy.
- **Severity:** Critical; production release blocker.
- **Implementation status:** Partially remediated in earlier source work. Arbitrary `/db` proxy access is retired, but the shared Couch identity and direct PouchDB replication remain.
- **Verification status:** The earlier HTTP containment tests are source evidence only. No isolated CouchDB integration or hostile-client test was run in this increment.
- **Deployment status:** Not deployed; live grants and configuration are unknown.
- **Dependencies:** Reviewed tenant-scoped CouchDB architecture; compatible client migration; authorized operations evidence.
- **Acceptance:** Raw client credentials cannot read/write across tenants or bypass board, content, and resource projections; validators and database grants enforce ownership.
- **Source evidence:** `server.js`, `client/src/boards/BoardSyncContext.tsx`, [critical finding](critical-finding-couchdb-proxy.md), [database evidence](database-authorization-evidence.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Shared Couch identity and direct replication path remain an independent Critical gap.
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
- **Verification status:** Focused policy, app-session, board-route, Account, Home, direct-route, and BoardPage suites passed under Node 24; the focused client batch passed 160 tests. Client lint and type-check passed. The full client Jest run did not finish after no progress output. Browser/Electron board-only workflows and full repository server checks remain outstanding.
- **Deployment status:** Not deployed.
- **Dependencies:** SEC-001 remains a board-data boundary dependency; later migration into AUTH-001.
- **Acceptance:** Admin, Full human Controller, eligible Full workstation, or explicit human grant can moderate in their own church; explicit grant alone cannot create/reset/delete/configure boards or enable unrelated application areas.
- **Source evidence:** `server/boardAccessPolicy.js`, `server/appSessionGuards.js`, `authService.js`, `client/src/pages/Account`, `client/src/utils/sessionRouteAccess.ts`, `client/src/pages/BoardController.tsx`, [authorization contract](authorization-contract.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** End-to-end browser/Electron verification and broader server regression. Invitation create/edit/acceptance is covered by focused local tests.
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
- **Verification status:** Five emulator-only test cases cover concurrent/stale reductions, final-admin rejection, audit write/rollback, church boundaries, and the recovery promotion/count path. The run was attempted but Firebase CLI could not spawn Java (`java` is unavailable), so no emulator result is claimed.
- **Deployment status:** Not deployed.
- **Dependencies:** Firestore emulator; documented distributed fallback limits.
- **Acceptance:** Concurrent operations cannot leave an active church without an administrator; transaction retries recalculate counts; successful mutations and audit records commit together.
- **Source evidence:** `authService.js`, `server/adminTransactions.firestore.test.js`, `server/accountTeamLeads.test.js`.
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Actual Firestore emulator run is a required gate.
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

- **Description:** Replace full schedule SSE payloads with minimal invalidations and revalidate current broad Teams authorization before delivery.
- **Severity:** High.
- **Implementation status:** Implemented in source: fresh membership/device resolution at admission, heartbeat and event delivery; 25-second revalidation; 15-minute maximum lifetime; opaque scoped invalidations; Firestore revision bridge across instances; client REST refresh, debounce, in-flight coalescing, stale-response generation checks, and local data clearing on revoke.
- **Verification status:** Focused Node 24 route/transport/Teams API and protected REST cache-header tests passed; the full Teams API file passed 320 tests with 2 skipped. Controller plan source and Service Plan editor tests passed (187), stream hooks and Teams state passed (53), and client lint/type-check passed. Repository-wide checks remain network-blocked. Emulator event propagation, read/write counts, refresh volume/latency, and production behavior are unmeasured.
- **Deployment status:** Not deployed.
- **Dependencies:** Firestore emulator for bridge verification; current broad Teams REST authorization.
- **Acceptance:** No schedule/roster/private payload is sent on Teams stream; denied/expired/revoked subscriber fails closed; each refresh uses current REST authorization; stale responses cannot restore cleared data.
- **Source evidence:** `server/teamsStreamRoute.js`, `server/teamsSse.js`, `client/src/boards/useTeamsLiveSync.ts`, `client/src/pages/Teams/hooks/useTeamsPageState.ts`, [stream containment](active-stream-containment.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Emulator and performance measurements; bounded residual race is between current authorization lookup and subsequent event write.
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
