# Phase 7A.1: SMS delivery foundation and replacement responses

**Phase 7A.1 development verdict: COMPLETE.** Required Firestore-backed cases now pass with zero skips. This closeout does not authorize production SMS activation. No production provider calls, production settings changes, deployments, index deployments, new Twilio resources, or workers were used.

## Before and after behavior

Before this change, manually reviewed replacement email invitations had secure accountless Accept and Decline links. SMS replacement invitations asked the volunteer to contact the team leader, and the public response handlers accepted email invitations only. The existing SMS intent path already checked church configuration, recipient phone, church-specific consent and opt-out, and operator review before calling Twilio.

After this change, a manually reviewed replacement SMS includes a purpose-scoped Review & Respond link and uses the same read-only invitation view and transactional response handler as email. The same vacancy claim remains exclusive across channels. SMS attempts capture manual authorization and message/segment counts; replacement dispatch rechecks the current vacancy, active claim, expiration, schedule and decline state immediately before the provider call. Automatic SMS remains disabled.

Behavior intentionally unchanged: no automatic replacement outreach, published-schedule SMS, availability SMS, confirmation SMS, reminder SMS, or SMS activation; no change to existing email automation; no change to historical SMS invitations without response credentials, which remain leader-resolved.

## Existing infrastructure reused

- Per-church messaging configuration and Twilio provider selection, including the existing registration and sending-readiness checks.
- The existing SMS eligibility, current roster phone, church-and-phone consent, STOP/START, and opt-out handling.
- Durable notification intents, manual preview and confirmation, delivery attempts, provider callback correlation, status reconciliation, and uncertain-outcome review.
- Existing grouped schedule SMS preparation, bounded batch approval/dispatch controls, segment measurement, and the scheduling automation processor. No parallel provider integration, intent system, or worker was added.
- Existing delivery evidence and cross-channel ledger conventions. New SMS attempts record one message plus character and estimated segment counts.

## Channel-independent replacement responses

The existing purpose-specific HMAC credential remains scoped to the exact invitation, church, and candidate. SMS and email use the same public response route and authoritative assignment transaction. Opening a link is read-only; the volunteer must explicitly submit Accept or Decline. Accountless response remains supported.

Only the current active claim for the exact church, schedule, occurrence, cell, invitation, candidate, and vacancy generation can be dispatched or resolved. Acceptance uses the existing schedule assignment mutation and preserves the original decline history; decline leaves the original holder and response unchanged. Repeated acceptance remains idempotent. One invitation can hold a vacancy across channels at a time.

## Consent, tenant isolation, and delivery recovery

SMS dispatch continues to use the existing per-church sending identity and readiness configuration, current recipient number, and current consent/opt-out evidence. Consent is keyed to the church and phone and is not inferred from email, membership, an accepted assignment, or email preferences. The manual dispatch authorization records the current authorized operator; an automatic-SMS gate is explicitly false and no email setting enables it.

Each attempt retains its durable ID and callback correlation. Definitive rejection may be reviewed and retried through the existing flow; uncertain provider acceptance remains blocked from retry. Provider delivery status remains separate from volunteer response state. A late provider receipt retains evidence but cannot reopen a canceled, expired, accepted, declined, or obsolete invitation, and releases only the claim owned by that invitation.

Dispatch authorization fixes the invitation expiry at the earlier of 48 hours after authorization or service start. Safe SMS retries retain the saved expiry and response credential. Email retries retain the saved expiry and provider idempotency identity; a payload fingerprint prevents changed content from being sent under an existing Resend idempotency key and moves that attempt to `review_required`.

## Automation SMS foundation and proposed settings contract

The reusable foundation is the existing notification-intent and attempt lifecycle, shared source/candidate validation, channel-specific consent and destination validation, provider reconciliation, and operator-visible evidence. Manual operations record explicit manual authorization. Future automated delivery must instead reference a real church administrator's authorization and the settings revision that authorized the operation; it must not create a fabricated manual approval or impersonate an operator.

Proposed settings contract for a later phase (not implemented in 7A.1):

- Independent church-wide email and SMS automation switches, each defaulting off for new SMS automation.
- Per-team `inherit`, `enabled`, or `disabled` overrides, plus per-notification-purpose channel modes: `off`, `email`, `SMS`, or `both`.
- Separate email preferences and SMS consent. SMS consent remains independently required even when a purpose or church enables SMS.
- Independent per-channel delivery evidence, with shared cross-channel spacing and duplicate prevention so switching channels does not create a second communication for the same event.
- Per-church, purpose, recipient, message, and segment counts; explicit per-operation recipient/segment bounds; and persisted settings revision and administrator authorization for automatic sends.
- Server-side default-off enforcement. Existing email automation settings never imply SMS authorization.

## Work remaining for automated published-schedule SMS (Phase 7A.2)

Phase 7A.2 still needs the channel settings UI and server contract, recipient preference handling, an eligible published-schedule roster derivation, grouping and bounded channel-aware batches, and shared-spacing/deduplication behavior. It must use the current durable intents and attempts, keep consent and current phone/config checks at dispatch, record actual administrator authorization, and stay server-gated until explicitly enabled. It must prove that email behavior is unchanged and that no availability, confirmation, or reminder SMS is activated by the schedule SMS setting.

## Verification

### Reusable Windows emulator command

