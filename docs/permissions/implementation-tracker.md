# Permissions Implementation Tracker

**Updated:** 2026-12-10 (America/New_York)
**Checkout:** `worship-sync-4`, branch `in-progress-4`  
**Phase 0 starting HEAD:** `755d53d576e8617ed0a030e3a62700f2c5e37595`
**Integration branch:** `staging` (this branch descends from the existing shared base and has not been merged).
**Deployment status:** No deployment or production data/configuration access was performed.

Implementation progress is separate from security severity. A Critical or High finding remains open at that severity until its acceptance criteria and operational evidence are satisfied.

## Closeout classification

- **Existing production security exposure:** SEC-001 remains Critical because `/api/getDbSession` still issues the shared CouchDB identity and direct PouchDB replication can bypass tenant policy. SEC-002's REST projection does not close that independent database path. SEC-008 now records owner-supplied Firestore and RTDB rules evidence plus local emulator results; deployed project/ruleset identity and other providers remain unverified, and no RTDB vulnerability is inferred beyond the supplied rules.
- **Feature-specific release blockers:** SEC-001 blocks release of any feature whose confidentiality depends on CouchDB tenant isolation. SEC-003 board-only account acceptance and paired-workstation compatibility remain application release evidence. Production release decisions must be made per affected feature and boundary.
- **Development blockers:** Current work has focused local Firestore emulator evidence using the cached emulator, but full pushed-commit Checks for AUTH-004 and TEAM-002 are still pending. The browser preview for the three responsive UI options has been inspected locally. Outstanding production evidence does not indefinitely block isolated authorization development.
- **Unverified deployment configuration:** SEC-008 remains open until an authorized owner verifies the supplied screenshots against the deployed project, confirms current credentials/claims, and reviews CouchDB/storage-provider policies. No production or staging console was accessed.
- **Deferred improvements:** Representative production-shaped performance, cross-instance targeted schedule detail, and authorization-revision propagation reliability remain tracked work. Do not expand Phase 0 into transport redesign.
- **Production feature policy:** Granular AUTH-001 enforcement stays disabled in production unless both `AUTHZ_GRANULAR_ENFORCEMENT=true` and `AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED=true` are explicitly configured after review. No production config was changed.

## Existing Phase 0 commit map

