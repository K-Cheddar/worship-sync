# Migration, Revised Roadmap, and Release Acceptance

## 1. Backward-compatibility strategy

Preserve existing member/admin and device behavior unless an intentional access change is named, reviewed and communicated. Do not switch all clients or rewrite all policy at once.

| Existing source | Initial mapping | Safety rule |
|---|---|---|
| Active admin membership | Reserved church-wide admin authority | Admin is not a preset. Fix the transactional last-admin invariant before migration. |
| Member membership | No implicit management grants beyond current member/self-service behavior | Role alone does not imply team or service edit. |
| Controller none/view/music/full | Separate presentation/content capabilities preserving intended behavior | Verify exact resource/write semantics; do not use broad content access as membership admin. |
| Global Teams none/view/edit | Church-scope compatibility grants | Keep current behavior while read/write fields and publication are split deliberately. |
| Per-team teamScopes view/edit | Team-scope grants with corresponding current capabilities | Missing/archived/cross-church teams deny and are reported; never widen to church. |
| Services none/view/edit | Church-scope plan grants during compatibility | Do not imply team edit or service-type grants. |
| Existing invitations | Preserve explicit role and grants already stored | Reject or safely convert missing/invalid role after pending-invite review; never carry forward omitted-role admin default. |
| Volunteer account links | Preserve stable user/member links and self-service behavior | Self access derives from trusted link, not caller-supplied name/email/member ID. |
| Workstation/display | Preserve distinct session kind, church/device/output binding and current narrow defaults | Do not map devices to human grants. |
| Notification automation | Preserve church-owned automation and consent state | Attribute queued action to initiating human or explicit church-owned principal; do not grandfather expired access. |
| Legacy clients | Keep a temporary adapter while each endpoint adopts the evaluator | Legacy full-resource write is allowed only to the broad compatibility grant and has a published sunset. |

### Shadow-mode, rollback and sunset

1. **Map before writing.** Produce a report from active memberships, permission fields, team IDs and pending invites. Do not auto-migrate malformed, archived or cross-tenant references.
2. **Compare in read-only mode.** Evaluate legacy and proposed decisions for a small sample. Log only opaque IDs, capability, scope decision, reason code, duration and correlation ID. Do not log PII, request bodies or full grant values.
3. **Triage every mismatch.** Fix it, document it as an intentional access change with owner, or block rollout. Never expand to match an unsafe legacy path.
4. **Enable by endpoint family and cohort.** Keep a single read-compatible representation during the migration window.
5. **Rollback safely.** Retain legacy fields until checks pass; version grants/migrations; take an authorized backup; test rollback flags without reopening a Phase 0 exposure.
6. **Sunset the adapter.** Remove legacy branches only after supported clients migrate or are blocked, mismatch rate is zero for an agreed period, docs/runbooks are current, and reviewers approve. Give the adapter an owner and removal date; it is not a second permanent policy engine.

## 2. Revised implementation roadmap

### Phase 0 — Independent critical security hotfixes

**0A. CouchDB evidence and containment.** Retire unrestricted `/db`, gate or replace shared Couch session issuance, inspect candidate tenant-scoped work as a complete chain, and validate deployed grants/configuration in authorized environments. The current checkout returns 410 from `/db` and requires an app session for `/api/getDbSession`, but it still returns shared Couch identity and direct PouchDB replication remains. F-01 is partial.

**0B. Public board security.** Always filter hidden content from public views, separate display identity from owner authorization, protect moderator access, deny legacy participant-ID edits, and apply abuse controls. Current route-level implementation and tests are in place; direct board PouchDB sync remains an F-01 dependency, so F-11 is partial.

**0C. Invitations and administrator invariants.** Require explicit invite role, use safe role-specific defaults, enforce last-admin checks and audit integrity inside Firestore transactions. Current source implements these checks; Node 24 and Firestore emulator/concurrent production-path evidence remain pending.

**0D. Database security evidence.** Inventory Firestore, RTDB, CouchDB and media provider enforcement. Obtain authorized deployed-policy evidence and emulator/container negative tests. Do not infer deployed RTDB rules from missing source configuration.

