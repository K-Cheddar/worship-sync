# Schedule Mutation and Safe Partial-Write Investigation

## 1. Decision

**Use the existing per-team schedule document for the bounded AUTH-003 scoped mutation prototype.** The new prototype route reads the current document and authorization/resource records in a Firestore transaction, validates every expected cell, then patches the assignment map from that transaction's fresh schedule snapshot. The schedule document is sufficient for this isolated proof without an immediate storage migration.

This does not make every existing schedule path granular. Existing single-cell and batch routes retain their current team-level policy and their current concurrency behavior. The prototype shares one schedule document, so distinct cells still contend and Firestore retries may increase. Production rollout requires later increments to migrate or otherwise gate every protected write path, implement scoped read projections, and measure production-shaped contention and document growth.

## 2. Current schedule shape and write paths

`teamsAuthHandlers.js:10334-10368` defines stable position slot keys such as `<positionId>::<slot>`. A Firestore `teamSchedules/{scheduleId}` document represents a team's scheduling period and contains occurrence/service rows, assignments, guests, responses, publication metadata and update timestamps. Assignments are nested by occurrence and slot key:

```text
schedule.assignments[occurrenceId][positionId::slot] = assignmentCell
```

Single-cell writes call `updateTeamScheduleAssignmentInStore` (`11294-11475`). In Firestore mode the transaction reads the schedule, team, target position, volunteer and schedule conflict candidates; validates church/team/position/member identity, qualification/availability/conflicts; derives a new assignments map and response map from current state; and updates the schedule doc. It uses `transaction.update` because merged nested maps could restore removed slot keys. In-memory fallback serializes by schedule ID (`enqueueInMemoryScheduleSave`).

The existing batch route calls `updateTeamScheduleAssignmentsBatchInStore` (`11574-11813`). It compares expected values, can report/skip changed cells, validates target positions/members and conflicts, and uses the legacy team's edit guard. The new AUTH-003 prototype is separate: it requires every cell's expected value and rejects the whole mixed batch if any cell is unauthorized or invalid. It writes its audit/idempotency receipt in `securityEvents` in the same Firestore transaction.

Other writes that need the same policy audit include assignment swaps, guest slots, microphone/IEM metadata, additional position slots, team schedule full update/import, send/publish/unpublish, and team schedule archive/delete (`server.js:1704-1768`). Current `requireTeamsEditForTeam` checks authority before the helper starts its transaction. The prototype does not redirect or broaden these routes.

The client schedule UI uses a per-schedule save queue for locally ordered edits, `updateTeamScheduleAssignmentsBatch` for batch/auto-fill and session-local undo/redo (`client/src/pages/Teams/schedule/ScheduleTab.tsx:1322-1365, 2386-2570, 4162-4365`). Undo/redo replays current-value patches through the batch endpoint; it is not durable server history. No durable offline schedule mutation queue was identified in these paths. Delayed/retried requests can still reach the server after the original UI state changes.

## 3. Required scenario analysis

