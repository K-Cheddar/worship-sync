# Security Findings and Remediation Priorities

Original finding descriptions below preserve the baseline source inspection of `in-progress-4` at `95455795c33008b940f21a064c1dbda8366815e2`. Current Phase 0 implementation status is summarized separately. No production security tests were run. Severity reflects the plausible impact if the code is deployed with the expected infrastructure; environment-dependent conditions are called out separately.

## Finding summary

| ID | Severity | Status | Summary | Phase |
|---|---|---|---|---|
| F-01 | **Critical** | **Partially remediated; tenant isolation and deployment unverified** | `/db` retired and shared session route app-authenticated; signed-in users still receive shared Couch identity and direct replication remains | Phase 0 |
| F-02 | **High** | Production configuration unverified | Client directly accesses RTDB; no production RTDB rules are in checkout; custom claims are snapshots | Phase 0/2 security foundation |
| F-03 | **Medium** | **Implemented in source; Node 24 focused verification passed; full suite pending** | Invite API now requires explicit role and applies safe role-specific defaults | Phase 0C |
| F-04 | **Medium** | **Firestore path implemented; emulator and distributed fallback verification pending** | Last-admin check and audit event are in transaction; fallback lock is process-local | Phase 0C |
| F-05 | **High design blocker** | Confirmed data-model gap | `position.groupId` is a free-text grouping label, not an owned category scope | Phase 3 prerequisite |
| F-06 | **Medium integrity / authorization race** | Confirmed behavior; exploitability depends on request timing | Single-cell writes lack expected-cell compare; current authorization is checked before schedule transaction | Phase 2/3 |
| F-07 | **Medium** | Confirmed audit gap on some operations | Sensitive mutation and durable audit event are not always atomic | Phase 2 |
| F-08 | **Medium operational** | Confirmed implementation choice | Express session uses default process-local MemoryStore | Phase 2/platform decision |
| F-09 | **Missing functionality** | Confirmed | Service planning and visibility are global Services/team-plan predicates, not service-type grants | Phase 4 |
| F-10 | **High** | **Source remediation implemented; emulator, performance and deployment verification pending** | Teams SSE now sends generic invalidations and revalidates subscribers; refresh uses authorized REST | Phase 0E/2B |
| F-11 | **High** | **Partially remediated; direct Couch sync and deployment unverified** | HTTP board APIs filter hidden content and require owner credential; independent Pouch replication remains outside that route | Phase 0B |

## Current Phase 0 implementation status

F-01 remains Critical and F-11 remains partial: the public Express boundary is narrower, but the CouchDB session still represents a shared identity and PouchDB connects outside the route authorization. F-03 rejects missing/invalid invitation roles, and board moderation is now an additive grant independent of Controller, Teams and Services access. F-04 has a Firestore transaction guard with an in-transaction security event; its in-memory fallback is only process-local, and emulator verification is still blocked. F-10 source remediation now uses fresh-authorized generic invalidations and REST refresh, but emulator propagation, performance and deployment evidence remain open. F-02 deployed RTDB rules/claims remain unknown. See [Phase 0 status](phase-0-status.md), [CouchDB compatibility](couchdb-branch-compatibility.md), and the [deployment evidence checklist](deployment-evidence-checklist.md).

## F-01 — Unauthenticated shared CouchDB proxy and session

**Severity:** Critical where the configured CouchDB account has read/write privileges on tenant data; otherwise High for the account's reachable CouchDB resources.  
**Verification:** The unsafe source path is confirmed. Production availability, CouchDB user grants, network reachability and database ACLs were not checked.

**Current behavior.** `server.js:3794-3817` installs `app.use("/db", ...)` with no application-session, church, method, path, or tenant authorization guard. It concatenates the requested suffix to the upstream CouchDB host, forwards the incoming HTTP method and body, and adds Basic authentication from `COUCHDB_USER`/`COUCHDB_PASSWORD`. The process requires CouchDB configuration at startup (`server.js:139-153`). `GET /api/getDbSession` at `server.js:4049-4139` also has no app-session middleware. It attempts church-content provisioning only if `resolveRequestBootstrap` succeeds, catches provisioning failure, and still logs into CouchDB using the shared credentials and sets the resulting cookie for `.worshipsync.net` with `SameSite=None`.

