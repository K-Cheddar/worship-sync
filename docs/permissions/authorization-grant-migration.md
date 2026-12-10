# AUTH-004 Permission Grant Migration and Lifecycle

## Scope and rollout boundary

AUTH-004 establishes persisted, validated grants and a per-membership migration path for isolated development. It does not enable production migration or granular production enforcement, deploy candidate rules, or merge PR #462. The isolated TEAM-002 implementation is documented separately in [Team Leadership Foundation](team-leadership.md). Production cutover remains blocked until the endpoint, client, security, and release gates in the [implementation tracker](implementation-tracker.md) are satisfied.

The migration CLI accepts only a loopback Firestore emulator using project `demo-worshipsync`. Apply work must use a disposable emulator fixture; there is no supported remote-project mode in this increment.

## Durable membership authority

Grants live in `memberships.authorizationGrants` so transaction-time authorization can read them with the membership revision. Each grant has a stable ID, capability, paired scope, active or revoked status, optional restrictions and expiry, provenance, actor and timestamp metadata, and migration metadata where applicable. The existing capability registry is the schema authority. Valid scopes include church, team, category, position, service type, and self where the capability permits it. Ownership must resolve through the current church-owned resource directory; archived, missing, malformed, or cross-church scopes do not authorize.

`memberships.authorizationState` selects exactly one source:

| Source | Effective authority |
| --- | --- |
| `legacy-authoritative` | Existing role and permission fields. Any grant documents are inert. Missing state is treated this way for old records. |
| `shadow-prepared` | Legacy fields remain authoritative. Prepared grants are stored for review and comparison only. |
| `grant-authoritative` | Valid durable grants only. Legacy permission fields cannot restore removed authority. |

Prepared records bind their grants to both `preparedPermissionRevision` and a SHA-256 fingerprint of the source identity and legacy permission fields. The scheduled mutation resolver uses this source selector, so it never unions legacy grants with durable grants. Dynamic volunteer identity, current roster membership, and device authorization continue to resolve through their existing trusted sources rather than becoming permanent management grants.

Grant-authoritative memberships receive a narrow compatibility projection for old endpoints: only a valid reserved administrator grant projects to legacy admin; other memberships receive deny-only legacy permissions. Legacy permission mutation handlers reject grant-authoritative memberships with a grant-aware-client conflict. The projection is a safety boundary during endpoint adoption, not an application-wide replacement for route authorization.

## Approved legacy mapping

The mapper is `shared/authorization/legacyCompatibility.js`; the migration validates mapped grants against current ownership before proposing or writing them.

| Existing field or authority | Durable result |
| --- | --- |
| Active church admin | Non-expiring reserved `church.admin` grant plus explicit `boards.view`, `boards.moderate`, and `boards.administer` grants scoped to that church. The last-admin invariant remains transactionally enforced. |
| Ordinary member | No implicit management grants. Self-service and roster-derived access continue to use current verified identity and membership facts. |
| Global Teams `edit` / `view` | Church-scoped Teams capabilities matching the existing edit or read behavior. View never maps to assignment writes. |
| `permissions.teamScopes[teamId]` edit / view | The corresponding management or read capabilities scoped only to that owned team. |
| Services `edit` / `view` | Independent church-scoped planning, participant, template and operations capabilities matching the existing level. No Teams or Controller authority is inferred. |
| Controller `full`, `music`, `view` | Existing Controller capabilities remain separate. Full maps to operate/content capabilities; music and view remain narrower. |
| Explicit Board moderation | Independent `boards.view` and `boards.moderate` grants only when the corresponding explicit Board moderation field grants them. |
| Inherited Board authority | Preserve the approved policy for church administrators, human Controller Full operators, and eligible paired Full workstations with `boards.view`, `boards.moderate`, and `boards.administer` grants. These are compatibility grants, not a new destructive grant. `boards.delete` remains separate and is not implied by Controller Full or workstation pairing. |
| Category/position leadership, qualifications, or schedule history | No authority is inferred. Existing explicit category/position grants are ownership-validated and preserved only when their provenance is known. |
| Service participation | No service-type grant is inferred. |
| Paired workstation/display | Remains device authorization and is not converted into human grants. |

