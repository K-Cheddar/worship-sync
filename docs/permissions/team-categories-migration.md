# TEAM-001 Stable Team Categories

## Data model and authority

`teamCategories/{categoryId}` is the authoritative record for a category. Each record stores its immutable document ID, `churchId`, `teamId`, display `name`, zero-based `order`, `status` (`active` or `archived`), `revision`, and creation/update metadata. Legacy imports may also carry `source`, `legacyGroupId`, and `reviewRequired` fields.

`teamPositions/{positionId}.categoryId` points to a category in the same church and team. A position can remain unassigned. Category IDs do not change when a name or order changes. The category collection does not create a leadership grant; AUTH-004 grant migration and TEAM-002 leadership remain later increments.

Category mutation endpoints use the existing Teams edit permission for the owning team. They re-read the active church, team, and current membership inside the Firestore transaction. Position assignment also reads the current position and source/destination categories in that transaction. Cross-team and cross-church references are rejected. Ordinary position edits preserve the stable category ID and reject moving a categorized position to another team. The existing unassigned-position team move workflow remains available.

The scoped AUTH-003 evaluator reads each distinct referenced category in its schedule transaction, verifies current church/team ownership, and denies archived categories. A rename or reorder keeps the same authorization identity. A position category change is observed on the next evaluator transaction. The scoped endpoint remains gated and is not the normal production scheduling write path.

## Lifecycle and data preservation

- Create, rename, reorder, review, assign, and unassign changes are authenticated and revision-checked where a client snapshot can go stale.
- Names are unique among active categories within one team. The same name in another team is independent.
- Archiving is blocked while an active position references the category. Archived positions can keep their historical category reference.
- Permanent removal requires an archived category with no active or archived position references.
- Assigning/unassigning updates the position's category reference and compatibility label only. It does not rewrite position IDs, volunteer qualifications, schedule documents, assignments, service requirements, or notification history.
- Reordering changes category records only. Schedule column ordering follows the category order projected at bootstrap/public-schedule read time.
- If a category or assignment needs correction, move or unassign positions with the Positions manager, then archive/remove only when the reference checks allow it. There is no bulk destructive rollback operation.

## Legacy labels and supported-client boundary

Legacy position `groupId` remains a compatibility/display field during migration. For a migrated position the server projects `categoryId`, category name, and category order, and derives the legacy display `groupId` from the authoritative category name. Older clients can keep displaying groups. On ordinary position writes, the server preserves the current category reference and derives the compatibility label from its category, so a stale client label cannot reassign or rename the authoritative category.

An unmigrated position with no `categoryId` continues to use its existing legacy label for display. New/imported rows that contain only a legacy Group value remain unassigned until the migration is applied. Exports resolve a valid same-team category name first and fall back to the legacy label. No legacy group name, qualification, membership, or schedule history grants category authority.

Exact legacy labels are grouped only within one team. The category ID is deterministic from church ID, team ID, and the exact legacy string. Case, Unicode normalization, or whitespace differences are detected using a normalized comparison and reported; they remain separate categories with `reviewRequired: true`. An authorized manager can review those entries, rename a category, and move positions explicitly. The manager UI does not merge categories automatically. Blank labels remain unassigned. Invalid ownership, malformed labels, or ID collisions are reported for manual review.

## Migration CLI

The script is `scripts/migrate-team-categories.js`:

```powershell
node scripts/migrate-team-categories.js --church=<church-id> --dry-run
node scripts/migrate-team-categories.js --church=<church-id> --team=<team-id> --apply --limit=200 --page-size=100
node scripts/migrate-team-categories.js --church=<church-id> --apply --after=<last-position-document-id> --limit=200
```

Dry-run is the default. It performs Firestore reads only; it does not write categories, assignments, checkpoints, or recovery metadata. The church is always explicit. An optional team must be active and belong to that church. `--limit` and `--page-size` are capped at 500, with page size controlling document-ID ordered Firestore reads. A church scan is capped at 10,000 positions, 2,000 teams, and 20,000 categories. `nextAfterId` is the last selected position document ID when more rows remain.

`--apply` is allowed only with the Firestore emulator or when staging has been explicitly configured with `FIREBASE_ENVIRONMENT=staging`, `TEAM_CATEGORY_STAGING_PROJECT_ID=<same-project>`, and `FIREBASE_PROJECT_ID=<same-project>`. Project IDs containing `prod` or `production` are rejected. Do not use the script against production. This increment ran the script only on the isolated Firestore emulator.

Each selected legacy position is handled by one Firestore transaction. The transaction re-reads the position, team, church, and deterministic category record. It creates the category and sets the position reference atomically, or reports a conflict if ownership, category identity, or the legacy label changed. A concurrent valid category assignment is preserved. Existing valid category references are left alone. A repeated apply does not create duplicate categories. Pagination resumes after the last document ID and deterministic IDs make interrupted runs repeatable.

The JSON result includes mode, scan/selection counts, category plans, ambiguity and malformed-reference reports, transaction count, committed write count, transaction read documents (including retry attempts), conflict count, verification failures, and a resume cursor. Conflicts exit with a nonzero status. Review dry-run output before any staging application; retain the output with the migration record.

The script never deletes positions, schedules, categories, or assignments. If an applied mapping needs correction, use the current manager UI to unassign or move affected positions while preserving their identities and schedule history. Re-run the script only after reviewing the remaining legacy labels. Remove an archived category only after every position reference has been explicitly removed.

## Measurements and rollout boundary

Every Teams bootstrap adds one church-scoped category query alongside the existing team, position, qualification, and schedule queries; it adds no per-position request or listener. Public schedule projection adds one team-scoped category query in parallel with its position read. Scoped authorization reads one category document per distinct non-empty category ID used by the changed positions.

The final focused local Firestore emulator run (synthetic fixtures, Node 24.12.0) measured one bootstrap at 9 read queries total, including one category query returning 3 categories, at 109.31 ms. The scoped schedule fixture measured one category authorization read for one distinct category reference. One-cell and five-cell changes used 12 and 13 transaction document reads respectively, one query each, and two writes in the final attempt; measured latencies were 154 ms and 156 ms. The fixture schedule documents were 1,107 and 21,049 serialized bytes. These timings are illustrative single-run emulator observations, not production-shaped latency or billing estimates.

Migration tests assert that dry-run writes zero documents; each selected unassigned legacy position is handled in one transaction with four document reads (position, team, church, deterministic category) and at most two writes (category creation and position reference). The first two-position apply batch created two categories and references with 8 reads and 4 writes; resumption and rerun verify no duplicates, and a completed rerun performs zero transactions and writes. Category order is derived from the full observed legacy ordering so a resumed page retains the original order.

Production category migration, granular production enforcement, AUTH-004 grant migration, and TEAM-002 leadership UI are out of scope and remain disabled. TEAM-001 must close before AUTH-004 starts; TEAM-002 follows both.
