# Permissions Implementation Tracker

**Updated:** 2026-12-04 (America/New_York)
**Checkout:** `worship-sync-4`, branch `in-progress-4`  
**Phase 0 starting HEAD:** `755d53d576e8617ed0a030e3a62700f2c5e37595`
**Integration branch:** `staging` (this branch descends from the existing shared base and has not been merged).
**Deployment status:** No deployment or production data/configuration access was performed.

Implementation progress is separate from security severity. A Critical or High finding remains open at that severity until its acceptance criteria and operational evidence are satisfied.

## Closeout classification

- **Existing production security exposure:** SEC-001 remains Critical because `/api/getDbSession` still issues the shared CouchDB identity and direct PouchDB replication can bypass tenant policy. SEC-002's REST projection does not close that independent database path. SEC-008 does not assert a confirmed exposure; it records missing deployment evidence.
- **Feature-specific release blockers:** SEC-001 blocks release of any feature whose confidentiality depends on CouchDB tenant isolation. SEC-003 board-only account acceptance and paired-workstation compatibility remain application release evidence. Production release decisions must be made per affected feature and boundary.
- **Development blockers:** No open source dependency blocks isolated AUTH-001 development. Focused source tests, Firestore emulator coverage, client lint/type-check, and Electron build passed locally. GitHub Checks run `47297223970` passed all four client Jest shards, lint/type-check, Electron and Heroku builds, and the RTDB emulator check; the full Firestore-emulator server job was canceled after about 20 minutes while tests were still passing and produced no final summary. The broad local sequential server runner also did not complete after repeated Firebase OAuth token fetch failures. Neither broad run is reported as passing. Outstanding production evidence does not indefinitely block AUTH-001 or independently safe production fixes.
- **Unverified deployment configuration:** SEC-008 remains open until authorized review covers deployed Firebase rules/claims and the relevant storage-provider policies. No production or staging console was accessed.
- **Deferred improvements:** Representative production-shaped performance, cross-instance targeted schedule detail, and authorization-revision propagation reliability remain tracked work. Do not expand Phase 0 into transport redesign.
- **Production feature policy:** New granular AUTH-001 functionality stays behind production-disabled feature flags until its boundaries, migration, and release criteria have passed review.

## Existing Phase 0 commit map

