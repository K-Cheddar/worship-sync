# Authorization Contract and AUTH-001 Implementation

This document preserves the approved authorization contract and records its first isolated implementation. The existing production policies remain authoritative unless a non-production feature flag explicitly enables the new adapter. The current system is described in [architecture-and-endpoints.md](architecture-and-endpoints.md).

## Current isolated implementation status

The current checkout advances that foundation through AUTH-004, TEAM-002, and TEAM-003B. The registry now contains 58 capabilities under policy `auth-001.3`, including scoped participation management. AUTH-004 preserves the approved inherited Board authority while keeping destructive Board deletion separate, adds stale-grant concurrency checks, and requires server-controlled activation evidence. TEAM-002 adds versioned Team, Category, and Position leadership presets, atomically persisted grant groups, scoped roster projections and field-level mutations, and an AUTH-003 scheduling executor that verifies the current human app credential and trusted device inside its transaction. TEAM-003A integrates persisted-grant schedule reads; TEAM-003B routes normal manual assignment edits through the scoped executor in isolated development.

These changes remain isolated development work. Grant-authoritative enforcement and the leadership/schedule prototype are unavailable in production; normal scheduling mutations still require route-by-route adoption before they can safely consume granular leadership. The [TEAM-002 design and verification record](team-leadership.md) describes the leadership boundaries, measurements, and owner-selected centralized management UI. PR #462 remains unmerged; no production data or deployment configuration was accessed.

TEAM-003B manual assignment integration is implemented for scoped cell edits, multi-cell paste, moves, swaps, undo/redo, and shadows. Other writer paths remain denied to grant-authoritative non-admins unless separately authorized and integrated. The current route inventory is in the [schedule route coverage matrix](schedule-route-coverage.md). Legacy-authoritative users retain their established route policies; grant-authoritative non-admins must not regain access through legacy permission fields. Production migration and enforcement remain out of scope.

## AUTH-001 implementation status (2026-12-05)

The shared pure evaluator is implemented in `shared/authorization/`. It currently registers the capability IDs and six scope types `church`, `team`, `category`, `position`, `serviceType`, and `self`. Decisions have `allow`, `deny`, or `indeterminate` status, a stable reason code, and policy version `auth-001.2`; authentication denial is marked with `kind: authentication`. The evaluator takes an explicit time, principal, church, resource, and authoritative ownership directory. It performs no infrastructure reads. The server resolver/adapter is separate and treats incomplete or unavailable authority as indeterminate.

Grants are additive while capability and scope remain bound to the same grant. Team, category, and position ownership is resolved through active server-supplied records; service type is a separate scope and may also constrain a team grant. A move helper requires the same capability on both its source and destination. Self grants require linked user and volunteer identity. Restrictions are allowlisted (`serviceTypeIds`, `outputIds`); unknown grant fields, unsupported delegation sources, invalid/inactive scopes, expiry, and ownership mismatches cannot grant access. The legacy adapter maps existing Admin, Controller, Teams, Services, board moderation, workstation/display, and self-link state for staged comparison. Public-link, attendee-owner-capability, and unlinked guest workflows remain on their existing purpose-bound route policies and are not flattened into church-member grants; the new evaluator does not authorize those flows.

`server/authorizationAdapter.js` keeps existing authorization authoritative by default. `AUTHZ_SHADOW_MODE` is off unless exactly `true`; shadow decisions are mismatch-only and redacted, deduplicated for 60 seconds, and bounded to 500 remembered keys. Diagnostics are best-effort and cannot change route behavior. Granular enforcement is off in production unless both `AUTHZ_GRANULAR_ENFORCEMENT=true` and the explicit `AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED=true` gate are supplied. No environment or deployment config was changed. Optional comparisons cover representative Teams, Services, Controller, board and session/SSE paths, not every authorization route.

Proposed shadow review date: **2027-01-05**, or before any production enforcement approval, whichever comes first. Shadow mode should be sunset only after at least 30 consecutive days of approved staging traffic covering the selected integrations, zero unexplained cases where the new evaluator allows a legacy denial, and every deny mismatch is classified with affected workflows verified. If those conditions are not met by the review date, keep shadow default-off and document a dated owner-approved extension; do not leave a permanent dual-policy mode without review.

