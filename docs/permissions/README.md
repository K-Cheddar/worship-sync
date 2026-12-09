# WorshipSync Permissions Audit — Phase 1

**Audit date:** 2026-12-02 (America/New_York)  
**Repository:** `worship-sync-4`  
**Branch:** `in-progress-4`  
**Audited commit:** `95455795c33008b940f21a064c1dbda8366815e2` (`fix: fence monitor publication across replication`)

## Current Phase 0B.1 / 0E follow-up (2026-12-03)

The audit below describes historical findings and a future evaluator contract. The current uncommitted increment adds independent `boards.moderate`, separates moderation from destructive board administration, adds board-only navigation and route access, hardens board mutation CSRF/Origin checks, prepares a synthetic read-only pending-admin audit, and replaces Teams schedule SSE documents with fresh-authorized invalidations and REST refreshes. See the [stable implementation tracker](implementation-tracker.md), [Phase 0 status](phase-0-status.md), [board security design](board-security-design.md), and [active-stream containment](active-stream-containment.md).

These are source changes only. CouchDB tenant isolation remains Critical because direct board/content replication still bypasses the HTTP policy. Node 24, Java 21, and the repository-pinned Firebase CLI were used for the local checks. Focused Firestore emulator and isolated performance fixtures are recorded in the tracker; GitHub Checks, browser/Electron account acceptance, and deployment evidence remain open.

## Executive summary (historical baseline)

Phase 1 is a source-level, read-only audit of the current authorization system and a proposed contract for future permission work. No application behavior, schema, production configuration, deployment setting, or other branch was changed. The only repository changes are these audit documents. The production system was not contacted. Secrets, local environment files, private keys, and volunteer records were not opened or reproduced.

The current system has useful foundations: backend membership resolution, distinct human/workstation/display credential kinds, separate Teams and Services permissions, team-specific team scopes, explicit tenant ownership checks in many handlers, safe projections for several read paths, a deny-all Firestore client rules file, and transaction/revision protections in some high-risk writes. These should be extended rather than replaced.

The audit also found one urgent boundary failure. The unauthenticated `/db` proxy forwards arbitrary methods and CouchDB paths while adding the server's shared CouchDB Basic credential. `/api/getDbSession` similarly mints a shared-credential CouchDB session without an authenticated app session. If the configured CouchDB identity can read or change church databases, a public caller can reach that identity's authority. The source path is confirmed; deployed CouchDB grants and the live environment were not examined. A separate Phase 0 hotfix is recommended before granular permissions work proceeds. The finding and proposed containment are recorded immediately in [critical-finding-couchdb-proxy.md](critical-finding-couchdb-proxy.md).

Other material findings are the absence of production Realtime Database rules in this checkout despite extensive direct client RTDB access; static permission claims in RTDB custom tokens with no evident membership-scoped permission revision; a broad Teams SSE that authenticates only at connection and keeps broadcasting complete schedule documents after revocation; invitation creation defaulting an omitted role to `admin`; and last-admin protection being checked before, rather than enforced by, the demotion transaction. The invitation issue requires an already-authorized admin caller; it is a fail-open operational default, not an unauthenticated privilege escalation.

A separate high-risk public board defect is confirmed in source: `includeHidden=true` bypasses the normal hidden-post filter and returns attendee author IDs, which the public edit/delete routes accept as ownership proof. A public board-link holder can therefore read hidden posts and tamper with another attendee's current-session post. No live board alias or content was accessed; see F-11 in [findings](findings.md#f-11--public-board-endpoint-bypasses-hidden-post-filtering-and-exposes-edit-identity).

Position `groupId` is presently an arbitrary string on a position, not an owned category entity. It has no stable category document, church/team foreign key, lifecycle, or validated membership. It cannot safely be used as an authorization scope. The minimum safe design is a stable, team-owned category record and validated position-to-category reference; qualification areas remain training taxonomy and should not become an implicit leadership scope.

The single Firestore schedule document can support near-term server-mediated scoped patches, provided each cell is authorized independently in the transaction and the mutation checks current grants and resource ownership at commit time. Existing batch edits already have per-cell expected-value checks and idempotency receipts. The single-cell endpoint lacks the same stale-cell compare. Both still transact on the whole schedule document, so unrelated edits contend, and current route authorization is team-wide before the transaction. This is a viable first design with measurable contention and document-size limits, not a validated high-scale guarantee.

## Phase 1 baseline status and limits