**Affected users/workflows.** All churches whose data is accessible to the configured CouchDB service identity, including replicated song/content data and any other DB reachable by that identity. Public unauthenticated callers are the attacker; signed-in status is not required by either route.

**Impact.** A caller can exercise the server account's CouchDB privileges through an HTTP proxy and can receive a browser Couch session for that same principal. The per-church database naming scheme does not contain a tenant boundary when the upstream identity has broad access. This may permit cross-tenant reads, writes, database enumeration, or destructive operations; exact scope depends on CouchDB grants. The defect also bypasses the intended board and content REST handlers. No request was sent to production.

**Expected behavior.** Every database operation is tenant-bound and explicitly authorized server-side. Clients never receive credentials that represent a broader principal than their grants. Arbitrary CouchDB methods, design endpoints and database names are not exposed.

**Remediation.** Separately authorize a Phase 0 hotfix: remove/general-deny the legacy proxy; remove shared-credential session mint; introduce the narrowest server-only or tenant-scoped content interface that can support existing client replication; rotate the shared secret if exposure is confirmed; review CouchDB user/database ACLs and public access logs; invalidate outstanding Couch sessions; and verify content replication and board flows with non-production fixtures. Branch-2 tenant-scoped JWT work is not in the target branch and must be independently reviewed before cherry-pick/adoption. Do not infer that it can be safely merged without integration review.

**Required regression tests.** Unauthenticated `/db` methods and `/api/getDbSession` deny; authenticated tenant A cannot address tenant B, `/_all_dbs`, system DBs or raw Couch admin routes; reads and writes require current grant; revoked grants invalidate active sessions/cookies or the server proxy authorization; malformed/encoded path variants cannot escape tenant prefix; error payloads never disclose upstream URL, credentials or document content. Test only against disposable local CouchDB or mocks.

## F-02 — RTDB rules and claim revocation are not verifiable from the branch

**Severity:** High potential exposure; not a confirmed production vulnerability.  
**Verification:** Confirmed that direct client RTDB access exists and this checkout lacks production RTDB rules/configuration. Firebase Console/deployment rules were not inspected.

**Current behavior.** `firebase.json` configures Firestore rules only. `firestore.rules` denies client Firestore access. `client/src/firebase/apps.ts` initializes a separate shared-data Firebase app; client code directly reads and writes RTDB using `firebase/database` in `client/src/context/globalInfo.tsx`, hooks, controllers and store modules. `client/database.emulator.rules.json` permits all reads and writes but is wired only by `client/firebase.database.emulator.json`. The server mints Firebase custom tokens in `authService.js:7690-7732`; claims include a database/church/session/device identity and static `controllerAccess` and `servicesAccess` values from `server/sharedDataAuthClaims.js`.

**Affected workflows.** Presentation state, songs/media metadata and service/controller/display data replicated through RTDB; also any path allowed by deployed RTDB rules. Claim scope suggests separation of Controller and Services writes, but deployed rules are required to prove it.

**Impact.** If production RTDB rules are permissive or check only the original token claims, direct reads/writes may bypass server REST guards. A membership permission change on another client does not trigger this client’s local `sharedDataSessionScope` effect; existing custom-token claims may continue to authorize writes until refresh/re-authentication. A live Firebase listener or cached snapshot may continue exposing already-delivered data even when subsequent writes are denied.

**Expected behavior.** Production rules explicitly bind UID/session kind, church/database, Controller write claims and Services write claims to each exact path. Membership-scoped permission revision or an equivalent revocation check limits stale claims. Public/display/workstation paths receive only required fields/actions. Reconnect and token refresh after downgrade are defined and tested.