This increment does **not** implement persistent grants, grant management/delegation workflows, membership-scoped monotonic permission revisions, transaction-time grant propagation, authorization cache leases, category entity migration, or complete route adoption. The legacy category/team adapter only uses existing stable team IDs; free-text position group labels are not trusted. Board-only authority remains separate. AUTH-002 must design durable membership/device revisions and propagation before RTDB candidate rules can work with issued credentials. Do not treat the evaluator foundation as production rollout approval.

### Registered capability-to-scope applicability

The following groups enumerate all 58 IDs in `CAPABILITY_REGISTRY`. `Church` grants apply at the church resource; inheritance is only the exact downward relationship named in the table. “Organizational” means church/team/category/position grant scopes with church → team/category/position, team → category/position, and category → position inheritance. Exact category or position grants do not flow to sibling scopes. Service-type restriction narrows a grant by an allowlisted service-type ID; it does not make service type a child of a team.

| Domain / capability IDs | Grant scopes and inheritance | Principal/restriction notes |
|---|---|---|
| Church: `church.admin`, `church.accounts.manage`, `church.memberships.manage`, `church.invitations.manage`, `church.permissions.assign`, `church.devices.manage`, `church.settings.manage` | Church only; no descendants | Active human church administrator grant is the explicit administrative override. |
| Teams organizational: `teams.view`, `teams.roster.view`, `teams.participation.manage`, `teams.qualifications.manage`, `teams.training.manage`, `teams.availability.view`, `teams.schedule.viewPublished`, `teams.schedule.viewDraft`, `teams.schedule.assignments.create`, `teams.schedule.assignments.edit`, `teams.schedule.assignments.remove`, `teams.replacements.manage`, `teams.shadows.manage`, `teams.replacements.invite` | Organizational | Participation, availability, schedule view, assignment, replacement, and replacement-invite grants may carry a service-type restriction. |
| Team administration: `teams.admin`, `teams.volunteers.manage`, `teams.categories.manage`, `teams.positions.manage`, `teams.schedule.publish`, `teams.schedule.archive`, `notifications.settings.manage` | Church or team; church grants inherit to team only | No category/position grant. Whole-team publication remains team-level or church-level. |
| Scheduling generation: `teams.schedule.generate` | Church/team/category/position; church inherits to team/category/position; team inherits to category/position; category and position grants are exact | May carry service-type restriction. |
| Services: `services.plan.view`, `services.plan.edit`, `services.plan.publish`, `services.templates.manage`, `services.participants.view`, `services.participants.manage`, `services.equipment.manage`, `services.operations.plan` | Church or service type; church inherits to service type | Human/workstation only. A service-type grant does not authorize Teams. |
| Controller view: `controller.presentation.view` | Church only | Human/workstation/display; display authority is bound to its output ID. |
| Controller operation: `controller.presentation.operate`, `controller.liveOutput.control` | Church or service type; church inherits to service type | Human/workstation; may be restricted to named service types. |
| Controller editing: `controller.presentation.content.edit` | Church only | Human/workstation. |
| Controller library/resources: `controller.music.edit`, `controller.library.manage`, `controller.resources.access` | Church only | Human only. The legacy mapping keeps resource browsing human-only even for a Full workstation. |
| Boards: `boards.view`, `boards.moderate`, `boards.administer` | Church only | Human/workstation. Moderation remains independent of Controller/Teams/Services. |
| Destructive boards: `boards.delete` | Church only | Human only. |
| Notifications, organizational unrestricted: `notifications.volunteers.send`, `notifications.leadership.send` | Organizational | Human only; recipient/consent policy remains a separate check. |
| Notifications, service-restricted: `notifications.schedule.send`, `notifications.availability.request`, `notifications.replacements.invite` | Organizational | Human only; may carry a service-type restriction. |
| Self service: `self.schedule.view`, `self.availability.manage`, `self.assignment.respond`, `self.profile.view`, `self.profile.edit` | Self only; exact linked identity | Human only; resource owner user/volunteer IDs must match the resolved principal. |

This registry is the internal authorization vocabulary, not a user-facing checkbox list. `shared/authorization/capabilities.js` is the executable source of these definitions; the generated matrix test checks each declared scope and all exact/inherited target combinations.

## Phase 0 approved architecture decisions

The following decisions are approved for the future authorization design. They are contract constraints, not an implementation claim:

