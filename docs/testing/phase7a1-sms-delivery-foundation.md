# Phase 7A.1: SMS delivery foundation and replacement responses

**Development verdict: INCOMPLETE.** The implementation and available focused checks are complete, but required Firestore emulator verification could not run because this environment has no Java runtime. No production provider calls, production settings changes, deployments, index deployments, new Twilio resources, or workers were used.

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

The following checks ran in this workspace:

| Check | Result |
| --- | --- |
| `node --check server/notificationIntents.js; node --check server/replacementInvitationToken.js; node --check server/smsDeliveryAttempts.js; node --check server/teamsAuthHandlers.js; node --check server/notificationIntents.test.js; node --check server/smsDeliveryReliability.test.js; node --check server/teamsApi.test.js` | Passed. |
| `node -e "JSON.parse(require('fs').readFileSync('release-notes/2026-12-02-replacement-invitations-and-volunteer-responses.json','utf8')); console.log('release note JSON: valid')"` | Passed. |
| `npm.cmd run type-check --prefix client` | Passed. |
| `npm.cmd run lint:check --prefix client` | Passed. |
| `git diff --check` | Passed; Git printed only expected line-ending conversion warnings. |
| Focused notification, SMS delivery, consent, automation policy, and existing email delivery tests: `node --import tsx --test --test-concurrency=1 --test-reporter=spec server/notificationIntents.test.js server/smsDeliveryReliability.test.js server/smsConsent.test.js server/inviteSmsConsent.test.js server/scheduleInitialSms.test.js server/schedulingAutomationPolicy.test.js server/schedulingAutomationProcessor.firestore.test.js server/scheduleAssignmentEmailDelivery.test.js` | 199 tests: 182 passed, 0 failed, 17 skipped because they require the Firestore emulator. |
| Replacement/public response API focus: `node --import tsx --test --test-concurrency=1 --test-reporter=spec --test-name-pattern='replacement|Phase 7A.1|Phase 6B' server/teamsApi.test.js` | 14 selected: 5 passed, 0 failed, 9 skipped, including emulator-dependent cases. |
| Direct SMS replacement accountless response case: `node --import tsx --test --test-concurrency=1 --test-reporter=spec --test-name-pattern="Phase 7A.1 SMS replacement" server/teamsApi.test.js` | Passed in the in-memory production-composed handler path. |

The Firestore emulator could not start. `Test-NetConnection 127.0.0.1 -Port 8080` found no running emulator, and `Get-Command java` found no Java runtime. The attempted command was `firebase.cmd emulators:start --only firestore --project demo-phase7a1 --non-interactive`; with isolated Firebase config directories it failed with `spawn java ENOENT` (remote Firebase setup was also unreachable). Therefore the transactional emulator matrix, including cross-process concurrency and the email retry/fingerprint integration case, remains unverified here. No production provider call was made.

A full `server/teamsApi.test.js` diagnostic was also run: 354 tests, 336 passed, 5 failed, and 13 skipped. The five failures were in unchanged availability paths and reported stale/current service-date errors. No baseline run was available to establish whether those failures predate this work; they are not included as passed verification. The full server suite and full client Jest suite were not run.

## Limitations and readiness

Expiry reconciliation remains lazy through existing reads and dispatch/reconciliation paths; this work adds no periodic worker. Twilio acceptance is provider evidence, not proof of handset delivery. A late callback and uncertain send require the existing reconciliation/review behavior. No production settings or provider behavior has been activated.

The shared code paths are in place for Phase 7A.2 development. **Phase 7A.2 rollout readiness: not established** until emulator-backed transaction and callback coverage passes, the channel settings contract is implemented and reviewed, and the server-side authorization/batch bounds are verified. Phase 7A.1 remains **INCOMPLETE** until its required emulator verification is completed.