**Remediation.** Obtain the deployed rules as controlled audit evidence; add versioned production RTDB rules to the deployment source; create rule emulator tests for human, workstation, display, revoked, cross-church and stale-token cases. Add a per-membership or per-device permission revision, include it in custom claims, and have rules compare to a server-maintained revocation value where feasible. Otherwise use short authorization leases and deny after expiry. Clear local restricted cache/listeners on downgrade, account switch and church switch. Do not label this vulnerability confirmed until deployed rules are verified.

**Required tests.** Authenticated rules tests must cover every direct RTDB path and verb, claim/path mismatch, church/database mismatch, Controller-vs-Services separation, display read-only, workstation least privilege, permission change with old token, revoked device, reconnect, and stale local client cleanup.

## F-03 — Missing invitation role defaults to administrator

**Severity:** Medium. This requires an authenticated active church admin to create an invite; it is not unauthenticated privilege escalation.  
**Verification:** Confirmed in source: `authService.js:9505-9530` sets `const role = req.body?.role || "admin"`, validates only after that fallback, and creates an invitation with that role.

**Affected workflow and impact.** A legacy client, stale form, automation or malformed admin request that omits `role` creates an admin invite. On acceptance, the recipient receives admin authority even though the request did not specify it. Controller access also defaults to `full` (`authService.js:9520`); admins are required to retain full Controller access.

**Expected behavior.** API requires an explicit role and explicit admin intent. Missing role is rejected or safely defaults to member only if the product deliberately defines that compatibility behavior. Grant assignment should be separately explicit.

**Remediation and tests.** Phase 2: reject omitted/unknown role, make elevated admin invite a distinct confirmation path, show effective grants before sending, record the inviter and intended authority. Test missing role, `null`, empty string, case/enum variants, admin and member path, old clients, invite resend, and accepted grant result. Verify the client currently sends an explicit role before changing the compatibility policy.

## F-04 — Last-administrator invariant is not enforced at commit

**Severity:** Medium operational/security-continuity risk (church lockout).  
**Verification:** Confirmed. `removeAdmin` checks the number of active admins before the mutation (`authService.js:10394-10430`). `demoteAdminMembership` reads the active-admin query in a Firestore transaction and computes `nextAdminCount`, but does not reject `nextAdminCount === 0` (`authService.js:4987-5029`). It can mark the church `needs-admin` after demoting the last one.

**Affected workflow and impact.** With two administrators, two overlapping demotion/removal operations can both pass a stale precheck. The Firestore transaction protects document conflicts but cannot enforce an invariant that the callback never checks. A church may end with zero active admins and require support recovery. `removeMember` also prechecks an admin count outside its `removeChurchMembership` operation (`authService.js:10446+`); review its transaction invariant along with demotion.

**Expected behavior.** The transaction that changes role/status reads the authoritative active-admin set/count and atomically rejects any state transition that leaves a non-archived church without an eligible admin, unless a separately authorized recovery transaction is in progress.

**Remediation and tests.** Phase 2: encode invariant inside Firestore transaction; make all admin demotion/removal paths call the same invariant-enforcing operation; define support recovery and ownership-transfer behavior. Test sequential last-admin rejection, two concurrent demotions, demote-vs-remove race, transaction retry, archived church, recovery, and keeping adminCount consistent with actual active records.

## F-05 — Position grouping is not a trustworthy category scope

**Severity:** High design blocker for category-level permissions; not a current category authorization bypass because no category grant is implemented in this branch.  
**Verification:** Confirmed. `TeamPosition.groupId` is documented as an optional grouping label (`client/src/api/authTypes.ts:339-363`). `validateTeamPositionPayload` normalizes `groupId` as arbitrary short text (`server/teamsAuthHandlers.js:6076-6161`) and does not resolve an owned group record. No category create/archive/delete route or `teamPositionGroups` collection is present. Qualification areas and levels are separately owned training entities.

**Affected workflow and impact.** A future category-lead feature that compares this mutable label could let labels be renamed/reused, collide across teams, or be caller-forged; relying on qualification-area IDs would conflate leadership with training. Position moves and archives could accidentally retain or broaden authority.