| Area | Result |
|---|---|
| Branch and ancestry | Verified before audit; see [architecture inventory](architecture-and-endpoints.md#branch-and-scope). |
| Existing authorization implementation | Source reviewed across auth, Teams, scheduling, Services, device, public-link, and data boundaries. |
| Protected endpoint inventory | Guard/data paths by family in [architecture inventory](architecture-and-endpoints.md#protected-endpoint-inventory), plus a static [method/path registration index](route-registration-index.md). |
| Proposed evaluator and capability matrix | Specified in [authorization contract](authorization-contract.md). |
| Schedule and partial-write spike | Completed as a source-based design decision in [mutation architecture](mutation-architecture.md). |
| Sensitive data, offline, revocation | Source inventory plus explicitly unresolved deployed-rule and local-device questions in [data and revocation](data-and-revocation.md). |
| Existing tests executed | 276 passed, 0 failed across the suites listed in [verification](migration-roadmap-and-acceptance.md#phase-1-verification-executed); local Node `v22.23.1` is below the declared Node `24.x` runtime. |
| Industry and ASVS | Current official documentation checked; no claim of ASVS compliance. See [benchmark and ASVS map](benchmark-and-asvs.md). |
| Production verification | Not performed by design. RTDB production rules, CouchDB grants, tenant data, deployed headers, and live revocation were not available in this checkout. |
| Implementation | Not started. Phase 2 is not authorized by this audit request. |

The audit cannot attest to production deployment state, secret grants, RTDB rules in Firebase Console, CouchDB security objects, currently deployed code, browser/Electron local data on user devices, or actual production request behavior. The code-level conclusions should be checked against the deployment manifest and live configuration by the authorized operations owner before those questions are closed.

## Current next step

The isolated AUTH-001 foundation is now implemented on `in-progress-4`; its shadow comparisons remain opt-in and production enforcement remains explicitly gated. SEC-001 CouchDB isolation and SEC-008 deployment verification remain separate production release gates. No production verification or deployment was performed. See the [implementation tracker](implementation-tracker.md), [Phase 0 status](phase-0-status.md), [authorization contract](authorization-contract.md), and [board-only manual acceptance](board-only-manual-acceptance.md).

## Additional Phase 0 documents

1. [Phase 0 status](phase-0-status.md) — implementation status, local verification, and blockers.
2. [CouchDB branch compatibility](couchdb-branch-compatibility.md) — candidate `in-progress-2` work and cutover dependencies.
3. [Deployment evidence checklist](deployment-evidence-checklist.md) — authorized verification evidence still required.
4. [Board security design](board-security-design.md) — owner credential, projections, compatibility, and remaining direct-sync gap.
5. [Invitation/admin protection](invitation-and-administrator-protection.md) — explicit role defaults, transaction invariant, and audit boundary.
6. [Database authorization evidence](database-authorization-evidence.md) — source inventory for Firestore, RTDB, CouchDB, and media providers.
7. [Active-stream containment](active-stream-containment.md) — invalidation architecture, current guarantees, measurements, and remaining verification.
8. [Session architecture recommendation](session-architecture-recommendation.md) — MemoryStore impact and Phase 2 options.
9. [Schedule mutation prototype](schedule-mutation-prototype.md) — Phase 2C scenarios, transaction contract, and measurements.
10. [Board-only manual acceptance](board-only-manual-acceptance.md) — required isolated-browser and Electron account checks, including the local Electron build command.
11. [Repository owner operations checklist](owner-operations-checklist.md) — SEC-001 CouchDB remediation and SEC-008 deployment evidence handoff.

## Documents

1. [Architecture and protected endpoint analysis](architecture-and-endpoints.md) — current roles, principals, data stores, route families, and branch comparison.
2. [Route method/path index](route-registration-index.md) — literal HTTP method/path registrations with source lines and path-scoped middleware mounts.
3. [Authorization contract and capability matrix](authorization-contract.md) — scopes, grants, inheritance, presets, evaluator behavior, and valid/invalid capability combinations.
4. [Security findings and verification](findings.md) — severity, evidence, impact, remediation phase, and regression requirements.
5. [Schedule and partial-write architecture](mutation-architecture.md) — concurrency scenarios, storage alternatives, cost model, and safe projection/update rules.
6. [Sensitive data, revocation, and offline continuity](data-and-revocation.md) — data surfaces, live access, device scope, proposed revocation targets, and continuity lease.
7. [Industry benchmark and OWASP ASVS 5.0 L2 map](benchmark-and-asvs.md) — verified official product documentation and requirement-to-control mapping.
8. [Migration, roadmap, and release acceptance](migration-roadmap-and-acceptance.md) — backward compatibility, rollback, phased work, tests, and release gates.
9. [AUTH-004 permission grant migration and lifecycle](authorization-grant-migration.md) — durable membership authority, scoped migration, conflicts, rollback, invitations, and development-only lifecycle.

