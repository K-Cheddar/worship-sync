# Phase 5B: Assignment confirmation follow-ups

**Status: INCOMPLETE — implementation is present, required Firestore emulator verification could not run because Java is unavailable in this environment. Do not enable this setting in production or consider Phase 5B closed until the required matrix passes.**

**Scope:** One-time assignment confirmation-request emails after a provider-accepted initial schedule email. No production email, SMS activation, deployment, index deployment, scheduler configuration, or new worker.

## Architecture reused

- Manual and automatic initial schedule email use `scheduleAssignmentEmailDelivery.js`. A provider receipt and accepted assignment coverage are stored together; the optional follow-up action is created in that same transaction.
- Follow-ups use a standalone `teamSchedulingActions` action (`assignment_confirmation_follow_up`) and a separate notification intent purpose with its own identity. The existing `schedulingAutomationProcessor.js` discovers, claims, retries, and finalizes the action.
- `notificationDeliveries` records provider-accepted per-assignment follow-up coverage. The shared email intent lifecycle owns claims, late acceptance, safe 429 retry, idempotency, uncertain outcome holds, and recovery.
- `scheduleResponses.js` is authoritative for holder identity and pending/accepted/declined response state. Existing signed `/schedule-response/:token` links open the existing volunteer response workflow.
- The existing schedule email template and message history are reused. No new volunteer control, preference category, SMS workflow, worker, or availability-cycle dependency is introduced.

## Settings and activation policy

- Follow-ups default off for existing and new churches. An administrator must explicitly turn them on after the church scheduling automation master and automatic email delivery are enabled. The server `SCHEDULING_AUTOMATION_EMAIL_ENABLED` gate still applies at dispatch.
- Team settings inherit, customize the delay, or disable follow-ups. Delay is one to fourteen calendar days, default three. Changing the availability or published-notification settings does not enable follow-ups.
- Church, automation, email, and team activation boundaries are recorded. New work requires schedule publication and initial provider acceptance at or after all applicable boundaries. Re-enabling creates a new boundary. Historical work is not backfilled.
- Current implementation limitation: changing a delay affects future initial deliveries; already-created follow-up actions retain their saved due time.

## Timing and initial delivery eligibility

The clock starts at `providerAcceptedAt` for the initial assignment email. The delay adds church-local calendar dates and resolves to the first instant of the target date. It does not start at publication, scheduled preparation, `sentAt`, or intent creation. For example, a provider acceptance on Tuesday with a three-day delay becomes eligible at the start of Friday in the configured church timezone.

Only the shared accepted-receipt transaction creates follow-up work. A preview, ready intent, prepared intent, `sentAt`, missing provider message ID, or ordinary uncertain provider outcome is insufficient. A late receipt is accepted only through the existing matching interrupted-claim recovery path. Both manual and automatic delivery pass the same action builder to the shared acceptance transaction. Work is targeted to the accepted schedule, recipient, and coverage and does not scan historical schedules or notification records.

## Response eligibility and email grouping

At preparation and immediately before dispatch, the implementation rechecks church/team/schedule ownership, active publication and publication timestamp, saved activation boundaries, initial intent/receipt, per-slot accepted coverage, active volunteer membership, current linked account and schedule-assignment preference, contact, church timezone, active position, holder identity, canonical response, and occurrence time. Accepted and declined answers for the current holder are excluded. A former holder's stale answer is pending by the canonical response contract. Past, missing-time, removed, reassigned, or otherwise ineligible slots do not enter the message; an ambiguous or unsafe operation is suppressed or held for review.

The follow-up groups only one volunteer's currently unanswered upcoming primary assignments for one schedule. Shared email addresses remain separate by roster member identity. The email includes church/team, service, date/time, position, and one signed Review & Respond link. It does not preselect an answer, send an `assignment_confirmation` thank-you message, or modify response state.

## Durable identities, concurrency, and recovery