**Expected behavior.** A category is a stable ID with explicit `churchId`, `teamId`, name, archive state and revision. Each position points to a category ID, validated on create/update and at transaction commit. Category assignment controls leadership scope only; qualifications remain eligibility/training state.

**Remediation and tests.** Phase 3 prerequisite: add the smallest `teamPositionGroups` (or equivalent category) entity and migration. Normalize legacy labels within each owning team; make ambiguous/missing references unscoped until manually reviewed. Keep grants attached to stable category IDs. Test duplicate labels/IDs, cross-church/team references, rename, archive/restore/delete, move position source+destination authorization, orphan references, malformed historical data, and qualifications that cross category boundaries.

## F-06 — Schedule mutation conflict and authorization checks need stronger transaction semantics

**Severity:** Medium integrity risk today; future category-grant bypass risk if scoped policy is added only at the route.  
**Verification:** Confirmed source behavior. No adversarial requests or production concurrency tests were run.

**Current behavior.** Single-cell mutation handler is `updateTeamScheduleAssignment` (`server/teamsAuthHandlers.js:23296-23330`), guarded at team scope before calling `updateTeamScheduleAssignmentInStore`. The Firestore transaction reads the current schedule, team, target position/member and conflict candidates, rebuilds assignments from the fresh snapshot, and updates the whole assignments map (`teamsAuthHandlers.js:11294-11475`). This helps distinct concurrent cell updates survive transaction retry. It has no caller-provided expected cell/revision; concurrent writes to the same cell are effectively last-commit-wins. Batch mutation (`11574-11813`, route `24100-24180`) compares expected cells, supports skip-changed behavior, limits batch size, and stores idempotency receipts, but route authorization is still whole-team and occurs outside the transaction.

**Impact and acceptance case.** A stale single-cell edit can silently replace a newer assignment. If category grants are added only to route guards, a malicious mixed-scope batch, delayed request, undo/redo replay, auto-fill, import, or concurrent position move could cross the intended category boundary. A queued operation may pass route authorization, then execute after the actor's grant is revoked. Current team-wide access limits present-day scope impact; these are hard blockers for granular editing.

**Expected behavior.** Use server-mediated patch operations with per-cell capability evaluation, one atomic reject when any cell is unauthorized, fresh expected-cell checks, and current grant/resource references read inside or transactionally bound to commit. Explicit policy decides whether mixed authorized/unauthorized batches reject entirely; the recommendation is atomic rejection. Undo/redo is a new current-authority mutation, never privileged history replay.

**Remediation and tests.** Phase 2/3: add expected cell to single-cell requests; require operation ID for retriable bulk writes; validate every source and destination cell in batch; revalidate grant revision and position/category/team ownership within transaction; bind notifications to successfully committed cell changes. Test two distinct cells, same cell, stale batch, replay, unauthorized cell mixed in a batch, member in multiple categories, position moved while edit pending, archived/deleted category, permission revoked before commit, automatic solver diff, import and undo/redo restricted to current scope.

## F-07 — Some security audit records are not atomic with the protected mutation

**Severity:** Medium auditability gap.  
**Verification:** Confirmed on at least the admin demotion path; audit treatment of every sensitive route was not exhaustively proven uniform.

`removeAdmin` commits `demoteAdminMembership` before calling `addSecurityEvent` (`authService.js:10427-10438`). If event persistence fails after the role change, the authorization change occurred without its durable event. Other code paths use `logCommittedSecurityEvents` and transaction-coupled audit records, demonstrating that stronger patterns already exist (`authService.js:1873-1880`, `4914-4967`).

**Expected behavior.** Permission, device, admin, ownership and publication changes commit together with a durable audit event or use a transactional outbox with idempotent delivery. Audit records have server-only write access, admin-restricted read access, bounded retention and no raw secrets/private note payloads.

**Remediation and tests.** Phase 2: inventory sensitive mutations, move audit writes into the authoritative transaction or transactional outbox, and test audit failure/retry/idempotency alongside mutation rollback and duplicate requests.

