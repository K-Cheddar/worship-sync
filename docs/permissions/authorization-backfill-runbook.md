# Authorization Backfill and Propagation Runbook

## Status and limits

Updated 2026-12-07 for the AUTH-002C closeout. No production database was accessed, backfilled, or changed. Checks run #551 completed the focused Firestore/RTDB/Auth emulator suite and full server suite; its candidate-rules step failed to launch because the test runner called an uninstalled `firebase` binary. The runner now calls pinned Firebase CLI 14.4.0 through `npx`, but that fix and the final pushed commit still require a green Checks run. Local npm-registry and emulator-JAR downloads may be blocked by the restricted network. Do not use this runbook as evidence that production rollout is approved.

The backfill reconciles `memberships`, `workstationDevices`, `displayDevices`, and `humanApiCredentials` for one explicitly named church. It initializes missing positive authority and lifetime revisions to `1`, preserves existing device revisions and inactive/revoked state, compares current RTDB authority and credential lifetime revisions before queuing changes, and records malformed, newer, or conflicting rows for manual review. Transaction-time records and outbox events use the fresh Firestore snapshot. A same-revision legacy authority change advances the authority revision; an expiry-only change advances `lifetimeRevision`. It never writes raw application credentials to RTDB or logs. Errors and manual-review rows stop checkpoint advancement so resume starts at the unresolved document.

Credential authorization revisions identify changes to active state or authority. `lifetimeRevision` identifies monotonic expiry extensions and does not invalidate the authorization claim. RTDB still evaluates the server-owned `expiresAt` against RTDB server time on every candidate-rule access, so expiry enforcement does not depend on backfill or stale-row cleanup.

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

Firestore and RTDB do not share an atomic transaction. When both stores are available, supported restrictive mutations first persist a Firestore fence operation, install the RTDB denial fence, then commit authority, revision, audit, outbox event, and operation status in one Firestore transaction. The outbox reconciles the latest Firestore authority before clearing the matching fence; recovery of an uncommitted operation also uses current Firestore authority. Token issuance checks active Firestore fence operations around hardened signing. A committed mutation whose outbox delivery is pending is retained and reported as pending (including HTTP 202 for removal, demotion, permission reduction, and device revocation routes); logout preserves local sign-out and returns a pending propagation field.

If RTDB is unavailable before a fence can be established, the Firestore mutation can still commit with its durable outbox event and a pending response. Previously issued RTDB tokens may continue to access the old authorization record until RTDB returns and the outbox applies current authority. This outage exposure is not represented as immediate revocation. In Checks run #551, the healthy dual-emulator path measured **74 ms** from restrictive fence to reconciled delivery, using **6 Firestore transactions**, **3 RTDB transactions**, and **1 outbox delivery attempt**; the test asserts delivery within 60 seconds. These are isolated emulator measurements, not production timing or billing measurements. Stale cleanup does not enforce authorization; it uses bounded server-timestamp queries and a transaction that deletes a row only if its freshness timestamp still matches the stale query result. Token instance IDs now include credential/device authorization generations so a new generation does not reuse the old presence/readiness owner; the actual `onDisconnect` emulator test is added but awaits the next required CI run. Hardened issuance remains off by default; candidate rules must not be enabled until the Services planning/runtime boundary, remaining workflow compatibility, final CI, and owner-acceptance gates pass.