- Follow-up intent identity includes church, schedule, member, normalized destination, a distinct purpose, and sorted current assignment coverage. Provider idempotency remains stable for safe retry of the same content.
- Follow-up coverage uses a dedicated event and stable member recipient identity. One accepted coverage slot does not suppress an overlapping initial assignment email, and a new contact address cannot create a second follow-up for the same member/slot.
- Preparation stores the intent and binds its ID to the action transactionally. Claim, response revalidation, assignment snapshot, provider dispatch fence, and receipt persistence use the existing shared lifecycle primitives.
- Rate-limit rejection retries within the existing idempotency window. Expired sending claims, provider uncertainty, payload changes after a provider attempt, exhausted retry windows, changed contact, and changed authorization are held for review. An in-flight accepted receipt stays authoritative after unpublication or a volunteer response.
- Dry run is read-only. Execute prepares durable work without provider calls. Live uses the existing gated email provider. No SMS path is called.

## Firestore queries and indexes

Due work uses the processor's bounded, indexed `teamSchedulingActions` queries. Schedule-message history adds one schedule-scoped query on church, schedule, and action type with a 501-record cap; more than 500 records sets a review flag. Current assignment state comes from the already-authorized schedule document, and dispatch reads only the referenced recipient, positions, intent, and coverage. No historical schedule scan or repeated full-audience roster load is introduced.

`firestore.indexes.json` includes the composite index required by the schedule-history action query. It has not been deployed. The action's embedded initial coverage is bounded at 400 assignment slots; oversized initial coverage is not queued. The processor retains its existing per-run action and provider limits.

## Verification commands and results

Run the focused Phase 5B Firestore scenario and the retained Phase 3D, Phase 4B, and Phase 5A matrix with:

```powershell
firebase.cmd emulators:exec --only firestore --project demo-worshipsync "node --import tsx --test --test-concurrency=1 server/schedulingAssignmentConfirmationFollowUp.firestore.test.js server/schedulingAvailabilityEmailIntegration.firestore.test.js server/schedulingAutomationProcessor.firestore.test.js server/schedulingCycles.firestore.test.js server/schedulingCycles.test.js server/schedulingAutomationPolicy.test.js server/notificationBatches.firestore.test.js"
```

**Actual emulator result in this environment:** The full command was attempted with `XDG_CONFIG_HOME` redirected to a writable temp directory. Firebase CLI initialized, then exited before starting Firestore with `Error: spawn java ENOENT` / `Could not spawn java -version`. No matrix test ran; the Firestore scenarios are unverified and no skipped emulator case is counted as a pass.

**Checks that did run:**

- `node --import tsx --test --test-concurrency=1 server/schedulingAssignmentConfirmationFollowUp.firestore.test.js`: 1 timing test passed; 1 Firestore test skipped because `FIRESTORE_EMULATOR_HOST` was absent. This does not verify the Firestore scenario.
- `node --import tsx --test --test-concurrency=1 server/scheduleAssignmentEmailDelivery.test.js`: 9 passed, including the provider-dispatch authorization fence.
- `node --import tsx --test --test-concurrency=1 server/schedulingCycles.test.js server/schedulingAutomationPolicy.test.js`: 13 passed.
- `node --import tsx --test --test-concurrency=1 server/publishedScheduleManualDeliveryFence.test.js`: 3 passed.
- `node --import tsx --test --test-concurrency=1 --test-name-pattern="assignment confirmation follow-ups require explicit activation" server/teamsApi.test.js`: 1 passed. It checks default-off, parent-setting prerequisites, explicit activation, delay customization, team opt-out/reactivation, and church reactivation boundaries.
- `node --import tsx --test --test-concurrency=1 --test-name-pattern="schedule message history includes published email status" server/notificationIntents.test.js`: 1 passed, including the default-off history projection and privacy assertions.
- `npm.cmd test --prefix client -- --runInBand src/pages/Teams/components/SchedulingAutomationPanel.test.tsx src/pages/Teams/schedule/ScheduleMessagesPanel.test.tsx src/pages/Teams/ScheduleResponsePublic.test.tsx`: 3 suites and 25 tests passed, covering the follow-up settings, message-history status panel, and signed public response page.
- `npm.cmd run type-check --prefix client`, `npm.cmd run lint:check --prefix client`, the listed `node --check` commands, and `git diff --check`: all passed.

The signed follow-up CTA uses `/schedule-response/:token`. The production public shell routes it through `PublicApp` with Redux and `GlobalInfoProvider`; the executed component test uses `MemoryRouter` and mocked API calls, so it verifies page interaction but not the full browser/session composition. The separate My Schedule startup failure from the Phase 5A full-server run (“Getting WorshipSync ready”) remains unverified in a fresh browser run. My Schedule is only the secondary footer link; the primary response action is the signed public response route. A fresh full-server baseline was not run because the Firestore emulator could not start.

