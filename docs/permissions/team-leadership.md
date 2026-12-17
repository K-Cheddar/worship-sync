# TEAM-002 Team Leadership Foundation

## Status and boundary

TEAM-002 provides isolated-development support for Team, Category, and Position leaders on `in-progress-4`. It does not enable production grant authority, migrate production memberships or categories, replace the ordinary schedule UI, or merge/deploy PR #462. Services planning and volunteer self-service remain independent permission families.

The current preset authority and route foundations are implemented. The owner selected Option B, centralized leadership management, on 2026-12-10. The admin-only management page is implemented on this branch for isolated development; it does not enable production leadership authority.

## Capability matrix

Each assignment persists the capabilities below as separate grants paired with the selected stable scope. Parent-scope inheritance follows the registry rules; a Category grant only reaches positions currently assigned to that Category, and a Position grant has no sibling or parent authority.

| Authority | Team Leader | Category Leader | Position Leader |
|---|:---:|:---:|:---:|
| View the assigned team/scope and scoped roster | Yes | Yes | Yes |
| Manage volunteer participation in the scope | Yes | Yes | Yes |
| Manage scoped qualifications and training | Yes | Yes | Yes |
| View operational availability dates and recurring pattern | Yes | Yes | Yes |
| View published schedule and scoped draft schedule context | Yes | Yes | Yes |
| Create, edit, and remove assignments | Yes | Yes | Yes |
| Generate schedules; manage replacements and shadow assignments | Yes | Yes | Yes |
| Publish/unpublish the whole team schedule | Yes | No | No |
| Manage Team Categories and Positions | Yes | No | No |
| Send schedule, availability, or replacement notifications | No | No | No |
| Plan Services, manage memberships/devices, or assign leaders | No | No | No |
| Read volunteer email, phone, private availability reasons, or global profile data | No | No | No |

The Team preset has 17 capabilities: `teams.view`, `teams.roster.view`, `teams.participation.manage`, `teams.qualifications.manage`, `teams.training.manage`, `teams.availability.view`, `teams.schedule.viewPublished`, `teams.schedule.viewDraft`, `teams.schedule.assignments.create`, `teams.schedule.assignments.edit`, `teams.schedule.assignments.remove`, `teams.schedule.generate`, `teams.schedule.publish`, `teams.replacements.manage`, `teams.shadows.manage`, `teams.categories.manage`, and `teams.positions.manage`.

Category and Position presets each have 14 capabilities. They use the Team list above without whole-team publication or structural `teams.categories.manage` / `teams.positions.manage`. None of the presets includes `teams.replacements.invite`, `teams.admin`, church capabilities, any `services.*` or `notifications.*` capability, or a leader-assignment capability. Team leaders cannot assign subordinate leaders.

TEAM-003A consumes schedule view grants in the existing Teams bootstrap, schedule detail, and scheduling page for isolated development. Published schedules include safe team context with response-local member IDs; draft assignment identities are exposed only inside the authorized scope, with generic markers for occupied cells elsewhere. Scoped roster names and operational availability are included only where persisted grants also allow roster/availability reads. TEAM-003B lets grant-authoritative leaders make manual assignment changes only in cells covered by projected capabilities; each write is reauthorized against persisted grants and current ownership in the scoped transaction. Structural, publication, notification, equipment, guest, and automatic-generation actions remain unavailable to those leaders.

## Grant groups and lifecycle

`server/teamLeadership.js` persists one explicit grant per preset capability. Each row includes the stable scope ID, grant revision, preset ID/version, actor, and assignment reference. Existing assignments retain the capability snapshot they received; editing a preset affects future assignments only. Preset version 2 removes replacement-invite capability from leadership. Position-scoped grants also bind to the position's original `teamId`, preventing a cross-team move from transferring leadership to a different team. Category grants follow the category ID's current position membership.

Only a current church administrator may assign, update, or remove leadership. A target must be an active linked membership already in `grant-authoritative` state. One atomic Firestore transaction changes the full group, membership permission revision, audit record, operation receipt, and durable propagation intent. Restrictive update/removal uses the existing fence/outbox protocol. Revision and assignment-fingerprint mismatches return `409 AUTHORIZATION_CONFLICT`; exact operation retries are idempotent and still recheck the current administrator.

Overlapping assignments remain additive. Removing a Category group revokes only that group's grants; a separate Position assignment or independently granted capability remains effective. Removing the final matching grant removes the access. There are no custom presets, deny grants, temporary assignments, or delegation paths.

Stable IDs keep a rename or reorder attached to the same Category or Position. Moving a Position within a Team changes the Category that can manage it. Moving it to another Team/church invalidates a Position grant bound to its original team. Archived Category/Position scopes cannot authorize new operations; historical assignment and audit records remain. No category-removal path promotes a Category grant to Team scope.

