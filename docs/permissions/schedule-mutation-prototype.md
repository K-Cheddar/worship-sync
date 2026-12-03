# Phase 2C Schedule Mutation Prototype Specification

## Hypothesis and scope

The current per-team schedule document may support granular transactional patches without immediate storage redesign. This remains a hypothesis. Phase 0 specifies a prototype; it does not implement granular assignment authorization, category migration, production schema changes, or schedule storage redesign.

## Proposed mutation envelope

```ts
type ScheduleMutation = {
  scheduleId: string;
  operationId: string;
  expectedScheduleRevision?: number;
  changes: Array<{
    occurrenceId: string;
    positionId: string;
    slotKey: string;
    expectedCell: AssignmentCell | null;
    nextCell: AssignmentCell | null;
  }>;
};
```

The server resolves identity and current grants itself. Client-supplied actor, church, category, role, or permission claims never establish authority. Scope and capability remain paired within each grant. Service-type scope is part of the evaluator from Phase 2A; team and service authority remain independent.

## Transaction contract

1. Resolve the current principal, session/device, membership, credential status, and permission revision.
2. In a transaction, read schedule, team, each position/category, affected member eligibility, relevant conflict candidates, current grant/revocation revision, and the idempotency receipt before writes.
3. Confirm all referenced resources belong to the same church and are active. Expired grants, deleted/archived scopes, moved positions, stale sessions, and revoked devices deny.
4. Authorize every changed cell and required old/new scope. A position move requires authority over source and destination. A category delete invalidates descendant grants; it must not broaden them to team scope.
5. Compare each submitted expected cell with authoritative current state. If any cell is stale, unauthorized, cross-tenant, or invalid, reject the whole batch atomically. Per-cell errors use generic reason codes and do not reveal restricted names, assignments, or existence.
6. For retries, return the original receipt only when the operation ID and payload fingerprint match. Reusing an ID with a different payload denies as conflict.
7. Patch only authorized keys into fresh authoritative state; preserve omitted fields, unrelated categories, shadows, responses, and extensions.
8. Commit schedule, idempotency receipt, audit record, and notification outbox atomically. Publish invalidation events only after commit.
9. Evaluate delayed/offline queued work using current authority when it is processed. Undo/redo is a new mutation with fresh authorization and CAS; historical authority is not inherited.

## Required scenarios

| Scenario | Required behavior |
|---|---|
| Two category leads edit different cells concurrently | Both may commit if their scopes and expected cells remain valid; measure document-level contention and retry behavior. No lost updates. |
| Two leads edit the same assignment | One CAS succeeds; the other receives a non-disclosing stale-cell conflict and refreshed authorized projection. |
| Single-cell mutation | Requires expected current cell (or equivalent revision) and transaction-time authorization. |
| Batch mutation | Check every expected value and every cell grant; one invalid cell rejects the entire batch. No partial writes, notifications, or audit success event. |
| Permission revoked during a transaction | Transaction reads a grant/revision source that participates in conflict detection. A revoke ordered before commit prevents the change; define retry/serialization semantics. |
| Position moves between categories | Validate source and destination ownership and require both scopes. Existing grant does not follow the position into a destination category. |
| Category deletion/archive | Deny new mutations immediately, make descendant grants inactive, preserve history, and require explicit reassignment. |
| Idempotent retry | Same operation ID and fingerprint returns same outcome without duplicate effects. Different payload with same ID conflicts. |
| Stale whole-schedule request | Reject or rebase narrow keyed mutations; never replace a schedule from an old full-document projection. |
| Undo/redo after grant change | Reauthorize each cell under current grants and compare current expected values. Deny unauthorized restoration. |
| Automatic scheduling | Treat each proposed assignment as a scoped mutation; validate eligibility, category, conflicts, and grant at commit. No service-account bypass without an explicitly owned automation principal. |
| Cross-category volunteer conflict | Read all conflict candidates inside a consistent transaction or validate with a defined conflict revision; reject duplicate assignments according to policy without exposing private details. |
| Partial projection update | A read projection is never a write template. Patch only explicit authorized fields; preserve all omitted/unowned state. |
| Service-plan save | Preserve current revision/transaction semantics; sanitize conflict responses; planner with service-type scope cannot mutate Teams schedules or unrelated service types. |
| Offline/delayed queue | Check current auth, resource lifecycle, and expected values at processing time. Expired/revoked work is rejected, not grandfathered. |

## Measurements and fixtures

Use synthetic or explicitly authorized anonymized schedules at representative small, median, and large sizes. Record transaction document reads/writes, query reads, retries/aborts, p50/p95 latency, number of cells, schedule bytes, active editor count, conflict candidate fanout, and proximity to Firestore's document size/transaction limits. Exercise 1, 5, and 20 simultaneous editors and large mixed-category batches. Set latency and contention SLOs from observed baselines; do not invent cost or scale claims.

The first prototype should stay on the current schedule document with sparse patches. Consider occurrence or cell documents only if measured contention/document growth violates agreed budgets. Any alternative must account for publication snapshots, schedule ordering, audit/outbox, history, migration, and rollback.