## F-08 — Process-local session storage creates deployment coupling

**Severity:** Medium operational; not an authorization bypass by itself.  
**Verification:** `server.js:966` installs `express-session` with `authSessionConfig` from `authService.js:554-584`; no explicit production session store is supplied in this checkout, so express-session's default MemoryStore applies. This does not persist across process restarts and is unsuitable for multi-process production.

**Impact.** A restart or routing to another process can cause a valid browser session to disappear or behave inconsistently. Persistent membership lookup and credential fallback may recover some users, but does not substitute for a documented session model. Do not add a paid service without measuring; use an existing managed durable store if deployment already provides one, or move to the already-supported hashed reference credential model with reviewed expiry/revocation semantics.

**Remediation and tests.** Phase 2/platform: document current deployment topology, store choice, idle and absolute lifetimes, concurrent session behavior, and logout/revocation. Test process restart, multi-instance routing, credential revocation, CSRF continuity, account switch and trusted-device revocation.

## F-09 — Service planning is not independently scoped by service type

**Severity:** Missing functionality / overbroad coupling, not a confirmed leak.  
**Verification:** Confirmed current policy shape. Service routes use `requireServicesView`, `requireServicesEdit`, `requireServicePlansView`, and `requireServicesWorkspaceView` (`teamsAuthHandlers.js:21786-22100`, `22440-22755`). `listServicePlans` falls back from Services view to team-scoped plan keys for authorized Teams readers (`21866-21910`).

**Impact.** A church wants a Service Planner without granting global Teams. Existing Services edit is church-wide rather than independently limited to service type. Some service-plan reads are intentionally projected, but planner access, participant visibility, team coverage, equipment and live operation do not yet form separate capabilities.

**Remediation.** Phase 4 after Phase 2 evaluator foundation: introduce service-type-scoped plan capabilities and separate schedule coverage/participant/contact projections. Maintain full team mutation authority independently. Test planners who have no Teams grant, including plan save conflict response, template batch, participant endpoints, public snapshot, Current Service Workspace/Viewer, public link and service equipment.

## F-10 — Broad Teams SSE connections survive membership or permission revocation

**Severity:** High for a broad Teams viewer whose access is revoked while the stream remains connected.  
**Verification:** Confirmed from the route, event registry and payload producers; no live connection test was made.

**Current behavior.** `server.js:2939-2980` validates the church and calls `requireBroadTeamsViewSession` when a Teams SSE connection opens, then adds the response to the church client set and only removes it on socket close. It sends keep-alives every 25 seconds but does not re-resolve membership or close the stream on a permission-version change. `server/teamsSse.js:1-120` keeps the client set and broadcasts to each response. Multiple mutation handlers call `emitTeamsEvent(churchId, "schedule-updated", { schedule })` (for example `teamsAuthHandlers.js:810, 983, 23408, 24178`), so the stream delivers complete updated schedule documents rather than only an opaque invalidation ID. No authorization check runs at each fan-out.

**Affected workflow and impact.** A user who was a church-wide Teams viewer/editor can keep an already-open browser tab connected after demotion, membership removal or device revocation and continue to receive schedule payloads until disconnect/network timeout. The next REST request re-resolves membership, but that does not close the existing SSE connection. This leaks subsequent schedule changes and violates immediate revocation for the long-lived path.

**Expected behavior.** On revocation or access revision change, terminate the stream immediately or revalidate at a short bounded interval before any sensitive payload. Prefer sending an authorization-version invalidation only, requiring a fresh authorized REST fetch, over broadcasting full schedule documents. Keep Services events as identifiers as current code already does.

**Remediation and tests.** Phase 2: bind SSE client to principal, church, session/device and access revision; close on revocation events; recheck on heartbeat/reconnect as a fallback. Reduce event payloads to `scheduleId` plus revision so REST applies the current projection. Test revocation/removal/admin demotion during an active connection, stale workstation credential, cross-church stream, change fanout after expiry, and reconnect with fresh role. Include a test that no full schedule document is sent over a stale stream.

