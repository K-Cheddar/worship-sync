# Phase 5C: Upcoming service reminders

## Architecture

Phase 5C adds `upcoming_service_reminder` as a separate email purpose in the existing scheduling processor and shared schedule email delivery lifecycle. It reuses `teamSchedulingActions` for durable due work, `notificationIntents` and `notificationDeliveries` for history, shared per-assignment claims, stable provider idempotency, dispatch leases, retry/review states, the existing email renderer, and signed assignment response links. It adds no worker, queue service, or separate delivery owner.

The processor finds currently published schedules with an indexed church/team/date-overlap query and groups their upcoming occurrences using `resolveOccurrenceIdentity`. It does not rely on initial email delivery, monthly cycles, availability forms, or a scan of historical schedules. Bounded schedule, church, and team pages retain cursors for later runs. Actions are deterministic per church, schedule, logical occurrence, and member. Delivery claims are per member, canonical logical occurrence, and assignment position; initial notifications and confirmation follow-ups keep their own coverage events.

## Settings and authorization

All churches default to reminders disabled and seven calendar days' lead time. A church administrator must explicitly enable the setting after the scheduling automation master and automatic email delivery settings are enabled. The existing server email gate/provider are also required at live dispatch. Published-schedule email and confirmation follow-up settings remain independent. Each team inherits, uses its own one-to-fourteen-day lead time, or opts out. Church and team settings changes retain revision checks, audit records, and activation/deactivation timestamps. Work with a due time before any applicable activation boundary is not backfilled.

## Timing, recovery, and spacing

The due date is the occurrence's authoritative church-local service date minus the configured number of calendar days. The send-time convention is the existing scheduling automation local execution time, defaulting to 09:00. Calendar arithmetic preserves local wall time through DST. A nonexistent wall time in a spring-forward gap produces no automatic due instant and is held for review; a repeated wall time in a fall-back fold resolves to the shared earlier instant.

New schedules first observed after their due time are not caught up. New assignment work first observed after due is also skipped. An already queued action retains its due time when timing settings change; an action not yet due is refreshed using the current lead time. A missed invocation can recover an existing action for up to 72 hours after due, provided the service has not started. Services that have started are never sent. Related accepted automatic emails use a conservative 24-hour spacing rule: wait until the 24-hour mark if the service remains more than 24 hours away; otherwise suppress the reminder.

## Recipient, grouping, and response rules

Accepted assignments may qualify without any initial email. Pending assignments need durable provider-accepted initial assignment-email evidence for that member and position. Pending positions without evidence, declines, guests, shadows, past/invalid occurrences, inactive/archived volunteers, stale team membership, disabled preferences, and unusable current email contacts do not receive reminders. Linked accounts and church membership are rechecked when present; accountless active roster members use the same personal signed response route.

One message groups all eligible positions for one member in one schedule and canonical logical occurrence. Positions are not grouped by email address; shared addresses keep separate volunteer identities and payloads. Combined service aliases use their canonical occurrence identity. Confirmed positions display **Confirmed** with View Assignment. Pending positions display **Confirmation needed** with Review & Respond. Every message contains only that volunteer's positions, church/team/service/time details, and personalized signed link. No send changes, infers, or resets an assignment response.

## Schedule edits and delivery integrity

Before delivery and again in a Firestore transaction immediately before a provider call, the operation rechecks current church/team authorization and activation boundaries, schedule scope and publication, church timezone, logical occurrence identity/time/service content, current primary holder, roster and linked-account status, current contact and preference, position ownership/labels, response status, intent/action/coverage claims, sending lease, and rendered subject/body/HTML fingerprint. A response decline or other eligibility change before the dispatch fence suppresses the unsent message. A receipt after a provider call is authoritative and reconciled without changing response state.

Unsent actions are refreshed for the current assignment set and timing only while still before their original due time. If a date move, grouping change, removal, unpublication, or reassignment makes the action's logical occurrence or ownership stale, it is suppressed; the existing manual schedule update workflow handles the change. Per-position accepted reminder coverage is retained under canonical occurrence/member/position keys so an accepted message does not replay on repeated processing or republishing. Expired pre-dispatch claims can be recovered. An uncertain provider outcome, missing receipt, exhausted retry window, or post-attempt content/destination change stays visible for review rather than being resent blindly.

## Operator visibility

Scheduling Automation exposes whether reminders are enabled, the current lead time and activation boundary, plus a bounded activity summary for the past and next 30 days. It separates queued/accepted/suppressed message counts from position counts and reports retryable and review-needed messages, next due time, and common reasons. Provider acceptance is explicitly not represented as inbox delivery. Schedule Messages identifies this purpose separately from initial notifications and confirmation follow-ups.

## Firestore query and indexes