- Keep scope and capability associated within each additive grant. Authorization denies by default; never union a capability from one grant with a scope from another.
- Include service-type scope in the evaluator model from Phase 2A. Teams authority and service authority stay independent.
- Keep leadership authority independent of scheduling eligibility. A leader need not be a volunteer in the same scope, and volunteer eligibility does not grant leadership.
- Evaluate expiry at decision and transaction time. Deleted/archived scopes become inactive and never silently widen to a parent scope.
- Delegation cannot exceed the delegator's effective capability, scope, or expiry. No self-promotion or admin delegation.
- A preset assignment snapshots grants. Editing a preset later does not silently mutate existing grants; any bulk review/apply must be explicit, authorized, previewed, and audited.
- Before migrating free-text position groups, produce a dry-run report for case/whitespace variants, duplicates, ambiguous/empty/orphaned values, ordering, and layout. Same-named categories in different teams remain distinct. Do not infer leadership from labels or qualifications; use stable server-validated IDs and a bounded legacy-client window.
- Proposed visibility: category leads may see the overall published team schedule through a privacy-safe projection and their authorized draft assignment details; other categories' draft data is limited to necessary context; private availability reasons and unrelated volunteer data stay restricted. Whole-team publication remains a separate team-level capability.
- Do not add a blanket service-day revocation exemption. Paired booth presentation leases are a separate policy with an eight-hour proposed ceiling and must not carry restricted roster data. Teams and Services restricted-cache freshness is 24 hours from the last successful authorization check. A successful bootstrap, authorized REST response, or SSE authorization heartbeat renews the lease; the same expiry applies offline and when authorization is indeterminate. The server issues the expiry and server time; the client estimates server time and fails closed on expiry or local-clock rollback. Expiry hides and clears restricted in-memory projections until a fresh check succeeds. Queued offline writes may remain recoverable but must be reauthorized server-side at replay and each cell must be checked against current grants. Client leases are a stale-data usability limit, not a security boundary; especially sensitive fields must stay out of offline caches.

## AUTH-001 contract and remaining requirements

The implementation and later milestones must preserve these decisions:

- Return explicit `allow`, `deny`, and `indeterminate` authorization outcomes. Keep authentication failure separately identifiable. Separate a pure deterministic capability evaluator from infrastructure-dependent identity and membership resolution.
- Evaluate capability and scope together for church, team, category, position, service type, and self scopes. Grants combine by additive union only; no capability from one grant can be paired with another grant's broader scope.
- Keep Controller, Teams, Services, and Board Moderation permissions independent. Validate tenant and resource ownership from authoritative server state for every request and transaction.
- Generate positive and negative policy-matrix tests from the capability/scope model. Preserve a bounded legacy-permission compatibility adapter during migration.
- Use membership-scoped permission revisions and the shared authenticated SSE lifecycle. Propagate revisions atomically where possible; do not authorize from revisions alone until propagation reliability has been demonstrated.
- Begin with shadow comparison against legacy authorization. Log mismatches only, with no sensitive data. Define a sunset date/condition for shadow mode.
- Keep granular authorization feature flags disabled in production until its security boundaries, migration evidence, and release requirements are satisfied.
- Presets are snapshots. Any bulk update requires an authorized preview, controlled application, and auditable result; changing a preset must not silently rewrite existing grants.

See [schedule mutation prototype](schedule-mutation-prototype.md) for the transaction-level verification plan and [migration roadmap](migration-roadmap-and-acceptance.md) for sequencing.

## Current Phase 0B.1 board authorization decision (2026-12-03)

This small compatibility policy is implemented in `server/boardAccessPolicy.js`; it is not the centralized evaluator described below.

| Principal | Effective moderation | Destructive board administration |
|---|---:|---:|
| Active human church administrator | Yes | Yes |
| Active human with Full Controller access | Yes | Yes |
| Eligible paired Full workstation in its authorized church | Yes | Yes |
| Active human with `permissions.boards.moderate === true` | Yes | No |
| Music/View Controller, Services-only, Teams-only, or ordinary volunteer without explicit grant | No | No |
| Display, public attendee, revoked principal, malformed grant, or cross-church principal | No | No |

Grants are additive. Turning off the explicit `boards.moderate` bit does not remove moderation inherited from admin/Full access. `permissions.boards.moderate` is the future `boards.moderate` capability and is normalized to an exact boolean; truthy strings or numbers do not grant access. Workstation access remains determined by its own Full paired-device authority.

Moderation covers viewing hidden posts and hide/unhide/highlight operations. Board creation, alias rename/delete, session reset, and persistent presentation configuration require effective board administration. The UI presents the Board Moderation toggle to church admins, explains inherited admin/Full access, and allows a Board-only human with no Controller, Teams, or Services access to open Boards, Account, and sign-out flows. Server route guards remain authoritative and check the active church/database before touching board documents.