View and edit grants remain paired with their exact scope. Camera Edit plus Audio View cannot authorize Audio Edit.

## Migration CLI and report

Dry-run is the default and performs no Firestore, report, or checkpoint writes. A church ID is mandatory. Membership targeting, bounded pages, cursor continuation, apply, and resume are supported. A resume checkpoint is written only during apply, and each target is re-read transactionally before mutation.

Example against the local emulator:

```powershell
$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
npm run migrate:authorization-grants:dry-run -- --church=demo-church
npm run migrate:authorization-grants -- --church=demo-church --apply
```

Apply writes a privacy-safe report under `.migration-reports/` and a local checkpoint. A resumed apply uses the same church and checkpoint. Review `successful`, `complete`, unresolved reason codes, and the report before considering a cohort prepared. Pagination completion alone is not success. The command exits with status 2 when rows remain unresolved or a batch is incomplete.

The report includes inspected, eligible, prepared, already prepared, already authoritative, inactive, grant counts by family and scope, explicit grant counts, pending invite review, missing/archived/cross-church scopes, ambiguous provenance, known access changes, estimated and actual Firestore reads/writes/transactions, elapsed time, document-size estimates, verification results, and opaque subject references. Valid independent grants not derived from legacy fields are retained and listed as potential access expansions by family and scope type, without exposing grant or resource IDs; they require endpoint shadow verification and explicit cutover approval for any resulting mismatch. Reports do not contain raw user emails, names, membership IDs, or grant payloads.

The transaction rechecks the current membership fingerprint and current resource ownership before writing. A concurrent edit is reported and left untouched. Grant identities are deterministic. Membership state, revision, audit record, and outbox intent commit atomically; retry recognizes prepared state without duplicate grants or audit events. Valid independently-provenanced explicit grants are retained. Unknown provenance, duplicate IDs, invalid grant sets, invalid roles, and unsafe scopes remain conflicts for review.

## Grant lifecycle and rollback

`server/authorizationGrantLifecycle.js` provides internal server-side create, modify, revoke, prepared-state rollback, and guarded activation primitives. It exposes no experimental grant-management route. Mutations require the actor's current church administrator authority and recheck target scope ownership in the Firestore transaction. They increment the membership revision and atomically write audit and propagation outbox records. Modify and revoke use the existing restrictive fencing protocol; post-commit dispatch failure leaves the committed operation pending rather than reporting it as rolled back. Reserved admin grants cannot expire, and removing the last active administrator is rejected.

Before authority cutover, `rollbackPreparedMembership` can return a `shadow-prepared` membership to `legacy-authoritative`. It increments the revision and writes audit/outbox atomically while retaining grant documents as inert records. It refuses a `grant-authoritative` membership; it cannot silently restore legacy access or reactivate a revoked grant. Corrections after cutover require a new authorized higher-revision mutation. A stale backup or old authorization record must never be replayed as a rollback.

Grant modification and revocation require the expected `grantRevision`. Stale submissions return a structured `409 AUTHORIZATION_CONFLICT`; exact retries of a committed modification or revocation remain idempotent. Permission changes still use the membership permission revision, transactional audit, outbox, and restrictive fence.

Activation requires a current admin, an unchanged prepared fingerprint and revision, validated grant ownership, and a server-controlled verification record bound to the church, membership, prepared grant fingerprint, permission revision, authorization schema and policy versions, verified endpoint-family coverage, reviewed mismatch results, and applicable approval references. Caller-supplied family lists or mismatch assertions are not activation evidence. Any relevant grant or policy change makes the record stale. Both grant mutation and activation are explicitly unavailable when `NODE_ENV=production` in this increment. No production cutover was run.

## Invitations and account continuity