**0E. Active-stream containment.** Assess and implement revocation-safe SSE. Current Teams stream still authenticates only at connect and broadcasts full schedules; F-10 remains open. Prefer invalidation-only events, fresh REST projection, bounded server revalidation and cross-instance revocation fanout.

Readiness artifacts alongside 0A–0E include the session architecture recommendation, accepted authorization contract, Phase 2C schedule mutation prototype, compatibility/cutover checklist, and explicit test/runtime blockers. These are planning artifacts, not Phase 2 implementation.

Acceptance: independent reviewer confirms unauthenticated and cross-tenant requests deny; approved live config evidence closes deployment unknowns; Couch replication, board, and presentation flows pass isolated non-production checks; stream revocation, invitation/admin race, supported-runtime and rollback evidence pass. Current work is not production verified and Phase 0 is not complete.

### Phase 1 — Audit and architectural contract (this phase)

Deliver source inventory, findings, evaluator contract, schedule/partial-write spike, storage/revocation strategy, benchmark/ASVS mapping, roadmap and acceptance matrix. No product behavior change.

Acceptance: owners approve capability names, scope graph, invalid combinations, migration plan, revocation targets and required production evidence. Phase 2 implementation has not begun.

#### Phase 1 verification executed

The following existing test suites were run locally; no tests were added or modified:

- `server/teamAccess.test.js`, `server/teamsBootstrapProjection.test.js`, `server/sharedDataAuthClaims.test.js`, `server/volunteerProjection.test.js`, `server/volunteerOperations.test.js`, `server/couchContentDatabase.test.js`, and `server/servicePlanPublic.test.js`: 91 passed, 0 failed.
- `server/authLifecycleGuards.test.js`, `server/authInviteLifecycle.test.js`, `server/authInviteRevoke.test.js`, `server/teamScheduleOccurrenceOwnershipTransaction.test.js`, `server/scheduleResponses.test.js`, and `server/assignmentResponseToken.test.js`: 185 passed, 0 failed.
- Total: 276 passed, 0 failed. No production endpoint, live Firebase project or live CouchDB service was contacted.

