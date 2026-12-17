# AUTH-003 Scoped Schedule Mutation Prototype

## Hypothesis and scope

The AUTH-003 scoped executor implements server-mediated, cell-scoped assignment edits while retaining the current per-team `teamSchedules/{scheduleId}` document. TEAM-003B integrates normal manual assignment operations with this executor for grant-authoritative leaders in isolated development. Granular production enforcement remains disabled. TEAM-001 provides the authoritative `teamCategories/{categoryId}` records used by the executor; category production migration and enforcement remain disabled.

The route is `POST /api/churches/:churchId/team-schedules/:scheduleId/assignments/scoped`. It requires the normal app session and CSRF validation, and is hidden unless `AUTHZ_GRANULAR_ENFORCEMENT=true` is valid for the runtime. Production also requires the existing explicit approval flag; that flag has not been enabled. Grant-authoritative manual single-cell, move/swap, batch paste, undo/redo, and shadow edits use this route; publication, notification, equipment, guest, structural, generation, and import paths do not.

Category ownership comes from authoritative `teamCategories/{categoryId}` documents and position `categoryId` references. Service-type ownership remains in `scheduleMutationPrototypeServiceTypes`; emulator fixtures seed those synthetic service-type documents. The evaluator does not infer category scope from names, qualifications, or free-text labels. It reads current position/category ownership and category status in the mutation transaction, so a renamed category retains its identity, a moved position uses its current category, and an archived or cross-team category conflicts. The prototype reads the membership's selected authority source: `grant-authoritative` memberships use durable grants only and never union legacy permissions; `legacy-authoritative` memberships retain legacy behavior. It binds the current application credential and trusted-device record/revision to the same transaction. The owner-selected Option B leadership UI is available on `in-progress-4` for isolated development only; production grant migration and enforcement remain disabled.

## Proposed mutation envelope

```ts
type ScheduleMutationEnvelope = {
  operationId: string;
  operations: Array<{
    kind: "assign" | "remove" | "replace" | "move" | "swap" | "shadow" | "undo" | "redo";
    changes: Array<{
      occurrenceId: string;
      positionSlotKey: `${string}::${number}`;
      expectedCell: AssignmentCell | string | null;
      nextCell: AssignmentCell | string | null;
    }>;
  }>;
  allowBlockout?: boolean;
  allowRecurringAvailability?: boolean;
  confirmedOccurrenceConflictFingerprint?: string;
};
```

The route path supplies the schedule and church IDs; the body accepts no actor or ownership claims. Every cell must identify an existing occurrence and canonical position slot, include both its expected and desired cell, and participate in a bounded batch (100 operations and 250 cells maximum). Operation ID, actor and payload fingerprint are bound in the receipt. Scope and capability remain paired within each grant. Authorization uses the shared evaluator and authoritative church, team, category, position, service-type and membership records. Team, category and position grants inherit only down verified ownership. The evaluator's existing `church.admin` override supplies church-wide admin authority. Service-type restrictions are checked against the occurrence's current service type.

## Transaction contract

1. Authenticate through the normal human session, validate CSRF, then read the current membership inside the Firestore transaction. A Firestore lookup outage returns a structured 503 and does not sign the user out.
2. In one Firestore transaction, read the schedule, membership/revision, church, team, target positions/categories/service types, idempotency receipt, newly assigned volunteers, and relevant conflict candidates before any writes.
3. Confirm schedule, church and referenced owners are current, active and in the same church. A moved or deleted position, deleted category, or changed membership conflicts with the transaction read set and is reevaluated on retry.
4. Evaluate the exact create/edit/remove capability and scope for every changed cell, plus `teams.shadows.manage` whenever shadow state changes. A move or swap authorizes every source and destination cell. Multiple additive grants are evaluated against each cell independently, so Camera Edit plus Audio View does not allow Audio Edit.
5. Compare every expected cell with the authoritative current value. Any stale, unauthorized or invalid cell rejects the entire operation before writes. Errors contain generic codes and, when appropriate, only request-local cell indexes.
6. A receipt is keyed by church, schedule and operation ID. A matching actor, membership and payload fingerprint replays the completed result only after current authorization has been reevaluated. Different content under that ID is a 409 conflict.
7. Patch assignments, pruned responses and update metadata from the fresh server-side schedule document. Other fields, including microphone assignments, guests and extensions, are preserved.
8. Commit the schedule patch and one audit/receipt document atomically. Emit a generic Teams invalidation after commit. The route does not send notifications or publish/unpublish a schedule.
9. Delayed requests, undo and redo submit fresh expected-cell operations and are reauthorized against current grants and ownership. The prototype has no general offline queue or historical schedule snapshot API.

## Emulator scenarios