- `465f31a49` (`docs: start perms`): authorization architecture, initial findings, route/evidence inventory, and migration acceptance baseline (SEC-001 through SEC-009 and AUTH roadmap).
- `ddfeef55c` (`fix: harden Phase 0 security boundaries`): retires the arbitrary CouchDB `/db` proxy while documenting the remaining shared `/api/getDbSession` identity (SEC-001); adds board REST ownership/projection and owner credentials (SEC-002); adds board mutation origin/CSRF controls (SEC-004).
- `633b3a306` (`docs: record Phase 0 security readiness`): evidence checklists and status/compatibility plans for SEC-001 through SEC-008 and AUTH sequencing.
- `ebb5e3a59` (`feat: Improve permissions for board and security`): independent Board Moderation and route/nav compatibility (SEC-003); safe invite defaults and final-admin protections (SEC-005/006); pending-admin-invite audit (SEC-007); shared active-stream/revision groundwork (SEC-009).
- `755d53d57` (`chore: phase 0`): expands Teams/Services stream lifecycle, cross-instance revisions, current-access delivery checks, stale-result fencing, and scoped refresh/reconnect behavior (SEC-009); updates the acceptance and implementation tracker.
- `830eb1fb` (`fix: preserve restricted caches on auth outages`): adds reusable tri-state authorization and structured temporary-failure classification; separates principal resolution from deterministic capability evaluation; implements the approved 24-hour Teams/Services restricted-cache freshness policy, SSE renewal, expiry hiding, and stale-response fencing; adds regression and isolated performance diagnostics (SEC-009).
- `fe0f8452` (`test: align closeout client regression fixtures`): updates board-route and account expectations for independent Board Moderation (SEC-003); aligns Teams/Services plan fixtures with the current authorization-scoped summary context and makes Canva cancellation timing deterministic (SEC-009 regression coverage).
- `d261e0f4` (`docs: record Phase 0 closeout evidence`): records completed local evidence and limitations, the two emulator-required API tests, browser/Electron handoff, owner operations checklist, and the AUTH-001 contract. No AUTH-001 implementation or production configuration was changed.
- **This tracker follow-up:** Records the AUTH-002B authentication corrections, local regression evidence, Capacitor compatibility investigation, and completed Checks workflow #537 on commit `8cbafd6a`.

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
- **Implementation status:** Source inventory is supplemented by an owner-supplied Firestore deny-all screenshot and RTDB rules screenshot transcription. The transcription is preserved as [deployed baseline evidence](database.rules.deployed-baseline.json); a hardened candidate and isolated emulator configs are separate files and are not referenced by `firebase.json`.
- **Verification status:** Local RTDB emulator suite passed against the captured baseline (3/3) and candidate (11/11). This verifies behavior of the supplied/transcribed rule content in the emulator, not which rules are currently deployed. The Firestore source remains deny-all and matches the supplied screenshot; this increment did not independently run a Firestore emulator test.
- **Deployment status:** Unknown; no deployment performed.
- **Dependencies:** Authorized operations owner and redacted configuration/test evidence.
- **Acceptance:** Partially met for the supplied Firestore and RTDB rule snapshots only. Rules, claims, database grants, storage policies, session topology, and deployed version still require authorized project verification and provider review.
- **Source evidence:** [database authorization evidence](database-authorization-evidence.md), [deployment evidence checklist](deployment-evidence-checklist.md), [owner operations checklist](owner-operations-checklist.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Verify owner screenshots against the deployed project, review issued Firebase claims and custom-token/session freshness, current client path compatibility, CouchDB grants, and relevant storage-provider policy. The candidate requires AUTH-002 membership/device revisions and instance ownership claims unavailable in current token issuance. Do not classify this evidence gap alone as a confirmed vulnerability.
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
- **Implementation status:** Implemented in this isolated increment. Added the 57-capability registry, deterministic tri-state evaluator, server context resolver boundary, legacy compatibility adapter, optional mismatch-only shadow recorder, strict feature flags, browser-facing UI-hint re-export, and optional shadow comparisons in representative Teams, Services, Controller, board and authenticated-stream paths. Legacy policy remains authoritative by default.
- **Verification status:** Shared evaluator, flags, adapters, route and stream focused tests passed locally; see closeout entry below for final counts and benchmark. RTDB baseline/candidate emulator coverage is recorded under SEC-008. Client lint/type-check/build and the broader server suite remain separate checks and are not implied by focused tests.
- **Deployment status:** Not deployed.
- **Dependencies:** AUTH-002 revision propagation and durable device/membership state, category entity migration, scoped mutation migrations, and route-by-route authorization adoption.
- **Acceptance:** Each matching grant keeps capability and scope associated; authoritative current state is evaluated at request/transaction time.
- **Source evidence:** [authorization contract](authorization-contract.md), `shared/authorization/`, `server/authorizationAdapter.js`, and `server/authorizationShadow.js`.
- **Owner:** Unassigned; requires assignment.
- **Blockers:** Not a production rollout. AUTH-002 and SEC-001 remain unresolved; category grants are not migrated to stable category records; representative integrations are shadow-only and incomplete.
- **Development readiness:** This authorized isolated increment is implemented locally with shadow mode default-off and production enforcement gated. Follow-on rollout still requires migration evidence and release approval.
- **Relevant commits:** Uncommitted on `in-progress-4`.

### AUTH-001 verification closeout (2026-12-05)

- **Pure evaluator, registry, flags, adapter, session, Board and stream tests:** **60 passed, 0 failed, 0 skipped** under Node 24.12.0. The generated matrix covers every registered capability, valid grant scope, exact target, declared inherited target, and denied sibling/unrelated target. Explicit tests cover additive unions, Camera Edit + Audio View not implying Audio Edit, tenant/ownership failures, moves, service-type restrictions, self identity, workstation/display mapping, board independence, temporary lookup failure, and malformed feature flags.
- **Existing account/Board/Teams/Services compatibility regression group:** **508 passed, 0 failed, 19 skipped** across 527 tests, including the Teams API suite (320 passed, 0 failed, 2 skipped). The 19 are reported as skips, not passes; Firebase-dependent cases remain conditional in the ordinary non-emulator run.
- **Client bridge:** **1/1 passed** using Node 24 with the repository `tsx` loader; it verifies the browser entry point resolves the same 57-capability registry and evaluator.
- **RTDB rules emulator:** Baseline **3/3**, candidate **11/11**. Full Controller publication, credits/timer/monitor transactions, scoped Music edits, view denial, stale membership/device revision, display projections, presence ownership, and parent/multi-location denials were exercised with synthetic identities.
- **Client static/build checks:** `npm run lint:check --prefix client`, `npm run type-check --prefix client`, and `npm run build --prefix client` passed. Vite emitted its existing large-chunk and mixed static/dynamic import warnings; output was still generated successfully.
- **Firestore emulator:** The selected admin-transaction and Teams SSE emulator tests did not run because the CLI could not download `cloud-firestore-emulator-v1.20.4.jar` from Google storage. The failure occurred before test startup; no result is claimed. This AUTH-001 code does not change Firestore rules or grant persistence.
- **Diff check:** `git diff --check` passed; Git emitted only expected working-tree line-ending notices.
- **Local synthetic benchmark:** 25,000 measured decisions per case after 2,000 warmup iterations, 25 batches: pure evaluator with 1 grant **1.29 μs p50 / 2.27 μs p95**; 100 grants **19.16 μs / 36.36 μs**; legacy mapping **1.68 μs / 2.59 μs**; legacy-only adapter **0.22 μs / 0.35 μs**; legacy plus shadow adapter **1.57 μs / 3.40 μs**. In a 25,000-decision repeated mismatch storm, one log was emitted and one dedupe key retained. These are local synthetic timings, not production latency guarantees.
- **Additional authorization reads:** The pure evaluator performs **zero** database reads. Source review of the selected shadow integrations found **zero additional auth lookups**: SSE reuses the principal from the existing authorization check; app-session guards reuse the already-resolved session; and team schedule detail reuses its existing bootstrap/access/canonical ownership result. The generic adapter benchmark made one mocked `resolveContext` call per decision; it did not connect to a database. No live or emulator Firestore read-count/latency measurement was possible in this environment.

## AUTH-002 — Durable authentication and sessions

- **Description:** Establish durable application authentication, membership/device revisions, and recoverable authorization propagation without enabling the candidate rules.
- **Priority:** High operational foundation.
- **Implementation status:** AUTH-002B session reliability and AUTH-002C credential lifecycle/authorization propagation are implemented and verified for isolated development. Production rollout remains partial: candidate RTDB client authority and granular enforcement remain disabled. AUTH-002B provides response-agnostic durable credential resolution, structured temporary-failure handling, server-authoritative seven-day idle/thirty-day absolute expiry, hourly activity-write throttling, cookie renewal at the HTTP boundary, bounded Electron credential handover, and OS-encrypted Electron credential storage. Firestore still stores only credential hashes. A legacy Express human session is upgraded before authenticated route admission. Membership/device revisions, outbox propagation and custom-token claims are implemented as described below.
- **AUTH-001 prerequisite corrections:** Compatibility decisions are tested as evaluated allow/deny results; unsupported and prototype-named capability values deny; shadow comparison returns unavailable/indeterminate when authoritative facts are missing and receives verified facts from selected guards; readiness retains its prior path by default and switches to the sibling path only when `VITE_MEDIA_PREPARATION_READINESS_PATH_VERSION=sibling` is set.
- **Verification status:** [Workflow #558](https://github.com/K-Cheddar/worship-sync/actions/runs/47903967314) passed all nine jobs on `bf3a821e`, including the full emulator-backed server suite (1,736/1,736, zero skipped), candidate RTDB rules (19/19), baseline RTDB rules (4/4), all four client Jest shards, lint/type checks, browser fixture, publication/presence emulator tests, and Heroku/Electron production builds and artifact scans. Earlier AUTH-002B focused evidence remains in its closeout subsection below.
- **Deployment status:** Not deployed. No live configuration or production data inspected or changed.
- **Confirmed sign-out cause:** `server.js` configures `express-session` without a store, so Express defaults to process-local MemoryStore. Restart/replacement loses that session map, and another instance cannot resolve it. Durable Firestore credentials now provide ordinary human API continuity independently of that map, subject to emulator/real-process verification. Temporary lookup errors now remain indeterminate/503 on the touched REST/SSE paths. Seven-day idle and thirty-day absolute limits, explicit revocation, inactive membership, and trusted-device revocation remain intentional access losses. No individual user incident, live Heroku topology, or provider configuration was inspected; other proposed causes remain unconfirmed.
- **Architecture decision:** Reuse hashed Firestore human credentials rather than adding a second session store or paid Redis. Web/PWA uses Secure HttpOnly cookie auth. Packaged Electron stores the credential through Electron `safeStorage` in the user-data directory and sends it via a narrowly exposed bearer bridge; rotation uses a same-user/device bounded handover. The current checkout has no Capacitor adapter; existing native storage on `origin/in-progress-2` was inspected and its compatibility contract is documented below. Workstation and display credential mechanisms remain independent.
- **Revision/propagation model:** Positive integer revisions use a legacy baseline of 1. Membership records include stable membership/church/user identity, active state, policy version and revision; device records include device/church identity, Firebase UID binding, active state, revision and output binding. Firestore mutation plus outbox write is atomic where implemented. RTDB delivery is asynchronous, retryable, idempotent, and cannot overwrite a newer revision; delivery failure remains visible in the durable outbox. Revocation is not immediate at the RTDB boundary: process crash/propagation delay leaves old signed Firebase ID tokens usable until the server-owned RTDB record changes. The worker's 10-second polling cadence is a backstop, not a verified latency guarantee.
- **SSE, offline, and Firebase limits:** Existing authenticated SSE authorization checks remain authoritative. Resolver revalidation no longer mutates cookies or writes activity; no revision-listener optimization or read reduction is implemented. Offline freshness policy is unchanged. Custom token claims contain membership/device revisions, but application-credential revision/revocation claims are not implemented; revoking an app credential does not immediately revoke an already-issued Firebase ID token. Token refresh after permission change, `instanceId` binding, server-side RTDB record readiness before token issue, Firebase emulator refresh behavior, and disconnected device/cache revocation are unverified/deferred. Candidate rules are not deployable from this increment.
- **Audit and residuals:** Implemented permission/admin/removal/recovery and device revocation records carry revision metadata; pairing audit remains a follow-up for transactional parity. Outbox retry status/error code is durably recorded. No retention/TTL policy or workload cost measurement exists yet. Actual restart and multi-instance Firestore credential verification passed in workflow #534. Packaged Electron, browser/PWA, paired-device and Capacitor acceptance and OAuth transaction continuity have not been exercised end to end.
- **Dependencies:** Development acceptance for AUTH-002B and AUTH-002C is complete. Production rollout still requires browser/Electron/mobile owner acceptance, staged client coordination, propagation readiness, SEC-001 CouchDB tenant isolation, and SEC-008 deployed-rule evidence.
- **Acceptance:** Complete for isolated development; not ready for strict RTDB candidate activation. Proceed to AUTH-003 as the next development increment. Keep production enforcement disabled until its release gates are completed.
- **Source evidence:** `authService.js`, `server/authorizationRevisions.js`, `server/authorizationOutboxWorker.js`, `server.js`, `client/src/api/auth.ts`, `client/src/context/globalInfo.tsx`, [`database-authorization-evidence.md`](database-authorization-evidence.md), [`session-architecture-recommendation.md`](session-architecture-recommendation.md), and [`media-preparation-readiness-rtdb-rules.md`](../media-preparation-readiness-rtdb-rules.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** AUTH-002C development checks passed in workflow #558. Browser/Electron/mobile owner acceptance and production-shaped performance remain release gates. Delayed `onDisconnect` ownership and unrelated Controller/presentation/monitor-settings/active-instance boundaries remain follow-ups. SEC-001 remains Critical and SEC-008 remains open independently.
- **Relevant commits:** AUTH-002B implementation and closeout commits are on `in-progress-4`; no deployment was made.

### AUTH-002B — Authentication reliability and credential migration

- **Implementation status:** Implemented on `in-progress-4`; the AUTH-002B development Checks gate passed in [workflow #537](https://github.com/K-Cheddar/worship-sync/actions/runs/47721456517). The admin transaction failures were caused by a handwritten authenticated-session fixture missing `auth.issuedAt`; lifecycle validation rejected the requests before the Firestore transaction (403), so transaction behavior was not reached. The fixture now models a valid issued session. Authorization, CSRF, final-admin protection and audit transaction checks remain intact. Temporary Firestore/network failures preserve a legitimate legacy session and return 503 `AUTHORIZATION_UNAVAILABLE`; confirmed invalid authentication is cleaned up, while confirmed permission loss remains an authorization denial. Credential resolution uses its authoritative snapshot to skip renewal transactions unless the hourly threshold and recent user activity make renewal due; due renewals recheck revocation and both expiry limits transactionally. Electron secure storage distinguishes present, missing, invalid and temporarily unavailable state, retries transient failures, retains legacy data until secure migration succeeds, and fences stale writes across windows through main-process serialization and revisions. Pouch projection refreshes immediately after a new invalidation while preserving retry backoff after read failures. Workflow contract aligns on Node 24, Java 21, Firebase CLI 14.4.0, required emulator mode and `demo-worshipsync`.
- **Verification status:** Local focused checks passed: server policy/session/bearer group **29 passed, 0 failed, 2 skipped**; the skips are Firebase custom-token signing without configured Admin credentials and the emulator-gated real-process test without a local emulator. Electron secure-storage/auth-storage **56/56**; Pouch projection **15/15 in five consecutive runs**; Controller outline-switch integration **31/31**; workflow contract **8/8**; client TypeScript check and `git diff --check` passed. Client lint passed after a lint-only assertion adjustment. [Workflow #534](https://github.com/K-Cheddar/worship-sync/actions/runs/47718634439) passed the focused Firestore work, while its broad server run found one stale removal assertion, corrected in `8cbafd6a`. In [workflow #537](https://github.com/K-Cheddar/worship-sync/actions/runs/47721456517), the focused emulator group passed **9/9** and the full server suite passed **1,708/1,709** (0 failures, 1 skip). The sole skip is `createSharedDataToken succeeds for valid human`, which requires Firebase Admin custom-token credentials not configured in CI; the emulator-gated restart and Firestore tests did run. All four client Jest shards, lint/type checks, Heroku/Electron builds, monitor-settings RTDB emulator, and aggregate `npm run checks` passed.
- **Firestore transaction root cause:** The prior four 403/zero-success results were caused by the invalid test session fixture, before transaction entry. The authenticated test session now includes a valid issuance timestamp. Workflows #529 and #534 confirm all five administrator Firestore transaction tests reached and passed their intended transaction paths. Authorization, CSRF, final-admin protection and audit transaction checks remain intact.
- **Legacy session outage behavior:** Added regression coverage for Firestore/network lookup outage, recovery using the same session, and permission denial preservation. A revoked durable cookie still cannot fall back to a stale legacy session.
- **Renewal operation counts:** The pre-snapshot code path issued a renewal transaction on each of ten ordinary requests. In the Firestore emulator integration group of [workflow #558](https://github.com/K-Cheddar/worship-sync/actions/runs/47903967314), **0** transaction calls were made for ten ordinary requests; one due renewal made **3** calls including the outbox claim and acknowledgement; two concurrent due renewals made **4** including one outbox claim and acknowledgement; and the revocation race made **1**. An expired absolute credential incurred **0** renewal transactions. SSE heartbeats remain excluded. These are test operation counts, not production latency or billing measurements.
- **Credential handover:** The seven-day ceiling remains because it matches the existing idle lifetime and allows an offline app to recover a stored replacement. The parent remains valid until child use confirms it; concurrent replacements converge on one pending child; expired/revoked parents cannot confirm; logout revokes the parent and pending child; independent sessions remain valid. Account and church switches receive independent credentials. The replacement preserves the original absolute deadline.
- **PouchDB regression:** The recurring mismatch came from a dirty-during-read projection being delayed by the one-second retry timer, leaving one projection temporarily stale after PouchDB had chosen its valid winning revision. New invalidations now trigger an immediate reread, while errors retain backoff and fresh invalidations preempt an existing retry. The assertion waits for both projections to equal the actual PouchDB winner; it does not force a revision winner.
- **Capacitor compatibility:** Existing native secure storage was inspected on origin/in-progress-2 (fa2cd381c, 33dd9c7f1, c7619968a, 892d1b53). Detailed implementation, server-origin contract gap, dependencies and Android/iOS acceptance are recorded in session-architecture-recommendation.md. Integration and physical-device acceptance remain combined mobile release requirements, not AUTH-002C development gates.
- **Deployment status:** Not deployed; no production data or configuration was accessed or modified. SEC-001 remains Critical and SEC-008 remains open.
- **Owner acceptance:** Browser/PWA: sign-in, legacy session upgrade, refresh/restart, tabs, cookie/CSRF, logout, church switch and outage recovery. Packaged Electron: prior-install secure migration, app/computer restart, account switch, logout and Controller/Board/Teams/Services access. Paired workstation/display: startup, kiosk, projector, monitor, stream, auxiliary/remote display, reconnect and independent revocation. For combined mobile releases, complete the documented Android/iOS acceptance. OAuth/desktop login restart boundaries and offline presentation behavior also need owner acceptance.
- **Performance status:** Instrumented emulator coverage specifies the renewal transaction counts above. Production-shaped latency, bootstrap reads, concurrency, SSE overhead and restart recovery remain unmeasured.
- **Browser fixture and restart-test corrections:** The volunteer fixture passed after it mounted the production Teams SSE route; the authorization lease is emitted by the stream's `authorization-verified` event, not the Teams bootstrap response. A first assertion expecting a bootstrap lease was removed. The concurrent activity test initially required the stored timestamp to equal the newest of two close requests; that contradicted the hourly write throttle. It now verifies the stored activity is one of the observed in-range concurrent values, while the policy test separately verifies older activity never moves the timestamp backward. Both corrections passed the real emulator group in workflow #534.
- **Full-regression correction:** Workflow #534's only broad server failure was in `server/volunteerIdentity.firestore.test.js`: removal intentionally marks the membership `removed` and writes an inactive revisioned outbox event rather than deleting the document. Commit `8cbafd6a` updates the race test to verify that status, revision, outbox event and claim cleanup. Workflow #537 reran the full suite and passed with that correction.
- **Blockers / next gate:** AUTH-002B's development gate passed and its credential/session guarantees remain in scope for AUTH-002C regression. AUTH-003 was not started. Candidate RTDB rules and granular enforcement remain disabled.


### AUTH-002C — Credential lifecycle and authorization propagation (closeout)

- **Implementation status:** The backfill initializes missing membership revisions, preserves valid device revisions, derives events from transaction-time authority, separates credential lifetime revisions from authority revisions, and stops checkpoint advancement on unresolved rows. Trusted-device authority is represented by a global server-owned RTDB record. The new restrictive-fence coordinator persists a Firestore operation/lease, installs an RTDB denial fence before supported restrictive mutations when RTDB is available, binds the fenced outbox event in the Firestore transaction, reconciles current Firestore authority before release, and can recover interrupted pre-commit operations. Token issuance checks matching pending fence scopes before signing and again before returning a hardened token. Committed mutation handlers expose pending propagation; workstation self-unlink now does so as well. Candidate rules deny client writes to authorization/fence records and include fence checks on protected paths. Client bootstrap refresh remains generation-checked and is triggered by visibility, online/reconnect, permission denial, and a refreshed authorization scope. Presence/readiness use server-derived runtime IDs and server freshness timestamps; bounded cleanup uses server timestamps and a transaction before deletion. Candidate rules remain separate from deployed rules.
- **Verification status:** Focused client suites passed **104/104** locally. [Checks run #552](https://github.com/K-Cheddar/worship-sync/actions/runs/47786109041) passed on **5f832bc9**: the client RTDB publication/presence emulator group **5/5**, the focused server integration group **9/9**, the Firestore/RTDB/Auth group **13/13** with **0 skipped**, baseline RTDB rules **3/3**, candidate rules **17/17**, and full server suite **1,736/1,736** with **0 skipped**. The run exercised revision-bound token issuance and an old-generation `onDisconnect` against a replacement instance. The healthy fence measurement was **98 ms**, with **6 Firestore transactions**, **3 RTDB transactions**, and **1 outbox delivery attempt**. All four client Jest shards, lint/type-check, Heroku/Electron builds, aggregate `npm run checks`, and the candidate-rule CLI runner passed. This workflow run verifies the pushed commit; CI does not access production or sign Firebase custom tokens with production credentials.
- **Services persistence closeout:** The old `/data/services` array remains the default authority until the versioned `servicePersistence/protocolVersion=1` marker is set after migration parity checks. Protocol v1 stores operational definitions, restricted planning associations, and countdown runtime state in `serviceDefinitions/{serviceId}`, `servicePlanningDetails/{serviceId}`, and `serviceRuntime/{serviceId}`. The existing application-facing `ServiceTime[]`, service IDs, ordering, schedule generation, combined services, offline caches, and Current Service Viewer plan API remain in place. Services-only planning writes and Controller runtime-only writes use independent paths; mixed unauthorized edits are rejected. Output-bound readers receive only definition/runtime projections. Legacy writes are temporarily allowed only when both authorities are present and the migration lock is absent; v1 blocks the legacy path. The migration tool is church-scoped, dry-run by default, idempotent, parity checked, resumable, and rejects production project IDs. Full field ownership, client support, stale-client behavior, cutover order, and rollback limits are recorded in [the service persistence split](service-persistence-split.md) and [migration runbook](service-persistence-migration-runbook.md).
- **Output compatibility and performance:** The production `subscribeServiceTimesRealtime` adapter is exercised against candidate rules for Projector, Monitor, Stream, and Aux display credentials; each receives the safe operational definition/runtime projection, is denied planning details, and receives a live runtime change. On a synthetic 100-service fixture, a legacy full-array runtime transaction writes **60,092 JSON bytes**; a split runtime path update writes **360 bytes**; a split runtime collection snapshot is **29,823 bytes** instead of the mixed array. A representative planning update with three position requirements and both external associations is **423 bytes** including its RTDB update path. The synthetic split human initial snapshots total **91,867 bytes**, versus **61,216 bytes** for display definition/runtime snapshots. A legacy service transaction reached its client listener in **26 ms**; the split update reached all four display listeners and the Controller listener in **16 ms**. The steady-state v1 application adapter uses four listeners (protocol plus three collections); paired displays use three (protocol plus definitions/runtime). These are serialized fixtures and emulator observations, not production traffic or workload measurements. No output-reassignment handler exists, so that hypothetical feature was not added. RTDB outages before pre-fence establishment can still leave already-issued tokens usable until durable outbox propagation completes.
- **Verification status:** Prior authentication/revocation implementation remains green in [Checks run #552](https://github.com/K-Cheddar/worship-sync/actions/runs/47786109041) on **5f832bc9**. This closeout's exact-transcription RTDB baseline suite passed **4/4** and candidate suite **19/19**, including role separation, stale revisions, archive/reactivation generation fencing, migration recovery/parity, and actual client transactions, updates, and output subscriptions. The store suite passed **256/256** including a disjoint-field Controller rebase; all four client Jest shards passed after the stale-group fixture correction. Client ESLint and TypeScript pass. The final pushed-commit Checks run [#558](https://github.com/K-Cheddar/worship-sync/actions/runs/47903967314) passed all nine jobs on **bf3a821e**: full server suite **1,736/1,736, 0 skipped**, candidate rules **19/19**, baseline rules **4/4**, all four client Jest shards, lint/type checks, browser fixture, publication/presence emulator tests, and Heroku/Electron builds with credential scans.
- **Operational policy:** No production project, data, rules, index, or configuration was accessed or changed. No production backfill, deployment, or merge was run. Hardened issuance is off by default. Do not deploy candidate rules or enable production enforcement while any required gap remains.
- **Acceptance:** AUTH-002C is closed for isolated development; final pushed-commit Checks run #558 passed on **bf3a821e**. Proceed directly to AUTH-003 without introducing AUTH-002D. Browser/Electron/paired-device release acceptance, production migration/rule publication, SEC-001 CouchDB tenant isolation, and SEC-008 deployed-rule evidence remain independent production-release requirements. No production project/data/rules were accessed, no hardened issuance was activated, and PR #462 remains draft and unmerged.

## AUTH-003 — Scoped schedule mutation prototype

- **Description:** Server-side team/category/position-scoped schedule cell edits with transaction-time authorization, explicit expected-cell checks, validation, and idempotency.
- **Priority:** High; bounded isolated development increment.
- **Implementation status:** Implemented on `in-progress-4` behind `AUTHZ_GRANULAR_ENFORCEMENT`; new endpoint only. It selects legacy or durable grant authority without unioning them and binds the current application credential, trusted device, and revisions to the transaction. Existing single-cell, batch, publication, membership, and notification paths retain their existing behavior.
- **Verification status:** Earlier prototype checks and workflow #572 passed on `66289da`. This follow-up's schedule emulator tests passed within the focused **11/11** TEAM-002/schedule emulator run, including a persisted Category Leader, grant-authoritative schedule permission, a category boundary denial, revoked device and app credential denial, and no-write confirmation. A revoked grant with stale session revision fails closed with retryable `503 AUTHORIZATION_UNAVAILABLE`. Updated synthetic measurements are in [the prototype contract](schedule-mutation-prototype.md); full current-commit Checks remain pending.
- **Deployment status:** Not deployed. Production granular enforcement remains disabled; no production data or configuration was accessed.
- **Dependencies:** AUTH-001 evaluator/capability registry, AUTH-002 membership revisions, TEAM-001 stable category identities, and AUTH-004 grant source selection. Production rollout still depends on complete mutation and read-projection coverage.
- **Acceptance:** Individual cells and all move/swap endpoints are authorized; mixed unauthorized batches reject atomically; transaction retries re-read authority/ownership; same-cell stale edits conflict; replay, undo and redo use current authority.
- **Source evidence:** [schedule mutation prototype](schedule-mutation-prototype.md), [mutation architecture](mutation-architecture.md).
- **Owner:** Unassigned; requires assignment.
- **Blockers:** No blocker for the isolated prototype. Production rollout remains blocked on every schedule write/read path and staging evidence; see the [prototype integration follow-up](schedule-mutation-prototype.md#explicit-boundaries-and-follow-up).
- **Relevant commits:** `ac64ced7` (scoped schedule mutation prototype), `d8d31f33` (CSRF compatibility correction).

## TEAM-001 — Stable category entities

- **Description:** Replace free-text position grouping labels as resource identities with stable church/team-owned categories while preserving the existing position and schedule records.
- **Priority:** High prerequisite for scoped leadership and AUTH-004 grant mapping.
- **Implementation status:** Implemented on `in-progress-4`; isolated category collection, authoritative position references, guarded management operations, legacy migration CLI, bootstrap/schedule/export projections, and AUTH-003 evaluator integration are complete for isolated development.
- **Verification status:** Focused client tests passed **21/21**; selected legacy Teams API regressions passed **7/7**; required Firestore emulator suites passed **10/10**, including category permissions/lifecycle, transaction-time membership recheck, dry-run/resume/idempotence, exact-label ambiguity, concurrent legacy-label changes, and scoped schedule category ownership. Full Checks workflow [#571](https://github.com/K-Cheddar/worship-sync/actions/runs/47980053569) passed on implementation commit `3f5026fc`: four client Jest shards, **1,754/1,754** server tests, emulator integrations, candidate RTDB rules **19/19**, lint, TypeScript, and Heroku/Electron builds. Emulator operation measurements are recorded in the [migration runbook](team-categories-migration.md).
- **Deployment status:** Not deployed. The migration tool was not run against a remote project; production category migration and granular enforcement remain disabled.
- **Dependencies:** AUTH-001, AUTH-002 membership state, and the AUTH-003 scoped mutation prototype. This implementation does not create category grants.
- **Acceptance:** Stable immutable category IDs; same-team/church checks; archived categories do not authorize; no cross-team position move with a category; ambiguous normalized labels stay separate and flagged; position IDs, qualifications, assignments, and schedules remain unchanged.
- **Source evidence:** [category migration and compatibility runbook](team-categories-migration.md), [schedule mutation prototype](schedule-mutation-prototype.md), `server/teamCategories.js`, `server/teamsAuthHandlers.js`, `client/src/pages/Teams/managers/PositionManager.tsx`.
- **Owner:** Unassigned; requires assignment.
- **Blockers:** None for isolated development. Production category migration and granular enforcement are outside this increment.
- **Relevant commits:** `beb2fd13` (stable team categories), `3f5026fc` (legacy store and identity compatibility), `66289da` (verification record).

## AUTH-004 — Permission migration infrastructure

- **Description:** Safely migrate legacy role and permission fields into durable grants with dry-run, conflict reporting, rollback, and audit.
- **Priority:** High before evaluator rollout.
- **Implementation status:** Implemented on `in-progress-4`. Versioned membership source state prevents legacy/grant unions; deterministic migration prepares inert grants; protected grant lifecycle supports create, modify, revoke, safe pre-cutover rollback, and guarded activation. Board compatibility grants preserve church-admin, Controller Full human, and eligible paired Full workstation Board authority without inferring `boards.delete`. Activation evidence is server controlled, fingerprint/revision/policy/coverage bound, and production disabled.
- **Verification status:** Earlier focused authorization unit suites passed **26/26** and required Firestore/Auth/RTDB emulator suite **7/7**. The expanded current unit run passed **39** with **5 emulator-only skips**; focused Firestore/RTDB/Auth emulator run including schedule and TEAM-002/roster passed **12/12**, including current admin credential checks, Team Leader qualification access, and persisted Category Leader schedule permissions. TEAM-001 category emulator suite previously passed **5/5**. Current pushed-commit Checks remain pending.
- **Deployment status:** Not deployed. Migration CLI is limited to loopback Firestore emulator project `demo-worshipsync`; production migration, granular enforcement, rule activation, and membership cutover remain disabled.
- **Dependencies:** AUTH-001 evaluator and AUTH-002 revision/fencing foundation; completed TEAM-001 stable category identities; owner-approved AUTH-004 mapping. AUTH-003 remains a prototype only.
- **Acceptance:** Migration is church-scoped, dry-run by default, bounded, resumable, idempotent, transactionally verified, and reports unresolved rows without treating pagination completion as success. Legacy, prepared, and grant-authoritative membership states never union management authority. Valid independent grants outside legacy mapping are listed as potential cutover expansions by family and scope type and require shadow verification; mismatch approval is required before activation.
- **Source evidence:** [AUTH-004 migration and lifecycle runbook](authorization-grant-migration.md), `scripts/migrate-authorization-grants.js`, `server/authorizationGrantMigration.js`, `server/authorizationGrantLifecycle.js`, and `shared/authorization/membershipState.js`.
- **Representative emulator measurements:** 15 memberships inspected, 10 prepared and 6 unresolved; 89 Firestore reads, 30 writes, 10 migration transactions, about **0.9 s**. Prepared document sizes averaged **4,061 B before / 47,565 B estimated after** across the cohort, with a maximum **16,141 B** after. Grant counts were 0 minimum, 2 median, and 25 maximum. Lifecycle create/modify/revoke main transactions used 7/8/8 reads and 3/4/4 writes; fencing and outbox delivery are additional. Synthetic evaluator/shadow timing and limitations are recorded in the runbook.
- **Owner:** Unassigned; production rollout requires an assigned migration and release owner.
- **Blockers / next gate:** Full pushed-commit Checks are pending. Endpoint/client coverage, supported-client policy, staging mismatch review, SEC-001 CouchDB isolation, and SEC-008 deployed-rule evidence remain production gates; production migration/enforcement stays disabled.
- **Relevant commits:** Pending final commit.

## TEAM-002 — Team, category, and position leadership

- **Description:** Assign Team, Category, and Position leaders with explicit scopes and authorize only their matching schedule, roster, and mutation projections.
- **Priority:** High privacy/authorization work.
- **Implementation status:** Isolated leadership grant groups, scoped roster services, and the owner-selected Option B centralized UI are implemented on `in-progress-4`; production migration/enforcement remains disabled. The admin-only `/teams-and-services/leadership` page assigns multiple scopes, shows effective access and overlaps, and removes one assignment without disturbing independent grants. Team, Category, and Position presets are versioned snapshots. Assignment/update/removal is administrator only, additive, revision/fingerprint bound, audited, fenced on restriction, and transactionally atomic. Team and Positions archive/delete confirmations warn about leadership assignments. Position grants are bound to their original team. Qualification areas can be linked to one active Team, Category, or Position scope.
- **Verification status:** Focused evaluator/migration/shadow and leadership/roster suites passed **39 tests** with **5 emulator-only skips** outside the emulator. Focused UI, API, navigation, and manager suites passed **85/85**, including church-switch cancellation and same-operation-ID removal retry checks. Required local Firestore/Auth/RTDB emulator run passed **13/13** serially, including scope/move/archive/tenant checks, overlap-safe removals, concurrent conflicts, grouped-write rollback, safe roster projection and partial updates, idempotent replay after current authorization, team-wide qualification edits, transaction-time admin credential checks, directory query measurements, and schedule edits from an actual persisted Category Leader. The synthetic leadership-directory fixture measured **2 data-document reads / 1 church-membership query / 6 returned documents**; the production route also rechecks current application credential and trusted-device authority in the same transaction. Assignment of a Category Leader (14 grants) measured **9 reads / 0 queries / 4 writes**; team assignment (17 grants) shares the same transaction shape. Removal measured **7 reads / 0 queries / 5 writes**. A one-member Category roster read measured **7 transaction get operations, 2 queries, 9 returned docs, and 1 roster-member doc**. Current pushed-commit Checks remain pending.
- **Deployment status:** Not deployed.
- **Dependencies:** AUTH-001, AUTH-002 revisions/fences, AUTH-003 schedule prototype, TEAM-001 stable categories, and AUTH-004 grant lifecycle.
- **Acceptance:** No cross-category draft, contact, availability-reason, or write access; moves and revocations are rechecked at commit.
- **Source evidence:** [TEAM-002 foundation](team-leadership.md), [responsive UI options](team-leadership-ui-options.html), [authorization contract](authorization-contract.md), and [data and revocation](data-and-revocation.md).
- **Owner decision:** Option B, centralized leadership, selected on 2026-12-10.
- **Rollout owner:** Unassigned.
- **Blockers:** Full Checks for the final pushed commit remain pending. Schedule reads and remaining schedule mutation paths also require separate review before granular enforcement; production migration and enforcement stay disabled.
- **Relevant commits:** Pending current branch commit.

## TEAM-003 — Granular scheduling integration

- **Description:** Integrate persisted Team, Category, and Position leadership into the existing scheduling reads and assignment workflows while preserving independent publication, notification, and structural authority.
- **Priority:** High; authorization and live schedule integrity.
- **Implementation status:** **TEAM-003A reads and the TEAM-003B manual assignment slice are implemented.** Grant-authoritative leaders can edit only projected cells through the scoped transaction executor in isolated development. Normal single-cell assign/edit/remove, moves, swaps, shadow changes, manual multi-cell paste, and undo/redo use fresh expected-cell values and server-side grant, ownership, eligibility, conflict, credential, and idempotency checks. Whole-schedule structure, automatic generation, import, equipment, guests, publication, replacement, and notification operations remain unavailable to grant-authoritative non-admins. Production granular enforcement remains disabled.
- **Verification status:** The scoped Firestore emulator suite passed **7/7**, covering persisted grants, service-type restriction, ownership, concurrency, idempotency, manual operations and safe projection. Focused Teams UI tests passed **2/2** for the normal grant projection and scoped assignment route. The Checks workflow topology verifier passed **8/8**; client type-check and lint are being finalized. Earlier read-integration measurements and regression results are retained above. Full Checks on the final pushed commit remain pending.
- **Deployment status:** Not deployed. No production access, migration, enforcement, or deployment was performed.
- **Dependencies:** AUTH-001 through AUTH-004, TEAM-001 and TEAM-002; use the existing AUTH-003 executor and TEAM-002 scoped roster service.
- **Acceptance:** TEAM-003A reads expose privacy-safe published team context and scoped draft/availability information through the existing schedule grid. The integrated manual assignment operations authorize every changed cell at transaction time. Other direct and indirect writer paths remain denied for grant-authoritative non-admins. Legacy-authoritative workflows, publication, notifications, concurrency, undo/redo, and volunteer self-service must remain intact.
- **Source evidence:** [schedule route coverage matrix](schedule-route-coverage.md), [AUTH-003 prototype](schedule-mutation-prototype.md), [authorization contract](authorization-contract.md), and `client/src/pages/Teams/schedule/ScheduleTab.tsx`.
- **Known work:** Run focused boundary tests and full Checks on the final pushed commit; verify legacy/admin workflows. Keep automatic scheduling, generation/import, indirect assignment changes, publication, notification, equipment, guest, replacement, and structural operations denied until each has an approved capability and transaction-time integration.
- **Production gates:** Production migration and granular enforcement are explicitly out of scope. SEC-001 and SEC-008 remain independently tracked.
- **Recommended next increment:** Complete remaining TEAM-003B writer paths only when their capability boundaries are approved; do not begin TEAM-003C automatically.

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