| Scenario | Current behavior / risk | Required scoped behavior |
|---|---|---|
| Camera and Audio leads edit different cells at once | Firestore serializes/retries transactions on the same schedule doc. Each helper rebuilds from fresh transaction state, so distinct successful updates should merge; contention can increase retries. | Re-evaluate each grant and cell in transaction; distinct authorized patches should preserve both changes. Measure retry rate and latency. |
| Two Camera leads edit same cell | Batch compares expected cell and returns conflict/skip. Single-cell API has no expected value and may silently overwrite the earlier assignment. | Require expected cell/revision on all single and batch writes; return 409 with a redacted fresh cell projection. |
| Category lead submits a stale schedule | Full schedule writes/legacy callers may submit broader state; batch only protects cells with expected values. | Accept sparse keyed patches only. Reject stale target cells; never accept an entire projected schedule as a replacement. |
| Unauthorized cell in otherwise authorized batch | Today the user has whole-team authority, so category distinction is not present. A future UI-only category filter is bypassable. | Validate every cell server-side before writes; reject whole operation if any cell lacks authority. Do not silently apply only authorized cells. |
| Volunteer belongs to multiple categories/teams | Member can be scheduled in multiple scopes; conflict lookup spans candidate schedules. A profile may contain shared identity plus per-team slices. | Resolve eligibility and each grant by stable volunteer/team/category references. Category edit cannot overwrite another category's profile or qualification slice. Conflict data is minimized to required conflict fact, not unrelated profile details. |
| Position moves category while edit is pending | Position belongs to team, but `groupId` is a label; no category identity exists. | Mutation transaction reads position and source/destination category versions; move and cell write conflict/serialize. Require source and destination authority. |
| Category is deleted while leader is editing | No owned category exists, so this lifecycle cannot be enforced today. | Archive category transactionally; pending mutations whose grant/resource edge is now inactive fail; dangling category grants deny. No fallback to team or church. |
| Grant revoked before queued request executes | Route authorization is resolved before transaction. A request already past the guard may commit later under a stale decision. | Include membership/grant revision in transaction read set or a transactionally checked access-version doc. A revocation committed before mutation commit must win. |
| Automatic scheduling | Client computes proposal and submits assignment batch (`ScheduleTab.tsx:4162-4365, 4468-4559`). Current team-wide permission gates entire action. | Solver receives only scoped vacancies/eligible people; server validates each returned cell. Category solver cannot assign another group's position. |
| Undo/redo | Local stack stores before/after cell values. Replays via batch CAS. | Treat as a fresh mutation using current grant, current source/destination category and expected cell. Reject out-of-scope; do not restore old PII, stale contact notes or deleted categories. |
| Schedule contains allowed and disallowed positions | Read projections can differ from full schedule. | Read an explicit projection. Submit only keyed mutations, never round-trip partial projection into a whole document. Batch with any unauthorized target is rejected atomically. |
| Mutation sends notifications or starts automation | Assignment handlers and notification APIs can enqueue human-facing effects. Existing permission check and async delivery ownership vary by flow. | Emit notification intent only after successful commit. Store initiating actor, scope, recipients, purpose, consent state and grant revision. Revalidate actor authority when job runs unless explicitly church-owned automation is the actor. Recheck SMS consent/preferences at dispatch. |
| Import or template touches several cells | Portable import and service template routes can update many records under broad current role checks. | Build proposed patch, display dry-run, validate every resource and grant, enforce idempotency, and commit atomically or report a deliberate safe partial result that cannot cross grant boundaries. |

## 4. Recommended mutation contract

The implemented prototype envelope is:

```ts
{
  operationId,
  operations: [{
    kind: "assign" | "remove" | "replace" | "move" | "swap" | "shadow" | "undo" | "redo",
    changes: [{ occurrenceId, positionSlotKey, expectedCell, nextCell }]
  }]
}
```

The server should:

1. Resolve actor session and current membership.
2. Start transaction; read schedule, current membership/grants/revision, church, team, each position, synthetic prototype category/service type, relevant member and operation receipt before writes.
3. Verify tenant equality for every reference; reject archived or moved resources.
4. Authorize exact capability and scope for every cell, including both old and new resources for moves/swaps.
5. Compare current and expected cell; idempotently return prior receipt only for identical operation fingerprint.
6. Validate team membership/eligibility, qualification/availability, same-service duplicates and cross-team conflict policy.
7. Apply only the authorized keyed patch to a copy of the current authoritative document; preserve unrelated cells, shadows, responses and extensions.
8. Write updated schedule and one audit/idempotency receipt atomically. Emit a generic SSE invalidation after commit; the route does not send notifications.

See [the AUTH-003 prototype contract](schedule-mutation-prototype.md) for its exact gate, bounded operation kinds, tested scenarios and deferred production dependencies.

An `expectedScheduleRevision` is useful for operations that truly replace schedule metadata, but it must not turn a category edit into whole-document replacement. Cell-level expected values allow two categories to independently patch a shared schedule while still using a whole-doc Firestore transaction.

## 5. Storage alternatives and tradeoffs

| Option | Authorization and concurrency | Firestore cost/scale | Migration/operations | Recommendation |
|---|---|---|---|---|
| **A. Existing per-team schedule document + sparse server patches** | Strong if each changed cell is authorized in the transaction, current grant revision is checked, and CAS is required. Transactions on the shared doc serialize all writes, including unrelated categories. | Single patch baseline: one schedule document read/write plus data-dependent reads for team, positions, members and conflict candidates. Batch adds one receipt document read/write when idempotency is used. Transaction retries reread documents. Query reads scale with matching conflict candidates. One growing document approaches Firestore's 1 MiB document limit and has a shared contention point. No reliable dollar estimate without live region, billing tier, data and retry measurements. | Lowest schema and client migration. Reuse keyed slots and existing patch semantics. | **Recommended initial release**, gated by load/concurrency metrics and document-size alert. |
| **B. One document per occurrence/service plus a team-period index** | Unrelated occurrences stop conflicting; same-occurrence writes still contend. Multi-occurrence bulk writes need multi-doc transactions and careful publication snapshot semantics. | More reads/writes for plan overview and stream updates; smaller hot docs; transactions often touch multiple occurrence docs. | Requires migration/backfill, compatibility readers and staged write cutover. | Candidate if measured schedule-doc contention or size blocks A. |
| **C. One document per assignment cell** | Fine-grained concurrent updates; category edits naturally target cells, but schedule-wide publish/reorder/bulk operations need coordination and consistency rules. | More reads for complete schedule/bootstrap and conflict checks; more writes and audit/outbox records; high query fanout. | Highest migration, index and consistency complexity; projections/undo/publication need an aggregation model. | Do not adopt without evidence that A/B fail. |