The independent grant does not authorize presentation operation, song/media administration, schedules, service planning, volunteer data, or church account administration. Direct PouchDB replication remains outside these HTTP route checks, so SEC-001/SEC-002 are not closed by this policy. Migration to AUTH-001 must preserve admin, Full Controller, and eligible workstation inheritance unless a separately reviewed product change narrows it.

## 1. Decision inputs and default

Every protected decision evaluates a tuple:

```text
subject + action/capability + resource + resource state + request context
```

The server is authoritative. Missing, malformed, stale, unknown, archived, or cross-church ownership data denies access. UI gating is a usability hint only. A route must authorize the requested function and the specific data item, and restrict sensitive fields in both reads and writes. Tenant ownership comes from the authoritative record, not the path or caller's claims alone.

The decision pipeline is:

1. Resolve the principal and session kind; verify credential is active and not revoked.
2. Resolve active membership in the resource's church, except for explicitly supported self-service/public capabilities.
3. Load authoritative resource ownership and state; require `resource.churchId === requestedChurchId`.
4. Resolve current grants, including active team/category/position/service-type ancestors and expiry.
5. Match a single grant's capability and scope together. Do not independently union capability names and scope names.
6. Enforce per-field projection/write policy, workflow state, CSRF, consent, and rate limits as separate required controls.
7. For mutations, repeat or bind the authorization facts inside the transaction so a revocation or resource move ordered before commit prevents the write.
8. Record required security events without storing secrets or unnecessary private values.

Conceptual result:

```ts
authorize({ subject, capability, resource, context }) ->
  { allowed: true, matchedGrantIds: string[] }
  | { allowed: false, reasonCode: string }
```

`reasonCode` is for safe diagnostics, not user-visible disclosure of protected resource existence. Public responses should avoid confirming cross-tenant identifiers.

## 2. Grant representation

Store each grant as a complete permission edge, not separate capability and scope arrays that are merged independently:

```ts
type Grant = {
  grantId: string;
  churchId: string;
  scope: { type: "church" | "team" | "category" | "position" | "serviceType" | "self"; id: string };
  capabilities: string[];
  restrictions?: {
    serviceTypeIds?: string[];
    fieldSets?: string[];
  };
  source: { kind: "direct" | "preset" | "legacy" | "delegated"; id?: string };
  grantedBy: string;
  createdAt: string;
  expiresAt?: string;
  delegatedFromGrantId?: string;
  revision: number;
};
```

The server validates every enum, ID, resource owner, capability/scope combination, restriction and expiry. A client cannot submit `churchId` independently of the authoritative target. Unknown fields are rejected or ignored only after a strict schema decision; dangerous fields must never be mass-assigned.

For small churches, multi-team responsibility is a collection of team grants. Do not create a separate ministry hierarchy unless later product evidence requires it. Organization campus/location scopes remain reserved future dimensions; they are not implicit aliases for church/team scope.

## 3. Scope hierarchy and inheritance

Supported initial hierarchy:

```text
church
  └─ team
      └─ category (position group)
          └─ position
```

Services use a separate resource branch:

```text
church
  └─ service type
      └─ service plan / occurrence
```

`self` names only the authenticated human's linked volunteer/person record. It does not authorize other members of a household, team, or church.

An ancestor grant can apply downward only where the capability says it is inheritable. Example: a Team schedule-edit grant covers that team's categories and positions. A Category schedule-edit grant covers positions whose current category reference resolves to that category. A Position grant covers that position only. A `serviceType` grant cannot satisfy a Team operation, and a Team grant cannot silently become a Service Plan edit grant.

For the representative Camera Lead case, a separate `schedule.viewPublishedTeamOverview` capability at category scope may provide a published, read-only team overview. It does not grant other-category draft detail, contact data, or write authority. Category/position-scoped draft reads return only authorized assignment cells plus explicitly approved non-sensitive context needed for conflicts and coverage.

## 4. Grant composition and role semantics