Newly provisioned administrator memberships start as explicitly `legacy-authoritative` with their existing role and fields. Ordinary invitations require an explicit `admin` or `member` role and retain their normalized Teams, Services, Controller, and Board permissions through acceptance. Missing or invalid pending invite roles/permissions are reported for review and are never upgraded to admin. Valid pending invitations are deferred and left unchanged by migration.

Grant-bearing pending invitations are reported for grant-aware review and are not migrated or accepted by the legacy acceptance path until that path can preserve their grants. This avoids silently dropping invite authority. On membership reactivation, stale active grants from a prior grant-authoritative lifecycle are revoked before the membership returns to legacy authority. Account recovery preserves a grant-authoritative source and uses a validated reserved admin grant when administrator recovery requires it.

## Shadow comparison and compatibility findings

Shadow mode remains opt-in and production-default-off. Selected Controller, Board, membership-admin, Teams, Services, schedule-detail, and SSE observations compare the actual legacy guard decision with the evaluator using the current principal and resource facts available on those paths. Comparison is asynchronous, mismatch-only, deduplicated, bounded, redacted, and cannot change route enforcement. It distinguishes intended compatibility, confirmed legacy vulnerabilities, unexpected expansions/reductions, and indeterminate context. Full endpoint coverage and sustained staging evidence remain required before any cutover; no broad shadow logging was enabled.

Controller Full to Board Moderation is expected compatibility: shadow comparison now requires `boards.moderate` to allow for Controller Full humans and eligible paired workstations. Board-only moderators remain moderation-only. Dynamic self-service and roster behavior remains separate from management-grant comparisons. AUTH-003 still requires current application-credential and trusted-device binding, temporary conflict-lookup error preservation, and complete assignment mutation-path integration before normal schedule endpoint integration or production enforcement.

## TEAM-001 follow-ups and TEAM-002 relationship

The TEAM-001 category migration now reports unresolved ambiguous/malformed labels and exits non-successfully while any remain. Position category reassignment and category archival create their security events inside the same Firestore transaction as the authority-changing category update.

TEAM-001 provides stable category identity and ownership for the separate TEAM-002 leadership foundation. TEAM-002 now adds versioned leadership grant groups, scoped roster access, and transaction-time credential, device, membership, grant, and resource checks. The owner selected the centralized Option B management UI, now implemented on `in-progress-4`; normal schedule/read paths remain separate work. None of this enables production migration or granular enforcement.

## Verification and representative measurements

The final local emulator and full CI evidence is recorded in the AUTH-004 section of the [implementation tracker](implementation-tracker.md). The following synthetic measurements describe a local Firestore emulator sample, not production latency or traffic:

| Measurement | Sample |
| --- | ---: |
| Migration cohort | 15 memberships inspected; 10 prepared; 6 unresolved records across unsafe scope, provenance, and invitation review |
| Grants per prepared membership | 0 minimum; 2 median; 25 maximum |
| Membership JSON size | 4,061 bytes total before and 47,565 estimated after; maximum document 768 bytes before and 16,141 after |
| Firestore migration operations | 89 reads, 30 writes, 10 membership transactions; approximately 0.9 seconds for this synthetic cohort |
| Lifecycle transaction, create / modify / revoke | 7 / 8 / 8 transactional reads and 3 / 4 / 4 writes. Modify/revoke counts exclude the separate fencing and outbox delivery transactions. |
| Evaluator, one grant / 100-grant late match | 0.23 / 0.40 μs p50/p95 and 0.24 / 0.37 μs p50/p95, respectively, in the local synthetic benchmark |
| Legacy-only / legacy-plus-shadow adapter | 0.22 / 0.34 μs versus 2.16 / 2.55 μs p50/p95. The benchmark used one mocked context resolution per decision and did not include Firestore reads. |
| Shadow mismatch storm | 25,000 repeated mismatches emitted one bounded, deduplicated log record. |

The evaluator itself performs no database reads. Migration and lifecycle read counts above include transaction-time ownership checks. Shadow resolver reads depend on the selected route context and are not represented as zero across all routes.

Membership storage remains well below Firestore's document-size ceiling in this cohort. Continue to measure high-grant memberships and transaction latency before considering a different storage model.
