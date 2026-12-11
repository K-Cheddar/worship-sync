# TEAM-003 Schedule Route Coverage

**Status:** Inventory of the current `in-progress-4` baseline. TEAM-003 integration is not complete. Granular production enforcement remains disabled.

This matrix records the server paths that read or change schedule data, the capability/scope boundary needed for TEAM-003, and what the current route actually enforces. The existing AUTH-003 scoped assignment executor is an isolated prototype; it is not yet the normal schedule path.

## Read paths

| Path | Required capability and scope | Required projection | Current server behavior |
|---|---|---|---|
| `GET /api/churches/:churchId/teams/bootstrap?schedules=summary` | `teams.schedule.viewPublished` for published context; `teams.schedule.viewDraft` for draft details; evaluate current team/category/position grants | Teamwide published assignment names and operational conflicts with private fields removed; draft cells in scope plus minimal outside-scope context; effective action flags in the same bootstrap | `resolveTeamsReadAccess` uses legacy Teams permissions and roster membership. `projectTeamsBootstrapForAccess` returns team-level editable/full or view-only summaries. It does not evaluate persisted granular grants. Grant-authoritative leaders without legacy Team access are denied or see only access from roster membership. |
| `GET /api/churches/:churchId/team-schedules/:scheduleId` | Same read capabilities for the target schedule and any overlapping schedule | Same projection, including scoped schedule detail and minimum cross-team conflict context | Uses legacy `canViewTeam` / `canEditTeam`, then `projectViewOnlySchedule` for whole-team read-only access. No category/position authorization is applied. |
| `GET /api/team-schedule/public` and schedule response-link routes | Existing purpose-bound public token or volunteer self-service authority | Existing public or personal projection | Separate authority; preserve independently from leadership grants. |
| Schedule invalidation through Teams SSE and authorized REST refresh | Current Teams read access for the selected detail/bootstrap | Refresh only the currently authorized projection; remove cached restricted data on definitive access loss | Existing invalidation and REST refresh patterns are in place; effective granular schedule scopes are not part of the projection. |

## Assignment and schedule mutations

| Path / operation | Required capability and scope | Required mutation enforcement | Current server behavior |
|---|---|---|---|
| `POST /api/churches/:churchId/team-schedules/:scheduleId/assignments` (single assign, edit, remove, move, shadow, reverse-shadow) | Create/edit/remove for every target position; `teams.shadows.manage` when shadow data changes; both sides of a move | AUTH-003 transaction, expected cells, current grant/ownership/credential, eligibility and conflicts, idempotency and audit | Legacy `requireTeamsEditForTeam`; grant-authoritative non-admins are denied through the legacy projection. |
| `POST .../assignments/batch` (paste, automatic scheduling, bulk edits, undo and redo) | Correct assignment capability on every cell; every move/swap endpoint checks both cells | Atomic AUTH-003 operation with current per-cell authority and expected-cell validation | Legacy team edit check. The full batch is not transaction-time scoped. |
| `POST .../assignments/scoped` | Correct assignment capability and scope for every cell, plus current ownership | Existing AUTH-003 scoped transaction executor; no actor or ownership assertions from the client | Feature-flagged prototype only. It returns mutation metadata, not a projected schedule. The normal client does not use it. |
| `POST .../assignment-swaps` | Edit/create/remove as applicable on both affected positions | Same atomic scoped transaction, conflicts and current-cell validation | Legacy team edit check; not routed through AUTH-003. |
| `POST .../guests/update`, `.../guests/remove` | Explicitly approved guest assignment capability for each affected cell | Current scoped cell checks or deny for granular leaders | Legacy team edit check. Granular guest assignment policy is not implemented; keep denied for granular leaders. |
| `POST .../assignment-microphones`, `.../assignment-iems` | Existing microphone/equipment capability with authoritative position/team ownership | Transaction-time field-level scope check; preserve unrelated schedule fields | Existing microphone guard and team edit checks. No granular schedule/equipment policy is adopted here; deny for granular leaders unless the approved capability boundary is extended. |
| `POST .../additional-position-slots`, `.../additional-position-slots/remove` | Structural schedule authority, not implied by assignment edit | Preserve schedule structure and only mutate an authorized optional slot | Legacy team edit check. Keep unavailable to category/position leaders; no approved granular structural capability currently covers it. |
| `POST /api/churches/:churchId/team-schedules` and `.../ensure` | Team schedule structure/generation authority | Validate the full requested team/occurrence structure and current ownership | Legacy team edit check. Not scoped; deny for granular leaders. |
| `POST .../team-schedules/:scheduleId` (replace occurrence/service/requirement data) | Team schedule structure authority | Current ownership, conflict/reconciliation validation and preservation semantics | Legacy team edit check. Not scoped; deny for granular leaders. |
| `POST .../:scheduleId/archive`, `.../:scheduleId/delete` | `teams.schedule.archive` at team scope or church admin | Current schedule ownership and occurrence-claim safety | Legacy team edit check. Not adopted by granular leadership; deny for Team/Category/Position leaders. |
| `POST .../:scheduleId/publish`, `.../:scheduleId/unpublish` | `teams.schedule.publish` at team scope or church admin | Existing publication transaction/outbox and history behavior | Legacy Team edit check. Category and Position presets do not grant publication. Keep whole-team publication unavailable to them. |

## Automatic scheduling, replacement, notifications, and indirect writers

| Path / operation | Required capability and scope | Current behavior / TEAM-003 boundary |
|---|---|---|
| Automatic fill, generation, schedule import and data-transfer commit | `teams.schedule.generate` for every resulting assignment; team structure permission for occurrence/requirement changes | The client proposes assignments through the batch path; imported schedule data uses the existing data-transfer guard. Neither currently applies transaction-time granular cell authorization. Keep granular leaders out until proposed changes are reauthorized at commit. |
| Replacement management and resolve actions | `teams.replacements.manage` for the affected position; source and destination scope when changing assignments | Existing replacement workflow remains separate from notification delivery. No granular replacement integration is complete. |
| Replacement invitation preparation, notification intent send, initial SMS, schedule send | Existing independent notification capability and recipient/send safeguards | Leadership presets do not imply notification authority. Existing notification routes retain their own guards; no new send authority is granted. |
| Service reconciliation, ad-hoc service inclusion, occurrence ownership, publication events, and data-transfer schedule reconciliation | Approved structure or system-owned operation with current team/schedule ownership | These are indirect schedule writers and must be reviewed before granular leaders can reach the corresponding action. Existing rules and reconciliation contracts remain in force. |
| Assignment response, availability, and signed-in My Schedule self-service | Existing self/volunteer authority | Separate from leadership and preserved. A leadership grant does not authorize volunteer responses or availability changes. |

## Safe rollout boundary

- Administrators and legacy-authoritative users retain the established legacy route checks.
- Grant-authoritative non-admin memberships are projected to deny-only legacy permissions. An old broad endpoint must not union their stale legacy fields back with durable grants.
- The scoped route remains unavailable unless the existing isolated development feature flag is enabled. Production approval and enforcement flags remain off.
- The current normal schedule page derives editability from team-level legacy access. It does not yet expose effective position/category access or a scoped roster to leaders.
- Before enabling the normal grid for granular leaders, integrate scoped read projections, the normal assignment write/retry/undo flows, bulk and automatic assignment paths, and every alias above. Explicitly deny structural, publication, equipment, guest, and notification operations that do not receive an approved scoped contract.
- Do not describe TEAM-003 as complete until the browser/client integration, persisted-grant emulator scenarios, performance measurements, and final pushed-commit Checks are complete.