- Valid grants combine additively: access is granted if at least one valid grant matches the complete capability/scope/resource tuple.
- No explicit deny grants in the initial design. Avoid precedence algorithms until a verified use case needs deny semantics.
- Capability and scope remain associated in every grant. **Camera Edit + Audio View means Camera Edit and Audio View; it never means Audio Edit.**
- Restrictions intersect the grant. A service-type list narrows a capability; it is not unioned with an unrelated grant's service types.
- `admin` remains a protected membership/authority role, not a preset. An active church admin receives reserved church-wide authority by policy. Admin grant changes require the existing admin path until step-up rules are designed.
- Volunteer roster membership, position qualification and `isTeamLead` are not authority grants. A team lead label may be a migration hint, never an authorization source once the grant model is active.
- A human can hold Camera Lead, Service Planner and Presentation Operator simultaneously through independent grants; each consumer evaluates only the requested capability.

## 5. Presets

Presets are templates that create a snapshot of grant records when assigned. Editing a preset later affects future assignments only. It does not silently expand or shrink current users' access. Existing grants retain provenance (`source.kind = preset`, preset version/id) for review, but remain individually auditable and revocable.

Recommended starter presets are small and capability-oriented: Church Admin (reserved), Team Coordinator, Category Lead, Scheduler, Service Planner, Presentation Editor, Presentation Operator, Volunteer, and Read-only. Presets may create multiple scoped grants; they do not become hidden authorization roles. Custom presets can wait until the core grants and effective-access summary are stable.

## 6. Capability-to-scope matrix

Legend: **✓** suitable at that scope; **△** only as a deliberately limited projection/operation with additional restrictions; **—** invalid or not planned. A parent grant may inherit downward where stated above. This is the target matrix, not current behavior.

| Capability | Church | Selected teams | Team | Category | Position | Service type | Self |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| View team list/summary | ✓ | ✓ | ✓ | △ | △ | — | — |
| View operational team details | ✓ | ✓ | ✓ | △ | △ | — | — |
| Manage team-wide membership / remove from whole team | ✓ | ✓ | ✓ | — | — | — | — |
| Manage category participation / category roster slice | ✓ | ✓ | ✓ | ✓ | △ | — | — |
| Manage positions and category assignment | ✓ | ✓ | ✓ | △ | — | — | — |
| Manage qualifications and training records | ✓ | ✓ | ✓ | ✓ | △ | — | — |
| Manage shared volunteer identity/contact fields | ✓ | △ | △ | — | — | — | — |
| View volunteer contact information | ✓ | △ | △ | △ | △ | △ | — |
| View availability (without private reasons) | ✓ | ✓ | ✓ | ✓ | ✓ | △ | — |
| View draft schedule | ✓ | ✓ | ✓ | ✓ | ✓ | △ | — |
| View published schedule overview | ✓ | ✓ | ✓ | △ | △ | △ | △ |
| View own published assignment | — | — | — | — | — | — | ✓ |
| Edit schedule assignments | ✓ | ✓ | ✓ | ✓ | ✓ | — | — |
| Manage shadows/reverse shadows | ✓ | ✓ | ✓ | ✓ | ✓ | — | — |
| Run automatic scheduling | ✓ | ✓ | ✓ | △ | △ | — | — |
| Manage replacements | ✓ | ✓ | ✓ | ✓ | ✓ | — | — |
| Mark category/team scheduling complete | ✓ | ✓ | ✓ | ✓ | — | — | — |
| Publish/unpublish whole team schedule | ✓ | ✓ | ✓ | — | — | — | — |
| Manage team-wide settings | ✓ | ✓ | ✓ | — | — | — | — |
| Message volunteers | ✓ | ✓ | ✓ | ✓ | ✓ | △ | — |
| Request availability | ✓ | ✓ | ✓ | ✓ | △ | — | — |
| View delivery history | ✓ | ✓ | ✓ | △ | △ | △ | — |
| Configure church/team automation | ✓ | △ | ✓ | — | — | ✓ | — |
| View service plans | ✓ | △ | △ | — | — | ✓ | △ |
| Edit service plans | ✓ | — | — | — | — | ✓ | — |
| Publish service plans/share links | ✓ | — | — | — | — | ✓ | — |
| View service participants | ✓ | △ | △ | △ | △ | ✓ | △ |
| Manage service-plan participant assignments | ✓ | — | — | — | — | ✓ | — |
| Manage service equipment | ✓ | — | — | — | — | ✓ | — |
| Control live service | ✓ | — | — | — | — | ✓ | — |
| Edit presentation content | ✓ | — | — | — | — | △ | — |
| Operate presentation | ✓ | — | — | — | — | △ | — |
| Manage account permissions | ✓ (admin only) | — | — | — | — | — | — |