| Scenario | Required behavior |
|---|---|
| Scope and tenant checks | Church admin, team, authoritative category and position grants; service-type restriction; same category name in another team; qualification without a leadership grant; cross-church schedule. |
| Operation coverage | Assign, remove, replace, move, swap, shadow, reverse-shadow, undo and redo against stable position slot keys. |
| Concurrency | Two separate cells on the same schedule both survive transaction contention; same-cell edits from a shared baseline produce one success and one stale-cell conflict. |
| Atomic batch | Mixed authorized/unauthorized cells and cross-scope moves/swaps reject with no partial schedule write. |
| Transaction-time reauthorization | Permission revocation and position ownership movement during a pending transaction trigger a retry and denial; deleting a position during a pending request rejects it. |
| Idempotency and retries | Identical retry returns one receipt; a reused ID with different content conflicts; permission revocation prevents replay/undo/redo/offline edits. |
| Data integrity | Volunteer eligibility, availability, duplicate and conflict checks are preserved; unrelated/hidden schedule fields survive; temporary lookup outage fails closed without session destruction. |
| Migration dry run | With protocol v1 active and interrupted completion metadata, dry-run leaves migration state unchanged. |
| Automatic scheduling | Treat each proposed assignment as a scoped mutation; validate eligibility, category, conflicts, and grant at commit. No service-account bypass without an explicitly owned automation principal. |
| Cross-category volunteer conflict | Read all conflict candidates inside a consistent transaction or validate with a defined conflict revision; reject duplicate assignments according to policy without exposing private details. |
| Partial projection update | A read projection is never a write template. Patch only explicit authorized fields; preserve all omitted/unowned state. |
| Service-plan save | Preserve current revision/transaction semantics; sanitize conflict responses; planner with service-type scope cannot mutate Teams schedules or unrelated service types. |
| Offline/delayed queue | Check current auth, resource lifecycle, and expected values at processing time. Expired/revoked work is rejected, not grandfathered. |

## Measurements and fixtures

Local Firestore emulator measurements (Node 24.12.0, cached local Firebase CLI; synthetic fixture) were:

| Case | Schedule size | Latency | Transaction reads/queries | Attempts | Final-attempt writes |
|---|---:|---:|---:|---:|---:|
| Single cell | 1,107 bytes after write | 204 ms | 14 document reads, 1 query | 1 | 2 |
| Five cells | 21,049 bytes before write; 40 occurrences | 186 ms | 15 document reads, 1 query | 1 | 2 |
| Independent concurrent edit A | Same schedule | 3,585 ms for pair | 13 reads, 1 query, 1 attempt | 1 | 2 |
| Independent concurrent edit B | Same schedule | 3,585 ms for pair | 26 reads across 2 attempts, 2 queries | 2 | 2 |
| Same-cell winner | Same schedule | 3,166 ms for pair | 26 reads across 2 attempts, 1 query | 2 | 2 |
| Same-cell stale loser | Same schedule | 3,166 ms for pair | 23 reads across 2 attempts, 1 query | 2 | 0 |

These are synthetic emulator observations, not production latency, billing or capacity evidence. Document read counts are returned transaction snapshots; query counts are separate query operations. Production-shaped p50/p95 latency, larger contention groups, active editor counts and schedule document growth remain unmeasured.

The prototype patches the current schedule document and relies on Firestore transaction retries plus per-cell expected values; it does not introduce a storage migration. If real workload shows unacceptable contention or document growth, evaluate occurrence-level storage with publication snapshots, schedule ordering, audit/outbox, history, migration and rollback before changing schema.

## Explicit boundaries and follow-up

- This route does not make granular authority safe across every existing schedule write path. Keep it isolated until all protected routes and read projections are reviewed. The current route-by-route inventory and required capability/projection boundaries are maintained in the [TEAM-003 schedule route coverage matrix](schedule-route-coverage.md).
- Before eventual scheduling endpoint integration, retain the prototype's transaction-time application-credential and trusted-device checks on every adopted path. Emulator coverage verifies that revocation prevents the write and that a stale membership revision fails closed with a retryable authorization-unavailable response.
- Preserve temporary infrastructure failures from schedule-conflict lookups as unavailable/retryable errors. Do not turn a failed lookup into `INVALID_ASSIGNMENT`.
- Route every applicable existing assignment mutation path through scoped authorization before enabling granular enforcement; the gated prototype endpoint alone does not provide complete path coverage. The current schedule client still calls the legacy single, batch, and swap endpoints.
- Scoped read projections are not implemented. This route returns result metadata only and never returns a schedule, volunteer data, restricted fields or conflict candidates.
- Publication, unpublication, membership management, permission management, notifications and auto-scheduling are outside this route.
- TEAM-001 stable categories, AUTH-004 grants, and the isolated TEAM-002 leadership foundation are implemented on this branch. The owner selected Option B in [the responsive prototypes](team-leadership-ui-options.html), and its admin-only management page is implemented for isolated development. TEAM-003 normal-workspace integration, scoped schedule reads, broad schedule-path adoption, representative persisted-grant browser/emulator verification, performance measurement, and full final-commit Checks remain incomplete. Production migration and enforcement stay disabled.
