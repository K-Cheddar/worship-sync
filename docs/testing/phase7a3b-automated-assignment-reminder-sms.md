# Phase 7A.3B: Automated assignment confirmation and upcoming reminder SMS

**Target branch:** `in-progress-3`

## Implementation status: COMPLETE

Implementation and required focused verification are complete. Production activation readiness is not established.

## Before behavior

Before Phase 7A.3B, automatic assignment confirmation follow-ups and upcoming service reminders used email. Pending assignment coverage for these paths relied on initial email acceptance.

## After behavior

After Phase 7A.3B, church defaults and team overrides independently select Off, Email, SMS, or Both for each purpose. Accepted initial schedule email or SMS can establish immutable, channel-specific assignment evidence. Confirmation follow-up work is merged into one deterministic action per schedule and volunteer. Upcoming reminders accept eligible initial email or SMS coverage for pending positions and retain the existing Phase 5C timing, occurrence grouping, and deadline rules. Selected Email and SMS channels keep independent delivery outcomes.

## Behavior intentionally unchanged

- SMS defaults Off. Selecting SMS does not authorize it; the church authorization and existing server gate remain required.
- Missing legacy channel fields preserve the existing email behavior for enabled workflows. SMS-only does not require automatic email activation or an email provider.
- Existing 3-day confirmation and 7-day reminder defaults remain configurable from 1–14 days, using church-local dates and execution time.
- No historical work is backfilled. Follow-ups and reminders are one-time; no recurring sequence was added.
- Assignment responses remain untouched. Uncertain provider outcomes are not automatically replayed. Late callbacks reconcile the original attempt.
- No leader-summary, draft-ready, replacement outreach, or automatic publication SMS was added.
- No production SMS configuration, provider call, deployment, index deployment, scheduler, worker, or paid infrastructure was added.

## Implemented

- Added independent church and team notification channel settings with revision checks, activation boundaries, audit details, inheritance, and SMS authorization checks.
- Captured bounded immutable assignment coverage when an initial schedule SMS provider call is claimed. Accepted email and SMS receipts remain distinct and are validated against the same church, schedule, member, purpose, and assignment evidence.
- Created one deterministic follow-up action per schedule/member. Multiple accepted initial receipts merge into that action. Current unanswered assignments are deduplicated by occurrence and position before composing the single grouped follow-up.
- Added follow-up SMS through the existing intent, attempt, consent, preference, phone eligibility, STOP-language, portal-link, shared budget, provider governor, and callback infrastructure. Email and SMS failures and acceptance remain independent.
- Extended upcoming reminders to SMS with response-aware content, selected-channel handling, current authorization and assignment revalidation, related-purpose email/SMS spacing, and final delivery-deadline enforcement. A selected Both pair does not suppress itself.
- Exposed channel settings and channel outcome counters in Scheduling Automation and the existing schedule messaging UI.
- Updated the feature contract, feature registry, and release note. Added the required composite index declaration to `firestore.indexes.json`; it has not been deployed.

## Verified (required)

Firestore cases used `scripts/run-firestore-emulator-tests.ps1`, the `demo-worshipsync` emulator, and controlled test providers. The focused Phase 7A.3B and reused SMS-regression commands below passed **59 tests total: 59 passed, 0 failed, 0 skipped**.