From the repository root, pass the desired Node test command as one quoted argument:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\run-firestore-emulator-tests.ps1 "node --import tsx --test --test-concurrency=1 --test-reporter=spec server/notificationIntents.test.js server/smsDeliveryReliability.test.js server/smsConsent.test.js server/inviteSmsConsent.test.js server/scheduleInitialSms.test.js server/schedulingAutomationPolicy.test.js server/schedulingAutomationProcessor.firestore.test.js server/scheduleAssignmentEmailDelivery.test.js server/schedulingAvailabilityEmailIntegration.firestore.test.js"
```

The runner uses `JAVA_HOME` when valid, otherwise the Android Studio JBR, otherwise Java on `PATH`. It sets isolated Firebase CLI state in `.firebase-cli-appdata`, clears `DEBUG`, selects `demo-worshipsync`, and returns the Firebase/test exit code. `-ExecutionPolicy Bypass` applies to this PowerShell process only. The runner does not install software or change machine-wide environment variables. Its generated CLI state is ignored by Git.

### Results

| Check | Result |
| --- | --- |
| Changed JavaScript syntax checks (`notificationIntents`, `replacementInvitationToken`, `teamsAuthHandlers`, and the corresponding changed tests) | Passed. |
| PowerShell runner parser check and `git diff --check` | Passed. |
| Focused SMS/consent/automation/email Firestore matrix using the command above | **222 passed, 0 failed, 0 skipped.** |
| Focused replacement SMS dispatch tests after the durable-intent recheck | **5 passed, 0 failed, 0 skipped.** |
| Replacement token, scheduled SMS, automation policy, and shared email delivery unit checks | **22 passed, 0 failed, 0 skipped.** |
| Teams API filter `Phase 6B`, `Phase 7A.1`, and public replacement responses under Firestore | **10 passed, 0 failed, 0 skipped.** This includes email and SMS acceptance through the common assignment transaction, conflicting concurrent acceptance, claim release, late provider acceptance, idempotency, email retry fingerprinting, and GET/POST expiry enforcement. |
| Current/stale/availability Teams API diagnostic filter under Firestore | 50 selected: **47 passed, 2 failed, 1 skipped.** The remaining failures are existing availability contract mismatches described below; they are outside Phase 7A.1. |
| Full client Jest suite and full server suite | Not run, as requested. |

The final SMS gate now revalidates consent and opt-out, current phone number, church messaging configuration, candidate eligibility, and operator authorization after the durable attempt checkpoint. It rechecks the latest persisted intent rather than an in-memory copy. Deterministic tests mutate those values between checks and verify that no provider call occurs. A separate race test releases the exact invitation claim immediately before the transaction that marks provider dispatch; the claim fence prevents a provider call. The existing marker continues to check the exact church, schedule, occurrence, cell, candidate, and vacancy generation.

SMS consent remains keyed by church and phone. The consent, delivery-reliability, and intent Firestore matrix passed using only demo-project emulator data and fake providers. The tests cover tenant-scoped consent, STOP/START evidence, retry state, callback correlation, uncertain outcomes, and late callbacks. A late provider receipt records delivery evidence without reopening accepted, declined, expired, canceled, or obsolete invitations; it can release only its own claim.

Public GET and POST both treat the stored invitation expiry as authoritative. Emulator coverage proves that an otherwise-valid signed SMS token cannot bypass an expired, malformed, or missing stored expiry. Safe SMS retries retain the saved expiry and response credential. Email retry coverage verifies the same attempted payload, expiry, token, and provider idempotency key are retained; changed content moves the intent to review instead of reusing the key. Production token-secret tests verify that `dev-auth-secret` is never a production fallback. The implementation and tests do not log private response credentials or links; previews and history redact them.

The email retry test now advances both the intent and its matching delivery-ledger `nextAttemptAt` values when simulating an elapsed backoff. The production claim correctly honors both durable retry gates; the prior test changed only one of them.

### Teams API date diagnostics and baseline

The previous broad diagnostic reported five Teams API failures but did not preserve their test names. The focused current/stale/availability run selected 50 tests. Two stale date fixtures were corrected: the signed-in availability form now uses its assigned service date, and the grouped Saturday occurrence now uses a future Saturday plus a time resolved in the church time zone. The corrected signed-in and grouped tests pass in Firestore. Availability requests that intentionally include unknown occurrence IDs now assert the existing 409 rejection and separately submit valid IDs.

Two unrelated baseline mismatches remain in the focused diagnostic:

- `team_availability fallback recipient preserves omitted answers and completed retries` expects a partial update to remove a previously saved in-form answer; the handler retains that omitted answer. The same test later expects an explicit empty answer map to clear dates, while current validation rejects an incomplete availability response.
- `omitting the availability map through the volunteer API leaves existing answers and revisions intact` expects an omitted answer map to succeed; current validation returns 400 when an active availability form has unanswered service dates.

The Phase 7A.1 commit changes no availability-handler code. Comparing its diff with the parent confirms these results are not a Phase 7A.1 regression. Availability validation was left unchanged, as requested. The full Teams API file was not rerun for another broad count.

## Limitations and readiness

Expiry reconciliation remains lazy through existing reads and dispatch/reconciliation paths; this work adds no periodic worker. Twilio acceptance is provider evidence, not proof of handset delivery. A late callback and uncertain send require the existing reconciliation/review behavior. No production settings or provider behavior has been activated.

**Phase 7A.1 is complete for development. Phase 7A.2 development is ready to begin.** Production activation readiness is **not established**: channel settings and automated SMS authorization still belong to Phase 7A.2, and its server-side authorization and batch bounds must be implemented and reviewed before any activation. No part of this closeout enables automatic SMS or replacement outreach.