- `465f31a49` (`docs: start perms`): authorization architecture, initial findings, route/evidence inventory, and migration acceptance baseline (SEC-001 through SEC-009 and AUTH roadmap).
- `ddfeef55c` (`fix: harden Phase 0 security boundaries`): retires the arbitrary CouchDB `/db` proxy while documenting the remaining shared `/api/getDbSession` identity (SEC-001); adds board REST ownership/projection and owner credentials (SEC-002); adds board mutation origin/CSRF controls (SEC-004).
- `633b3a306` (`docs: record Phase 0 security readiness`): evidence checklists and status/compatibility plans for SEC-001 through SEC-008 and AUTH sequencing.
- `ebb5e3a59` (`feat: Improve permissions for board and security`): independent Board Moderation and route/nav compatibility (SEC-003); safe invite defaults and final-admin protections (SEC-005/006); pending-admin-invite audit (SEC-007); shared active-stream/revision groundwork (SEC-009).
- `755d53d57` (`chore: phase 0`): expands Teams/Services stream lifecycle, cross-instance revisions, current-access delivery checks, stale-result fencing, and scoped refresh/reconnect behavior (SEC-009); updates the acceptance and implementation tracker.
- `830eb1fb` (`fix: preserve restricted caches on auth outages`): adds reusable tri-state authorization and structured temporary-failure classification; separates principal resolution from deterministic capability evaluation; implements the approved 24-hour Teams/Services restricted-cache freshness policy, SSE renewal, expiry hiding, and stale-response fencing; adds regression and isolated performance diagnostics (SEC-009).
- `fe0f8452` (`test: align closeout client regression fixtures`): updates board-route and account expectations for independent Board Moderation (SEC-003); aligns Teams/Services plan fixtures with the current authorization-scoped summary context and makes Canva cancellation timing deterministic (SEC-009 regression coverage).
- `d261e0f4` (`docs: record Phase 0 closeout evidence`): records completed local evidence and limitations, the two emulator-required API tests, browser/Electron handoff, owner operations checklist, and the AUTH-001 contract. No AUTH-001 implementation or production configuration was changed.
- **This tracker follow-up:** Records the final CI cancellation result and maps the test-fixture follow-up to SEC-003/SEC-009.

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
- **Source evidence:** `server.js`, `client/src/boards/BoardSyncContext.tsx`, [critical finding](critical-finding-couchdb-proxy.md), [database evidence](database-authorization-evidence.md), [branch compatibility plan](couchdb-branch-compatibility.md), [owner operations checklist](owner-operations-checklist.md).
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
- **Verification status:** Board-only route, global-context, Home/navigation, Account, BoardSync, BoardPage, BoardController, route-access, and owner-credential focused client suites passed (315 tests across the two focused runs). Server app-session, effective policy, board routes, destructive-route guards, and invitation/access suites passed. Browser/Electron account acceptance could not be performed: the browser automation host is unavailable, the visible Electron process belongs to `worship-sync-2`, and no board-only test account is available in this checkout. `npm run build:electron --prefix client` completed successfully, but does not substitute for running the required account flows. The browser fixture also failed before launch because Vite/esbuild could not traverse the sandboxed parent directory and then could not resolve package files. These results establish application-layer behavior, not the CouchDB boundary.
- **Deployment status:** Not deployed.
- **Dependencies:** SEC-001 remains a board-data boundary dependency; later migration into AUTH-001.
- **Acceptance:** Admin, Full human Controller, eligible Full workstation, or explicit human grant can moderate in their own church; explicit grant alone cannot create/reset/delete/configure boards or enable unrelated application areas.
- **Source evidence:** `server/boardAccessPolicy.js`, `server/appSessionGuards.js`, `authService.js`, `client/src/pages/Account`, `client/src/utils/sessionRouteAccess.ts`, `client/src/pages/BoardController.tsx`, [authorization contract](authorization-contract.md), [board-only manual acceptance](board-only-manual-acceptance.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Browser/Electron board-only acceptance and direct database confidentiality remain outstanding. The shared Couch identity is a SEC-001 release blocker. Invitation create/edit/acceptance is covered by focused local tests.
- **Relevant commits:** `ebb5e3a59` (implementation), `fe0f8452` (route and account regression fixtures).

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
- **Verification status:** All five Firestore admin-transaction emulator tests passed under Node `v24.12.0`, Java Temurin `21.0.13.1`, repository-pinned Firebase CLI `14.4.0`, and Firestore emulator `1.19.8`. Coverage includes concurrent demotion/removal, sole-admin rejection, stale reduction, audit rollback, church isolation, and recovery promotion/count. CI uses the same CLI version.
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
- **Severity:** High evidence gap; no vulnerability is confirmed by the missing evidence alone.
- **Implementation status:** Source inventory exists; no deployment evidence changed.
- **Verification status:** No live service or production policy was accessed.
- **Deployment status:** Unknown; no deployment performed.
- **Dependencies:** Authorized operations owner and redacted configuration/test evidence.
- **Acceptance:** Rules, claims, database grants, storage policies, session topology, and deployed version are captured and tested in isolated environments.
- **Source evidence:** [database authorization evidence](database-authorization-evidence.md), [deployment evidence checklist](deployment-evidence-checklist.md), [owner operations checklist](owner-operations-checklist.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** No authorized deployed Firebase or relevant storage-provider policy evidence supplied. Do not classify this evidence gap alone as a confirmed vulnerability.
- **Relevant commits:** None for this increment.

## SEC-009 — Active-stream authorization

- **Description:** Use one authenticated Teams/Services SSE lifecycle, minimize invalidation data, and revalidate current authority before protected delivery.
- **Severity:** High.
- **Implementation status:** Shared source lifecycle, independent Services authorization, generic protected invalidations, atomic per-family counters, cross-instance listener sharing, bounded retry/coalescing, and client checkpoint-after-success recovery are implemented. A same-instance update for one schedule carries only its ID to the broad Teams channel and refreshes selected schedule detail; multiple IDs, unselected schedules, structural/deletion changes, and cross-instance revisions without resource IDs use the broader authorized bootstrap fallback.
- **Verification status:** The tri-state route/stream regression group passed 26/26, covering connected revocation, Firestore lookup timeout, temporary authorization-service failure, disconnected revocation followed by reconnect, authentication recovery/denial, and stale-result fencing. The focused lease/stream/Services/Current Service Viewer client group passed 103/103; `TeamsAndServices.test.tsx` passed 142/142. The CI-failure follow-up suites passed 54/54 locally; all four GitHub client Jest shards passed on run `47297223970`. Client lint, TypeScript, Electron and Heroku builds, and the RTDB emulator check also passed in that run. Firestore emulator suites passed 7/7 locally under Node `v24.12.0`, Java 21, CLI `14.4.0`, and emulator `1.19.8`; the selected Teams API emulator regression group passed 16/16. The full GitHub Firestore-emulator server step was canceled after about 20 minutes while still printing passing tests, with no final suite summary. The broad local sequential `npm run test:server` run also did not complete after repeated Firebase OAuth token failures. Neither broad run is reported as passing.
- **Targeted refresh and performance status:** Client request-count fixtures assert one selected-schedule event uses 0 bootstrap + 1 targeted detail request, and a broader multi-schedule invalidation uses 1 bootstrap + 1 detail request. Isolated in-memory handler fixtures measured: 2-schedule full REST bootstrap 4,144 response bytes / 1.47 ms versus summarized bootstrap 4,294 bytes / 0.53 ms; 3-schedule, 2-team overlapping targeted detail 2,115 bytes / 0.34 ms (2 schedules hydrated); 2-cell assignment batch with one concurrent edit 571 request bytes / 1,496 response bytes / 1.97 ms (one accepted, one skipped). The small summary fixture was 150 bytes larger, so it does not demonstrate a payload reduction at that size. A 100-event mixed-family coalescer fixture (10 ms configured window) produced 1 Firestore `set`, preserved all 3 families, and observed flush at 41.65 ms. The 2-instance Firestore fixture used 4 concurrent streams and 40 mixed-family events: 1 successful Firestore set write, 75.27 ms burst-to-checkpoint, at most 1 listener per instance, and missed-change recovery on reconnect. These are isolated local fixtures, not deployed or production-shaped latency guarantees. Route tests count one authorization resolution at admission and a second before the first protected event; reads, aggregate authorization cost under load, contention, network transfer, and real assignment-change refresh latency were not measured.
- **Skipped API tests:** `Firestore member revision writes keep ready volunteer contact indexes current` skips without the Firestore emulator (`Requires Firestore emulator for the transactional contact-index path`); it covers privacy-sensitive contact-index consistency, ownership, and credential recovery and should remain enabled in emulator CI. `Phase 3C schedule SMS review uses current Team access and never sends` skips without the Firestore emulator (`Requires Firestore emulator for personal links`); it covers scoped team authorization, consent/eligibility, and send suppression and should remain enabled in emulator CI. Both passed when selected under the local Firestore emulator; they are not unresolved test defects.
- **Access-loss behavior:** Explicit revocation and confirmed 403 clear the affected Teams or Services state and invalidate pending results. Stream 401 uses the existing single recovery flow; connectivity/5xx failures preserve authorized state and retry. Account/church identity changes reset scoped state. A disconnected device cannot be remotely wiped.
- **Deployment status:** Not deployed.
- **Dependencies:** Existing authoritative membership/device and Services-view helpers; local Firestore emulator verification passed with the CI-pinned CLI. No permission-version shortcut is introduced.
- **Acceptance:** Teams and Services receive only authorized minimum invalidations; schedule identifiers are limited to broad Teams viewers and never included in the cross-instance revision document. Independent revisions survive missed snapshots and reconnect; each family checkpoint follows a successful authorized refresh; confirmed access loss clears affected state and stale responses cannot restore it. Production behavior and measured workload performance remain release evidence, not inferred source guarantees.
- **Source evidence:** `server/authenticatedSseRoute.js`, `server/teamsStreamRoute.js`, `server/teamsAuthHandlers.js`, `server/teamsSse.js`, `client/src/utils/authenticatedSse.ts`, `client/src/pages/Services/useServicePlanLiveSync.ts`, `client/src/pages/Teams/hooks/useTeamsLiveSync.ts`, [stream containment](active-stream-containment.md).
- **Owner:** Unassigned; assign a performance/release evidence owner.
- **Blockers:** Broader repository regression/CI confirmation; board-only browser/Electron account acceptance; owner SEC-001 operation/evidence. The local measurements do not establish representative workload performance. Cross-instance Teams revisions intentionally omit schedule IDs and therefore use the broad fallback. A residual event race remains between a successful current-authority check and writing the generic event. Timezone revision SSE was reviewed and left unchanged because it carries only a narrow settings revision, not Teams or Services projections.
- **Relevant commits:** `755d53d57`, `830eb1fb`, and `fe0f8452` (stream lifecycle, authorization freshness, and regression coverage).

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
- **Development readiness:** Phase 0 source fixes, focused client/server regressions, emulator coverage, client lint/type-check, and Electron build are complete locally. Proceed directly to isolated AUTH-001 development while draft-PR CI and manual board-only acceptance are completed.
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