- `powershell -ExecutionPolicy Bypass -File scripts/run-firestore-emulator-tests.ps1 -TestCommand 'node --import tsx --test --test-concurrency=1 server/schedulingUpcomingServiceReminder.firestore.test.js'` — **34 passed, 0 failed, 0 skipped**. Covers SMS-only reminders, independent Both outcomes, spacing, no self-suppression, response state, grouping, timing refresh, 72-hour/service-start deadline, stale evidence, privacy, final transaction fence, and concurrent claims.
- `powershell -ExecutionPolicy Bypass -File scripts/run-firestore-emulator-tests.ps1 -TestCommand 'node --import tsx --test --test-concurrency=1 server/schedulingAssignmentConfirmationFollowUp.firestore.test.js'` — **3 passed, 0 failed, 0 skipped**. Covers church-local timing across DST, merged accepted receipts and immutable coverage, one logical action, response revalidation, stale-intent suppression, and an initial email authorizing the selected SMS channel.
- `powershell -ExecutionPolicy Bypass -File scripts/run-firestore-emulator-tests.ps1 -TestCommand 'node --import tsx --test --test-concurrency=1 server/schedulingAutomationProcessor.firestore.test.js'` — **11 passed, 0 failed, 0 skipped**. Covers read-only dry run, independent Both outcomes, claims/recovery, processor ordering and bounded discovery.
- `powershell -ExecutionPolicy Bypass -File scripts/run-firestore-emulator-tests.ps1 -TestCommand 'node --import tsx --test --test-concurrency=1 --test-name-pattern=initial.*SMS.*follow-up server/notificationIntents.test.js'` — **2 passed, 0 failed, 0 skipped**. Covers accepted initial SMS creating one action, both initial channel acceptance receipts merging into one action, and selected SMS plus email follow-up delivery through controlled providers.
- `powershell -ExecutionPolicy Bypass -File scripts/run-firestore-emulator-tests.ps1 -TestCommand 'node --import tsx --test --test-concurrency=1 --test-name-pattern=budget server/notificationIntents.test.js'` — **2 passed, 0 failed, 0 skipped**. Rechecks the Phase 7A.3A availability and Phase 7A.2 published-schedule shared 10-recipient/30-segment budget behavior.
- `powershell -ExecutionPolicy Bypass -File scripts/run-firestore-emulator-tests.ps1 -TestCommand 'node --import tsx --test --test-concurrency=1 --test-name-pattern=schedule.SMS.authorization server/notificationIntents.test.js'` — **1 passed, 0 failed, 0 skipped**. Rechecks published-schedule SMS authorization, acceptance persistence, and no replay.
- `powershell -ExecutionPolicy Bypass -File scripts/run-firestore-emulator-tests.ps1 -TestCommand 'node --import tsx --test --test-concurrency=1 --test-name-pattern=automatic.availability.SMS server/notificationIntents.test.js'` — **6 passed, 0 failed, 0 skipped**. Rechecks availability SMS acceptance, duplicate fencing, concurrent claims, uncertainty handling, and Firestore evidence reuse.
- `node --import tsx --test server/schedulingCycles.test.js server/schedulingUpcomingServiceReminderPolicy.test.js` — **19 passed, 0 failed, 0 skipped**.
- `node --import tsx --test --test-name-pattern="scheduling automation settings are scoped" server/teamsApi.test.js` — **1 passed, 0 failed, 0 skipped**.
- `npm.cmd test --prefix client -- --runInBand --runTestsByPath src/pages/Teams/components/SchedulingAutomationPanel.test.tsx` — **17 passed, 0 failed**.
- `npm.cmd run type-check --prefix client` — passed.
- `npm.cmd run lint:check --prefix client` — passed.
- `npm.cmd run build --prefix client` — passed. Vite reported existing large-chunk and mixed dynamic/static import warnings.
- `node --check` on every changed JavaScript file, JSON parsing for `firestore.indexes.json` and the Phase 7A.3B release note, and `git diff --check` — passed.

One live reminder recipient measured **24 direct document reads + 24 transaction document reads + 0 query-result document reads = 48 counted document reads**. Reminder discovery remains bounded and paginated; SMS evidence uses targeted member/schedule/purpose queries rather than a historical church-wide intent scan.

The new composite index is `(churchId, sourceId, sourceType, memberId, intentType, channel)` on `notificationIntents`. The declaration is present in `firestore.indexes.json`; deployment remains a separate rollout step.

## Not verified (optional)

An earlier exploratory combined emulator run of four broad server test files completed with **176 tests: 103 passed, 39 failed, 34 cancelled, 0 skipped**. It ran before the final fixes to reminder timing refresh, accepted-coverage identity, one-action receipt merging, and pre-dispatch suppression. That aggregate was not rerun; the required changed-path emulator files were rerun individually and passed as listed above. The remaining broad-run failures and cancellations were not categorized here, so this focused report does not claim a broad regression-suite pass.

Full server and client suites, production SMS activation, staging provider setup, Firestore index deployment, and production deployment were not part of this phase.

## Known follow-ups

- The tracked baseline of 10 server failures and 13 client failures remains separate; this phase did not weaken existing validation or broaden cleanup.
- Before production activation, deploy the declared index through the normal release process and complete the separately authorized production configuration, staged provider verification, operational approval, and rollout.
- Review the uncategorized failures/cancellations from the earlier exploratory aggregate during the planned pre-release regression pass.

