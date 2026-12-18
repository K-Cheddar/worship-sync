# Services Planning and Runtime Migration Runbook

## Status and scope

This is a prepared, versioned migration procedure for the approved AUTH-002C Services planning/runtime split. No staging or production church data was migrated, no rules were deployed, and no client release was activated during preparation. The command intentionally rejects production project IDs and is limited to an RTDB emulator or an explicitly asserted staging project.

The field ownership and RTDB record contract are in [service persistence split](service-persistence-split.md). Service plans, Current Service Viewer REST reads, and plan invalidation events are unchanged. The source of truth moves from `/data/services` to stable-ID definition, planning-detail, and runtime records only after protocol v1 is explicitly marked.

## Client versions and authority

- **Legacy protocol:** Clients without the adapter use `/data/services`. Clients with the adapter also use that path while `servicePersistence/protocolVersion` is absent. Local PouchDB and browser caches retain the composed `ServiceTime[]` shape; they are not a second server authority.
- **Protocol v1:** The client containing `serviceTimesPersistence.ts` and `serviceTimesRealtime.ts` reads definitions, planning details, and runtime by stable service ID. Output-bound displays read definitions/runtime only. Runtime timing writes target one service record; planning/group writes use one atomic multi-location update across only the touched IDs.
- **Stale clients:** Any client version predating the adapter remains a legacy reader/writer. Candidate rules deny `/data/services` when protocol v1 is set. Upgrade browser, Electron, PWA, workstation, and paired-display clients before cutover. No dual-write window is supported.
- **Legacy write limits:** Before v1, the candidate rules permit a legacy mutation only when the same human session has both Services edit and Controller Full authority (or administrator authority). This is a temporary compatibility gate because the old array cannot split domain authorization. Once v1 is enabled, the legacy path is denied.

## Preconditions

1. Use a synthetic staging church and project. Verify project ID, church ID, candidate rules hash, app build, and the supported client-version inventory. Production use is outside this tool and this approval.
2. Verify all current service readers and writers are compatible, including Controller, Services manager, Teams schedule generation, combined-service groups, countdown displays, public projections, and offline reconnect. Pause service planning/runtime edits for the short apply window.
3. Preserve a recoverable copy of the exact legacy service collection and record its count/hash in the change record. Keep export and reports in the restricted operator directory.
4. Confirm that the v1 client has been distributed to every supported surface. Candidate rules are a separate development file; they are not wired into `firebase.json` or deployed by this runbook.
5. For an isolated staging apply, obtain the separate rules approval and install the reviewed candidate policy before applying the migration. Verify that the legacy path remains usable before the migration lock and that the lock denies legacy writes once set. The checked-in baseline does not enforce this lock.
6. Run the emulator suite and dry-run against the same fixture. Stop if there are malformed or duplicate IDs, unclassified fields, unexpected target records, source changes, or any parity discrepancy.

## Dry run and apply

Dry-run is the default and requires one explicit church ID:

```powershell
$env:GCLOUD_PROJECT = "demo-worship-sync"
npm.cmd run migrate:service-persistence -- "--church=synthetic-church" --dry-run
```

An emulator apply uses the same exact church scope and `--apply`. An interrupted run keeps a migration-state record and can resume only against the same source hash:

```powershell
npm.cmd run migrate:service-persistence -- "--church=synthetic-church" --apply
npm.cmd run migrate:service-persistence -- "--church=synthetic-church" --apply --resume
```

For a staging project, set `FIREBASE_ENVIRONMENT=staging`, `FIREBASE_PROJECT_ID`, `SERVICE_PERSISTENCE_STAGING_PROJECT_ID` to the same reviewed project ID, and staging Admin credentials. Use `--staging --project=<same-id>`. The CLI rejects production-named project IDs and does not provide a production override. Write any JSON report outside the repository with `--report=<restricted-path>`.

The migration preserves service IDs and converts each field according to the approved ownership table. It records a source fingerprint and deterministic migration ID, uses a transaction per target record, preserves existing equal records, rejects conflicting/newer target records, rechecks the legacy source and all target collections, verifies parity, and sets `protocolVersion=1` last. Empty source collections are supported. Runtime overrides and countdown styling are copied to runtime records and overrides are bound to definition generation 1. Services grouping and other planning associations remain in planning-details records.

After `protocolVersion=1`, a repeated migration command returns `already-enabled` after checking the recorded migration identity. It does not compare or rewrite split records against the retained legacy snapshot: planning and runtime records may have changed legitimately since cutover, and the legacy collection is no longer authoritative. The parity result refers to the original cutover verification.

The `migrationState.status=in-progress` lock is enforced only when the candidate legacy write rule is installed. It does not constrain the currently deployed baseline rules. For emulator apply, load the candidate rules in the isolated emulator. For staging apply, the separately approved candidate policy must already be active and the maintenance window must be in force. Do not rely on this lock while the baseline is active. This procedure does not make a production rules/data cutover atomic; that remains a separate release operation with a rule-owner and application owner.

## Interrupted run and rollback

- Before the marker is set, resume with `--apply --resume` only when the source fingerprint is unchanged. Per-record transactions make already-converted records idempotent. A different source hash, malformed record, or changed target stops the migration without overwriting it.
- To abandon a pre-cutover run, review the source and target state, then use `--release-lock`. The command removes only target records that still exactly match the current legacy conversion and clears the lock last. It stops if the source or any target changed; preserve the lock and investigate rather than deleting a changed record.
- Once `protocolVersion=1` is set, `--release-lock` refuses to run. Do not reset the marker or restore old write rules after v1 writes have started. Continue with v1-compatible clients or perform a separately reviewed reverse migration that preserves all post-cutover planning and runtime changes.
- Before marker activation, legacy is authoritative and partial split records are inert. After marker activation, split records are authoritative and the legacy collection is a recovery snapshot only. Re-enabling legacy writes after split edits would reopen the mixed-domain authorization boundary.

## Cutover ordering

1. Complete the client rollout and confirm every surface reports the supported v1 build.
2. Start the maintenance window and stop service writes from older clients.
3. Under separate staging rules approval, install the candidate policy with the protocol marker still absent; verify legacy writes work before the migration lock and fail while the lock is active.
4. Run staging dry-run; review counts, source hash, warnings, and conversion parity.
5. Apply the migration; verify definitions, details, runtime records, countdowns, groups, and the protocol marker.
6. Confirm v1 clients reconnect to split records and output-bound displays read only definition/runtime paths. Exercise both independent write roles and atomic group operations. Verify stale legacy clients are denied, then observe reconnect, offline recovery, and denied-write telemetry.
7. Production migration, rule publication, hardened issuance activation, and PR merge each require separate approval. None is authorized by this prepared runbook.

## Recovery and retained evidence

Keep the source export, migration report, source hash, target record counts, rule hash, application build, exact church/project IDs, verification output, and operator/reviewer approvals. Reports contain IDs and hashes; handle them as restricted operational evidence. Preserve the legacy snapshot after cutover until the separate retention owner approves removal. No automatic cleanup or production migration is provided.