Discovery queries `teamSchedules` by `churchId`, `teamId`, `endDate >= church-local today`, and `startDate <= today + 14 days`, ordered by `endDate` and `startDate`; the existing `teamSchedules` composite index serves that query. Per schedule, reminder discovery reads at most 201 notification intents (holds work for review above 200), examines at most 100 indexed schedule documents per page, and persists page cursors. Due actions use the existing scoped indexed `teamSchedulingActions` queries with action type and due/retry/lease time. The new reminder-summary and reminder-discovery indexes are declared in `firestore.indexes.json`; production index deployment was not performed.

The focused emulator instrumentation counted **41 Firestore document reads for one live, accepted, one-position recipient**: 19 direct document gets and 22 transaction document reads; the scenario issued no audience query. This measurement counts lookup attempts, including missing point reads, and excludes fixture setup/cleanup. Larger messages add targeted position and coverage reads and transaction reads per claimed position, with an 80-position per-message safety limit. Processor pages and transaction batch limits are bounded.

## Verification

The documented Windows emulator environment uses the Android Studio Java runtime and only the Firebase demo project:

```powershell
$env:XDG_CONFIG_HOME = Join-Path (Get-Location) '.firebase-cli-appdata'
$env:DOTENV_CONFIG_PATH = 'NUL'
$env:CI = '1'
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
Remove-Item Env:DEBUG -ErrorAction SilentlyContinue
firebase.cmd emulators:exec --only firestore --project demo-worshipsync "node --import tsx --test --test-concurrency=1 server/schedulingUpcomingServiceReminderPolicy.test.js server/schedulingUpcomingServiceReminderEmail.test.js server/schedulingUpcomingServiceReminder.firestore.test.js"
```

Full server regression command:

```powershell
firebase.cmd emulators:exec --only firestore --project demo-worshipsync "npm.cmd run test:server"
```

Required results are recorded after the final run:

| Check | Result |
| --- | --- |
| Focused reminder policy, email, and Firestore cases | 23 passed, 0 failed, 0 skipped under the Firestore emulator. The separate settings API activation/team timing test passed (1/1) under the emulator. |
| Full server suite under Firestore emulator, including Phase 3D/4B/5A/5B regressions | 1,737 passed, 0 failed, 2 skipped (1,739 total). Skips require Firebase Admin credentials for `createCustomToken`, and cover a Phase 3B path whose Firestore delivery behavior is covered by emulator tests. |
| Relevant client scheduling and public response/My Schedule tests | 115 passed across 5 suites. |
| Five-suite Phase 5B client regression baseline | 430 passed; the same 13 failures across 5 suites previously recorded as unrelated to Phase 5C remain. |
| Client type-check, lint, production build | All passed. The build emitted CSS URL and large-chunk warnings. |
| Changed JavaScript syntax checks, JSON index and release-note parse, and `git diff --check` | All passed. Git reported line-ending conversion warnings; no whitespace errors. |

## Controlled demo

Use an isolated staging church, test roster members, and test inboxes only:

1. Confirm the staging server email gate/provider are configured. Enable the scheduling master and automatic email delivery, but leave published-schedule notifications and confirmation follow-ups off.
2. As a church administrator, review the seven-day default, enable upcoming reminders, and set one test team to a shorter lead time. Set another team to opt out.
3. Create one manually scheduled future occurrence and one generated recurring occurrence. Include an accountless member with an accepted position, a pending position with accepted initial-email evidence, and a pending position without it. Publish manually.
4. Run processor `dry-run` and confirm no writes. Run `execute` and confirm durable actions/intents with no provider calls. Review the operator summary and message history.
5. In staging only, run `live`; inspect grouped per-member content and links, accepted/confirmation-needed labels, skipped reasons, and provider acceptance counts. Test the signed response link and My Schedule; verify the response is unchanged by sending.
6. Repeat processing, then test an overlapping invocation, a response decline, reassignment, a time move, and unpublication before dispatch. Confirm accepted coverage does not replay and automatic SMS remains absent.

## Limitations and rollout

- The service-timezone and saved occurrence instant must be valid; DST-gap local send times are held for review.
- A reminder action is capped at 80 assignment positions. Oversized or ambiguous work is held for review.
- No automatic rescheduling/assignment-change message, automatic SMS, replacement invitation, leader escalation, schedule publication, or schedule worker is added.
- Phase 5C delivery does not prove inbox delivery. Production activation, provider validation, security/operations review, and index deployment remain separate release steps.

**Phase 5C verdict: complete.** The focused emulator matrix includes response-eligibility, final dispatch fencing, identity/privacy, idempotency, recovery, and read-count scenarios with no skips. **Phase 6 readiness: pending** the existing client regression follow-up and the separate staging/provider/index rollout checks described above.