## F-11 — Public board endpoint bypasses hidden-post filtering and exposes edit identity

**Severity:** High for any public board alias with attendee posts.  
**Verification:** Confirmed in source. No production board alias or post content was accessed.

**Current behavior.** `GET /api/boards/:aliasId/posts` is public (`server.js:3283-3343`). It reads `includeHidden` directly from the request query. If the caller sends `includeHidden=true`, the handler includes hidden posts and serializes them with `serializeBoardPost` instead of the viewer-safe serializer (`server.js:3313-3327`). The full serializer includes `authorId` (`server.js:816-835`). The attendee update/delete routes are also public (`server.js:3470-3610`). They call `assertAttendeeCanMutateBoardPost`, which accepts a request when the body `authorId` equals the stored post author ID and alias/session match (`server/boardService.js:143-180`). The participant ID is generated/stored client-side (`client/src/boards/boardUtils.ts:570-582`), and the unfiltered response reveals it.

**Affected users/workflow.** Any attendee or other person who can resolve a public board alias can request hidden posts, learn participant IDs, then edit or soft-delete another attendee's post during the current board session. No app login or admin role is required on these routes.

**Impact.** Hidden content can be read contrary to the normal viewer projection, and public board integrity can be compromised by changing or deleting other attendees' current-session posts. Hidden state may represent moderation or a participant's attempt to suppress their own content; its exact product meaning does not reduce the ownership bypass.

**Expected behavior.** The public posts route always returns the viewer-safe projection; moderation visibility is available only through an authenticated/authorized admin route. Attendee edit/delete must be backed by an unguessable per-participant or per-post capability that is never returned in public post listings, or disabled for anonymous attendees. A public display/author ID is not proof of possession.

**Remediation and tests.** Treat as a separate urgent security fix, coordinated with the Couch containment work. Remove/ignore `includeHidden` on public route; never serialize another user's author/mutation capability; split moderator endpoint behind admin session and church/board ownership; replace raw participant ID with a cryptographically random, purpose-bound mutation capability stored hashed server-side. Add route tests proving `includeHidden=true` cannot reveal hidden content/IDs, foreign author IDs fail, expired/old board IDs fail, and a valid owner capability mutates only its own post. Test public stream/display projection and moderation UI compatibility in a non-production board fixture.

## Intentional restrictions and previously addressed risks

- `firestore.rules` explicitly denies all direct client Firestore access; do not weaken it to make client UI work.
- Human REST requests reload current membership. This is stronger than an indefinitely cached server authorization decision.
- Shared-data token mint requires authenticated app bootstrap and gives separate Controller/Services claims. The unresolved question is deployed RTDB rule enforcement and claim staleness, not that the mint route is unauthenticated.
- Workstation defaults are narrower than human admin; display sessions are separate and read-only. Preserve these distinctions.
- Public service-plan/team-schedule links, volunteer response links, intake links and board aliases are intentional bearer capabilities for accountless workflows. Their read projections, token entropy/expiry/revocation and recipient scope still require tests; they should not be mistaken for authenticated account membership.
- Current volunteer availability/blockout updates are field-limited transactional writes (`server/volunteerMutations.js`, `server/volunteerOperations.js`); team profile mutations preserve unrelated team slices and compare submitted sections against fresh state (`teamsAuthHandlers.js:4504-4800`). Older audit notes about stale blockout replacement must be revalidated against this newer code and are not reported as current defects here.
- Team batch schedule mutation already provides better stale-cell and idempotency behavior than single-cell mutation; extend that domain-specific pattern rather than replace it with a generic merge engine.

## Required tests by adversarial actor

See [migration-roadmap-and-acceptance.md](migration-roadmap-and-acceptance.md#authorization-test-matrix) for the full release matrix. Priority order: public CouchDB deny; RTDB rules/claim mismatch; cross-tenant object IDs; omitted admin invite role; last-admin race; category/position cells in bulk requests; revoked grant during a transaction; projected data omission on partial save; public/accountless token scope; workstation/display isolation; notification recipient scope and queued-send revalidation.