Do not shard merely because fine-grained grants are being added. First instrument document size, transaction retries/aborts, median/p95 transaction duration, cells per schedule, conflict-candidate reads, and active editors per team. Proposed scale test: represent 1, 5 and 20 simultaneous editors; measure p50/p95 mutation latency and conflict rate; alert at 70% of Firestore's document-size ceiling; fail release if updates are lost, unauthorized cells apply, or retries exceed the agreed SLO. Set exact latency SLOs from the production baseline rather than inventing them here.

## 6. Safe partial writes by domain

Core rule: **a read projection is not a write template**. The server merges a narrow submitted patch into fresh authoritative state and preserves omitted/unowned fields. It must not write a projection back with `merge:false` or treat omission as deletion unless the caller has explicit whole-resource replacement authority and the API says so.

| Domain | Current mechanism | Target safety contract / gap |
|---|---|---|
| Service plan | `saveServicePlan` requires Services edit, validates payload, calls `assertServicePlanRevision` and `buildServicePlanSaveDocument` inside a Firestore transaction (`teamsAuthHandlers.js:22096-22180`). Returns sanitized plan; 409 conflict returns sanitized current state. | Keep revision + transaction; separate plan edit/publish/participant/equipment caps by service type. Document preserved server-owned secrets/tokens and participant fields. Never let a planner's limited projection erase team assignment details. Test stale save and omitted server-only fields. |
| Volunteer/team profile | `updateTeamProfile` validates team/member/position/role/qualification ownership; transaction reads fresh docs and applies only submitted sections to target team slice, preserving unrelated position/team/qualification data (`teamsAuthHandlers.js:4504-4800`). Submitted sections require baseline comparison. | Extend scope per field/slice. Compare authorized requested fields only. Whole-team removal/archive remains separate authority; category profile editor cannot replace contact/shared identity or another team slice. |
| Availability/blockouts | Self-service mutation updates blockout fields and audit timestamps only in transaction (`server/volunteerMutations.js`, `server/volunteerOperations.js`, handler around `18915-18950`). Team availability has expected `updatedAt` and transaction checks (`teamsAuthHandlers.js:17952-18116`). | Keep self-vs-manager capabilities separate. Omit private blockout reasons from category projections; separate storage only if date-only projections cannot be assured. Revalidate resource owner and membership at commit. |
| Team membership / participation | Team roster membership and team member position associations use team-owned references; member edits can span several teams. Current full-team guards cover writes. | A category participation operation edits only category/position eligibility; never use it to remove someone from `team.memberIds`, unlink their church account, or change another team's data. |
| Qualification and training | Qualification area belongs to church/team; level ownership derives through area. Profile patch preserves qualifications owned by other teams and validates submitted area/level ownership. | Category grant manages matching area only if training authority is explicitly granted. Leadership never implies training access. An empty submitted area array must not erase unrelated areas. |
| Equipment and microphones/IEMs | Separate service-equipment and schedule microphone/IEM endpoints exist (`server.js:1838-1847`, `teamsAuthHandlers.js:22632-22775`). Team settings preserve omitted mic/IEM flags (validateTeamSettingsPayload, around `6164-6181`). | Service equipment catalog uses service-type edit scope. Position assignment equipment changes use position/team schedule scope. Enforce revision/field policy; a plan projection cannot clear another service's catalog. |
| Service-plan participants and presentation resources | Service plan model contains section/participant/resource structures; public/Current Viewer projection is sanitized by `server/servicePlanPublic.js`. | Separate service participant assignments from Teams membership/schedule. Planner sees participant status and needed coverage, not private roster notes. Resource/gear changes require their domain capability. Save conflict response gets same field projection as reads. |
| Team settings and metadata | Settings validator preserves omitted fields and validates team-owned positions/defaults. Position/role/qualification metadata use separate handlers. | Whole-team settings remain team-wide. Category lead cannot rename/delete categories or alter unrelated equipment defaults without separate authority. Validate owners at commit. |

Use domain-specific transaction helpers. Do not introduce a generic merge abstraction that hides whether omitted data means “leave alone,” “clear,” or “not authorized.”