The local runtime was Node.js `v22.23.1`, while this repository declares Node.js `24.x`. Treat these results as useful source-level verification and rerun the suites under the supported Node 24 runtime before release. The public board F-11 was found by source review and currently has no route-level regression test in the executed set; add the targeted tests listed in [findings](findings.md#f-11--public-board-endpoint-bypasses-hidden-post-filtering-and-exposes-edit-identity).

### Phase 2 — Security and authorization foundation

**2A. Core evaluator and route inventory.** Add pure evaluator, grant schema validation, tenant ownership helpers, route manifest, and the complete scope model including service-type scopes. Add independently authored adversarial tests. Client checks remain non-authoritative.

**2B. Sessions, revocation, audit, and admin protections.** Define durable session/revocation lifecycle, permission revisions, device handling and stream termination; complete durable audit/outbox and transaction-time admin invariants; validate storage-rule parity.

**2C. Schedule mutation and safe partial-write prototype.** Verify the transaction contract in [schedule mutation prototype](schedule-mutation-prototype.md), including per-cell compare-and-set, transaction-time auth, atomic mixed-batch denial, conflict checks, idempotency, undo/redo, service-plan saves, and performance measurements.

**2D. Shadow migration.** Add mapping report, sampled mismatch logging, feature gate, bounded legacy compatibility, rollback, and explicit category migration decisions.

Acceptance: deny by default; route × principal × tenant matrix passes; permission change takes effect on every live path within target; mutation and permission change serialize; audit failure cannot leave unaudited privilege change; field projections pass; rollback drill succeeds.

### Phase 3 — Granular team leadership

**3A. TEAM-001 stable categories.** Add the owned category entity and migrate position labels to stable category IDs. Empty values stay unassigned. Normalized label variants remain separate and flagged for review.

**Required order:** TEAM-001 stable category entities → AUTH-004 permission grant migration → TEAM-002 category/position leadership management. AUTH-004 starts after TEAM-001 so grant migration can rely on stable category identities and its ambiguity report. TEAM-002 must not start before both are complete.

**3B. Scoped roster/training operations.** Separate category participation, position, training and availability capabilities. Protect shared identity and cross-team profile slices.

**3C. Schedule patches.** Add single-cell CAS, per-cell authorization, transaction-time grant/resource validation and audit/outbox. Apply to assignment, shadow, replacement, swap, import, auto-schedule, undo/redo and every batch alias.

**3D. Publication and completion.** Keep whole-team publish at team/church scope. If category completion is needed, create separate scoped status rather than publishing the whole schedule.

Acceptance: Camera/Audio and every scenario in mutation-architecture.md pass; mixed unauthorized batch rejects atomically; revoked/moved/archived resource cannot be mutated; concurrency tests show no lost edits; no projection round-trip erases unrelated data; Firestore cost/latency/document size meet agreed SLO.

### Phase 4 — Service and volunteer permissions

**4A. Service-type grants.** Separate plan read/edit/publish, service participants, equipment, live control and Current Service Workspace. Let a Service Planner work without Teams authority.

**4B. Volunteer access.** Define own published assignment, accept/decline, availability, blockout and permitted own-profile changes. Keep public/accountless capabilities narrow and purpose-bound.

**4C. Device operation.** Map workstation/display capabilities and offline lease to exact service/output. Keep private roster out of display and offline device caches.

Acceptance: service planner can plan without broad Teams; viewer/public/workspace projections agree; private volunteer data and schedule writes stay separately authorized; devices are limited and revocable.

### Phase 5 — Permission management experience

**5A. Core UI.** Add starter presets, assign/revoke, effective-access preview, impact warning, grant provenance and revision. Add expiry UI only after backend support.

**5B. Leadership continuity.** Warn when a team/category/service type lacks an active leader; never auto-grant broader authority.

Acceptance: before/after grant change is understandable; malformed combinations are blocked server-side; archive/restore is explicit; last admin is protected; permission review is supported.

### Phase 6 — Core release verification

Run full authorization, migration, security, concurrency, privacy, performance and platform verification; adversarial review; browser/Electron/workstation/display checks; staging config checks; rollback/runbook rehearsal.

Acceptance: all tests below pass; no open Critical/High; L2 map has evidence or an owned exception; performance budgets and rollback pass.

### Phase 7 — Permission-aware notifications

Add category/team alerts, published schedule changes, availability requests, replacement workflows, recipient deduplication and history only after scoped grants exist.

Acceptance: recipients resolve from current scope at queue and dispatch; overlapping leaders deduplicate; revoked/expired leaders drop; SMS consent/channel preferences are checked at dispatch; retries are idempotent and audited.

### Phase 8 — Advanced delegation

Add temporary grants, subordinate delegation, custom presets and campus-specific scope only where product research supports them.

Acceptance: delegator cannot exceed their own capabilities/scope/expiry; parent revoke propagates; no self-promotion/admin delegation; dry-run shows effective access; malformed/concurrent updates pass tests.

## 3. Authorization test matrix

Every test asserts status, returned field projection, database effect, audit event, side effects and stale-session result. Independently author negative cases; do not rely only on tests generated from the same permission table.

| Actor/condition | Read tests | Mutation tests |
|---|---|---|
| Church administrator | Cross-church IDs, security events, member/invite, recovery and full Teams/Services projection | Explicit invite role, promotion/demotion, last-admin race, permission change plus audit transaction, recovery/step-up |
| Global Teams reader | Active teams but safe projection; no private notes/account-link fields | Deny every schedule/team/roster write |
| Global Teams editor | Compatibility projection and sensitive field rules | Whole-team operations, malformed owner IDs, cross-tenant references, schedule publication |
| Selected-team coordinator | Selected team only; relevant volunteer slice only if granted | Authorized team patch; deny other team; cross-team move requires both sides |
| Category lead | Published Media overview and Camera draft/cells; no Audio private data | Camera assignment/training/participation; deny other category, team removal/settings, whole-team publish; mixed batch all-deny |
| Position lead | Own position plus limited published overview | Exact position patch; deny sibling position/category management/new position/team delete |
| Service-only planner | Assigned service types, plan, participant status and coverage | Plan edit/publish as permitted; deny Teams schedule/roster and unrelated service type |
| Read-only user | Published/safe projection only | Deny writes, token mint and data export |
| Volunteer account | Own assignments/profile/availability only | Own accept/decline and availability; deny another person/team |
| Accountless recipient | One token-bound assignment/intake/form/replacement action | Replay, expiry, purpose mismatch, altered email/member/church ID or schedule |
| Workstation | Bound church/booth/output data only | Deny admin/roster/private fields; test offline lease expiry and reconnect |
| Display device | Bound display projection | Deny all writes/admin; cross-output and revoked-device failure |
| Public plan/schedule/board | Public allowlist/current alias session only | Token expiry/revoke/unpublish; board author ownership; no hidden/private/admin fields |
| Changed/revoked principal | REST, open SSE, old RTDB token, local state and Couch session if retained | In-flight transaction, queued send, device stream and pending batch after revoke |
| Concurrent actors | Same/different cell, move/delete, duplicates, shared-volunteer conflict | CAS, idempotent retry, stale batch, transaction retry, atomic unauthorized batch rejection |

## 4. Performance and economic guardrails

Before release, record baselines for p50/p95 authorization latency, membership/grant reads per request, transaction retry/conflict rates, listener count, schedule document size, batch size, conflict-candidate reads, notification recipients, RTDB refresh volume and audit bytes per active church.

- Evaluator reads must be bounded; batch authorization deduplicates request/transaction reads.
- Add no paid service or worker until existing Node.js/Firestore/RTDB operations are measured insufficient.
- Keep schedule writes sparse and authorization caches versioned/bounded. Diagnostic sampling never records PII or secrets.
- Alert before schedule docs reach 70% of Firestore's document-size ceiling. Track retries and aborts by church/team.
- Cap recipient and cell counts; never silently truncate a requested authorization scope.
- Profile startup/listener cost on minimum supported browser/Electron hardware.

## 5. Final acceptance checklist

- [ ] Authorized operations evidence closes deployed RTDB rules and CouchDB grants unknowns.
- [ ] Critical Couch proxy/session path removed and tested on disposable infrastructure.
- [ ] No stale broad SSE or RTDB permission path exceeds its stated revocation target.
- [ ] Stable category identity and migration review complete before category grants.
- [ ] Central policy implements fail-closed additive grants and tenant ownership.
- [ ] Every route alias, stream, import, batch and indirect write appears in route manifest.
- [ ] Public, accountless, workstation and display paths have capability/data limits and expiry.
- [ ] Roster/contact/availability/training fields have read/write classifications and safe projections.
- [ ] Partial writes preserve omitted/unowned fields; stale writes conflict rather than erase.
- [ ] Security events are durable/atomic for critical changes and contain no secrets.
- [ ] Shadow mismatches triaged; rollback rehearsal passes; legacy removal date approved.
- [ ] Adversarial, concurrency, conformance, performance and cross-platform tests pass.
- [ ] ASVS L2 requirements have evidence or owned exceptions; no unsupported compliance claim.

## 6. Decisions and evidence required

1. Operations supplies deployed RTDB rules, Firebase deployment config and CouchDB service/database ACL evidence. This audit made no production probes.
2. Product/security confirms factor requirements under ASVS L2 and the MFA/recovery options.
3. Operations chooses offline lease duration from service-day practice and managed-device capabilities.
4. Owners approve capability names, scope graph, published overview fields and the line between category participation and church roster membership.
5. Product/operations defines whether a distinct “church owner” exists. Current code supports admins and support recovery; no ownership-transfer operation was identified.
6. Phase 0 hotfix must be separately authorized and reviewed. This audit did not implement or deploy it.