`△` is not “grant all.” It requires a named projection/action, a sensitive-field policy and adversarial tests. For example, a Service Planner can see service coverage and vacancy counts without inheriting private volunteer notes or team schedule editing. A team lead can message only eligible recipients in scope, with consent and channel restrictions applied independently.

Invalid combinations include: whole-team publication at category/position scope; church account administration below church scope; deleting a team through a category grant; editing unrelated categories through a position assignment; using training qualification authority to grant roster management; using service-type scope to edit team positions; and granting external/other-church resource IDs even if their display labels match.

## 7. Sensitive fields and scoped operations

Data read permission and mutation permission are not the same capability. The evaluator should authorize both resource and field set. Proposed field classes:

| Field class | Example | Default exposure |
|---|---|---|
| Operational schedule | position, date/time, assignment state, coverage vacancy | Team/cell scope; published projection may be broader. |
| Contact | email, phone | Explicit contact capability over in-scope volunteer; only where workflow needs it. |
| Availability | recurring availability, blockout dates | Availability capability; omit private reason unless a separate reason capability is justified. |
| Qualification/training | area, level, status, completion/expiry | Training capability at matching area/category/team; no implied leadership. |
| Private/admin notes | volunteer notes, safeguarding/admin data if any | Church admin or separately justified specialist scope; not ordinary Category Lead. |
| Credential/capability | session hashes, invite/reset/response/public tokens | Never return raw credential material except at one-time creation/explicit link presentation. |

Every projected read must be safe if client UI is bypassed. Every write must patch only authorized fields and preserve unrelated categories, teams and fields based on fresh authoritative state.

## 8. Resource ownership and lifecycle behavior

- **Move position between categories:** Validate current and destination category in the same church/team. Require edit authority over both source and destination. Recheck both in the transaction. Old grants stay attached to the old category and therefore cease to apply to the moved position; no automatic promotion to team scope.
- **Move position between teams:** Require source and destination team authority plus same-church ownership. Validate all schedule and eligibility references. Preserve schedule history; any copied/migrated cells need an explicit audited operation.
- **Delete category:** Soft-archive first. Grants to that category become inactive immediately; positions cannot inherit to the parent Team automatically. Reassign positions explicitly or leave them unscoped and deny category operations. Hard-delete only after reference audit/migration.
- **Archive team:** All descendant grants become inactive for operational access. Restoration reactivates only grants still valid and not expired/revoked; show an admin review summary.
- **Volunteer leaves team:** Remove team eligibility and self/team projections; preserve historical assignments as immutable history. A manager cannot remove the person from the church roster unless they have separate church-wide roster authority.
- **Leader loses eligibility:** Leadership grants are separate from volunteer eligibility and should remain until explicitly revoked/expired by admin; do not infer leadership from roster member status.
- **Grant expiry:** Check `expiresAt` at authorization time and transaction commit. Expired grants cannot authorize queued sends, delayed jobs, undo, or redo.
- **Restore/undo:** Re-evaluate current authority on the exact mutation. A historical operation is not a capability and cannot restore cells outside current scope.

## 9. Delegation and administrator safeguards

Advanced delegation is deferred but the data model reserves a parent grant and source provenance. A delegator may issue only a subset of their own capabilities and descendant scope, with an expiry no later than the delegator's grant. Delegation cannot grant admin, create/expand the delegator's own grant, or rewrite tenant/resource ownership. The receiver's grant is revoked if its parent is revoked, or is revalidated against the parent at each decision. Future UI must preview the resulting effective-access delta before save.

Until delegation is shipped, only an active church admin may assign operational grants. Sensitive grant changes should require recent reauthentication/step-up, explicit target and scope confirmation, a reason field where appropriate, transactionally protected last-admin checks, and an immutable audit record. Recovery remains a separate trusted support workflow, not a hidden escalation in ordinary admin APIs.

## 10. Single authorization source of truth

Implement one small pure Node evaluator for grants, resource graph and capability definitions. Server guards, policy-matrix test fixtures, client access summaries, notification targeting and automation should consume the same policy definitions where they run in JavaScript. Client results remain non-authoritative. Firebase RTDB security rules and CouchDB enforcement need equivalent claims/ownership checks and conformance tests; do not copy the evaluator and then assume parity.

Do not create a universal generic patch/merge engine. Domain mutation handlers should call the evaluator with an explicit operation and field set, then implement that domain's transaction, revision and audit rules.

