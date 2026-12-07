# Authorization Backfill and Propagation Runbook

## Status and limits

This runbook describes the source-controlled backfill and its future operational safeguards. No production database was accessed, backfilled, or changed for AUTH-002C. The Firestore + RTDB emulator integration suite is prepared, but its Firestore emulator could not be downloaded in the restricted local environment. Do not use this runbook as evidence that production rollout is approved.

The backfill reconciles `memberships`, `workstationDevices`, `displayDevices`, and `humanApiCredentials` for one explicitly named church. It initializes missing positive revisions to `1`, preserves inactive/revoked state, compares current RTDB revisions before queuing changes, and records malformed or conflicting rows for manual review. It never writes raw application credentials to RTDB or logs.

## Before an apply run

1. Confirm an approved change window, the exact Firebase project ID, and the exact church ID with the authorization owner. This AUTH-002C implementation did not grant production execution approval.
2. Ensure a recent recoverable Firestore export exists for the scoped collections and a recoverable RTDB export includes `/churches/{churchId}/authorization`. Store exports in the approved restricted backup location. Protect exports as sensitive data because Firestore credential documents contain hashes and identity metadata.
3. Record the deployed project/rules version, the source commit, the worker health, and the starting outbox backlog. Candidate rules must remain disabled while this procedure is being validated.
4. Use Firebase CLI 14.4.0, Node 24, Java 21, and an isolated demo project for routine verification. Run `npm run test:authorization:propagation` before production planning; it must complete with both emulators active.
5. Keep report and checkpoint JSON outside the repository in a restricted operator directory. They contain scoped record IDs and should not be committed.

## Dry run, apply, and resume

Dry-run is the default. Supply the active project explicitly; the CLI rejects project mismatches and non-emulator endpoints without `--allow-production`.

```powershell
$env:GCLOUD_PROJECT = "demo-worshipsync-authz"
$churchId = "reviewed-church-id"
$report = "C:\Restricted\authz-dry-run.json"
$checkpoint = "C:\Restricted\authz-dry-run.checkpoint.json"
node scripts/backfill-authorization.js "--church=$churchId" --project=demo-worshipsync-authz "--report=$report" "--checkpoint=$checkpoint"
```

Review the report before any apply. Confirm the church scope, inspected count, estimated operations, inactive/revoked count, missing revisions/records, reconciliation count, and every `manualReview` entry. Stop if there are errors, ambiguous records, newer RTDB revisions, unexpected active-state changes, or unexplained counts. Correct source data through its normal authorized workflow; do not hand-edit authorization records to make the report pass.

An emulator apply uses the same command plus `--apply` with both emulator endpoints set for the demo project. The CLI writes its checkpoint after each processed document. Resume with the same project, church, report, and checkpoint plus `--resume`. Re-run dry-run after an interruption if the checkpoint or report is missing or uncertain.

Any future non-emulator apply must have separate explicit authorization, a verified project, and a second-operator review. The CLI additionally requires all three of `--allow-production`, `--apply`, and `--confirm-church=<same church ID>`. The command must still be preceded by the reviewed backup and dry-run steps above. Do not run it as part of this development increment.

## Propagation and monitoring

An apply writes Firestore revision metadata and durable `authorizationOutbox` events transactionally. The CLI invokes the worker once after backfill; one invocation processes at most eight pages for each eligible status, with the default batch size of 25 and concurrency of four. A large backlog may remain after that invocation. Continue observing the worker until the scoped pending/processing backlog is resolved; do not treat `complete: true` from the scan as proof that RTDB delivery completed.

Review structured `authorization.outbox.poll`, `authorization.outbox.delivered`, `authorization.outbox.delivery_failed`, `authorization.outbox.blocked`, and `authorization.outbox.recovery_failed` events. Track pending due count, expired leases, retries, blocked events, oldest due age, and `propagationLatencyMs`. A blocked event, an increasing oldest age, or a delivery outage requires operator attention. The worker does not automatically retry `blocked` records; resolve the authoritative conflict and enqueue a higher current revision through an authorized repair path. Do not delete unresolved events.

The proposed completed-event retention is **90 days**. No TTL policy or cleanup job is configured. A future cleanup should use a dry-run-first, bounded Firestore batch process that deletes only `status == "delivered"` records whose `deliveredAt` is older than 90 days. Keep `pending`, `processing`, and `blocked` records regardless of age. Before cleanup, preserve the required audit/export evidence and verify that the event is no longer needed for an incident or reconciliation. Cleanup writes/deletes and the worker's two due-event queries, lease transactions, and RTDB transactions incur Firestore/RTDB operations; production cost is not measured in this increment.

## Rollback and recovery limits

The backfill is additive and revision-monotonic. It does not provide an automatic rollback. Reverting a Firestore revision or restoring an older RTDB record can create a stale grant; do not replay an old backup directly into live authorization paths. Correct mistakes through an authorized new mutation with a higher revision, then let the outbox reconcile RTDB. If an apply partially succeeds, preserve the checkpoint and outbox, stop further batches when authority is uncertain, and compare authoritative Firestore state with RTDB before resuming.

Firestore and RTDB do not share an atomic transaction. A Firestore revocation can remain authoritative while RTDB propagation is pending, so an already-issued Firebase ID token may retain RTDB access until the server-owned RTDB record changes. Current source does not implement a cross-store restrictive fence or prove a 60-second revocation target. Do not describe a pending transition as fully revoked at RTDB. Hardened issuance remains off by default; candidate rules must not be enabled until cross-store outage, restart, stale-delivery, client-refresh, and owner-acceptance gates pass.