The current backend returns the assignment list and each active grant with its effective scope. The centralized page at `/teams-and-services/leadership` groups Team, Category, and Position assignments, supports multiple scopes per person, shows overlapping authority and effective capabilities, and lets administrators remove one assignment without disturbing other grants. The directory loads once for the church and detailed access loads only for the selected leader. Team and Positions archive/delete confirmations warn when the available leadership index shows affected assignments; if that index cannot be read, they show a general warning. Archived or moved scopes remain reviewable under Show archived and explain that their grants no longer match an active resource.

## Scoped roster foundation

The routes are:

- `GET /api/churches/:churchId/teams/:teamId/leadership-roster/:scopeType/:scopeId`
- `PATCH /api/churches/:churchId/teams/:teamId/leadership-roster/:scopeType/:scopeId/members/:memberId`

The read path requires an active grant-authoritative membership, checks the current human app credential and trusted device in the same Firestore transaction, then evaluates `teams.roster.view` against the live church/team/category/position graph. A Team roster query is bounded to 5,000 member IDs. Category/Position projections include only the associated roster slice. Returned volunteer data contains operational name/avatar, scoped position participation, qualification status and dates, and availability ranges/pattern. It omits email, phone, private blockout reasons, global profile fields, and membership permissions.

The PATCH accepts only explicit `positionIds` within the selected scope and/or qualification upsert/removal changes for qualification areas owned by that scope. It uses `teams.participation.manage` and `teams.qualifications.manage` separately, checks a scoped fingerprint and idempotency receipt, and patches only the selected slices. Other positions, qualifications, desired positions, contacts, profile fields, permission data, and availability remain intact. Qualification areas may be team-wide or reference one active Category or Position in the same team; a scope cannot use both.

This is a new scoped service, not a replacement for administrator/team-wide member management. A limited read response must never be used as a complete volunteer record for a write.

## AUTH-003 schedule prototype

`POST /api/churches/:churchId/team-schedules/:scheduleId/assignments/scoped` is the only route connected to scoped assignment mutation. It reads the active membership and current durable grant source inside its Firestore transaction; a `grant-authoritative` membership never falls back to or unions legacy Teams permissions. It also verifies current app credential, trusted-device record, and their revisions in that transaction. A permission change that makes the session revision stale fails with retryable 503 before the schedule write; revoked credentials or devices fail with 401.

Temporary conflict-candidate infrastructure failures return `503 CONFLICT_LOOKUP_UNAVAILABLE`; they are not converted to invalid assignments. Cross-team conflict detail stays generic and privacy-safe. The prototype consumes real Category Leader grants in the emulator tests.

The normal scheduling interface remains outside granular enforcement. Routes and workflows that still need scoped adoption include:

- Existing single-cell and bulk assignment edits.
- Move, swap, undo, and redo aliases outside the prototype.
- Shadow and reverse-shadow assignment paths.
- Automatic scheduling and generated-period schedule assignment creation.
- Replacement and volunteer response operations.
- Schedule imports and data transfer.
- Schedule details, draft/published reads, and conflict/availability projections.
- Legacy aliases and any bulk/member operation that can change assignment cells.

Keep the granular feature flag off until every applicable write path and schedule/member read projection has been reviewed and adopted. This increment does not route those paths through the scoped executor.

## Emulator evidence and measurements

Required leadership and roster emulator tests fail if `FIRESTORE_EMULATOR_REQUIRED=true` is set without an emulator. The CI workflow runs these tests in the Firestore/RTDB/Auth emulator group. Local focused runs use synthetic churches and memberships only.

Latest local emulator measurements (synthetic one-leader and one-member fixture):

| Operation | Transaction gets | Queries | Returned docs | Writes |
|---|---:|---:|---:|---:|
| Assign Category leader (14 grants) | 9 | 0 | 9 | 4 |
| Remove overlapping assignment group | 7 | 0 | 7 | 5 |
| Read scoped roster (one member) | 7 | 2 | 9 | 0 |

Assignment/removal counts exclude the separate restrictive-fence/outbox propagation transactions. The roster read includes two credential-authority documents and one read per team roster member ID; cost grows with the Team's member list because the current team model stores `memberIds` on the Team document.

These emulator measurements are synthetic observations, not production latency, billing, or capacity guarantees. High-member teams, large grant groups, contention, and production-shaped schedules need separate load measurements before any rollout.

## Owner design decision

The owner selected **Option B — Centralized leadership** on 2026-12-10. The [three responsive management prototypes](team-leadership-ui-options.html) remain available as the design record. The implemented page follows the selected centralized scope-tree and effective-access layout. The earlier option approval does not authorize production grant activation, migration, deployment, or merge of PR #462.

The capability boundaries above follow the written TEAM-002 constraints and require no additional authority expansion decision. Resource archive/delete paths now warn about affected leadership assignments when their directory is available, and the Leadership page preserves archived assignments for review and cleanup.