The timing unit test and static checks can be run without an emulator:

```powershell
node --import tsx --test server/schedulingAssignmentConfirmationFollowUp.firestore.test.js
node --check server/schedulingAssignmentConfirmationFollowUp.js
node --check server/schedulingAssignmentConfirmationFollowUp.firestore.test.js
git diff --check
```

Do not mark the focused file's Firestore case successful if it is skipped outside the emulator. Required regressions to run when Java is available: the Phase 3D availability email integration, Phase 4B draft preparation integration, Phase 5A published schedule email integration, Firestore processor/cycle/notification batch tests, and the Phase 5B delivery scenario. The Phase 5A baseline recorded 1,703 server tests passing, three remaining failures (legacy availability-form validation, intake recipient lookup 404, and My Schedule browser startup), and two skips. Those need a fresh full-server baseline before production readiness; this task did not reproduce them.

### Scenario coverage in the new controlled test

The added Firestore scenario is designed to verify church-local DST timing, atomic creation from provider-accepted evidence, one grouped email for one member's pending upcoming positions, exclusion of accepted/declined/past work, separate identities for shared email addresses, read-only dry run, execute without provider delivery, suppression when a recipient responds after preparation, signed response-link content, unchanged responses, accepted coverage, and no duplicate send on repeated runs. Only the pure timing portion has been executable without the emulator so far. The settings API unit scenario separately covers default-off, explicit activation, team customization/opt-out, and activation boundaries.

## Controlled demo

After all required tests pass, use an isolated staging church and test-only addresses:

1. Keep the server email gate and provider configured only in staging. Confirm no production email or SMS gates are enabled.
2. Enable the church scheduling master and automatic email delivery, then explicitly enable assignment confirmation follow-ups. Leave one test team inheriting settings and configure a second team with a custom delay or opt-out.
3. Publish a test schedule manually and use controlled provider acceptance for the initial assignment emails. Confirm no follow-up action exists for previewed, prepared, failed, uncertain, pre-activation, or guest initial emails.
4. Run the existing scheduling processor in dry-run and verify no writes or provider calls. Run execute and confirm due work is durable with no provider call. Before live dispatch, accept or decline one assignment and verify that slot is removed from the follow-up.
5. In staging only, run live after the delay. Check recipient privacy, current service and position details, Review & Respond link, provider acceptance, unchanged assignment responses, schedule message counts, suppression, retry, and review states. Repeat the run and verify accepted work is not resent.
6. Exercise unpublication, automation disable/re-enable, contact/preference changes, and a controlled 429 retry on separate test schedules.

Example read-only command:

```powershell
npm run process:scheduling-automation -- --dry-run --church=STAGING_CHURCH_ID --team=TEST_TEAM_ID --period=2026-12
```

## Limitations and production prerequisites

- Follow-ups are one-time. There is no recurring reminder sequence, automatic leader escalation, automatic SMS, or automatic replacement invitation.
- Schedule edits after publication do not trigger automatic change emails. Follow-ups suppress stale queued content; existing manual schedule messaging remains the correction path.
- Provider acceptance does not prove inbox delivery. Uncertain outcomes and oversized history require operator review.
- Production remains disabled. Before any rollout, run the complete emulator and regression matrix with zero skipped required scenarios, resolve the three known full-server failures or establish a fresh unrelated baseline, validate provider policy and sender configuration, verify the existing processor runner, review/deploy the required index through the normal release process, and complete a separately authorized controlled demo. No index deployment, production send, production configuration, or worker setup is authorized by this task.

## Phase 5B verdict and Phase 5C readiness

**Phase 5B verdict: INCOMPLETE.** The implementation and contracts are present, but the required Firestore emulator workflow and retained Phase 3D/4B/5A regression matrix could not be executed because this environment has no Java runtime. Notification integrity and recovery therefore do not have the required end-to-end verification evidence.

**Phase 5C recommendation: NOT READY.** Revisit only after the focused and retained emulator matrix passes with no skipped required cases, the full-server baseline is rerun, and the remaining response-workflow relationship is reviewed against the resulting evidence.
