# Phase 5C: Upcoming service reminders

## Architecture

Phase 5C adds `upcoming_service_reminder` as a separate email purpose in the existing scheduling processor and shared schedule email delivery lifecycle. It reuses `teamSchedulingActions` for durable due work, `notificationIntents` and `notificationDeliveries` for history, shared per-assignment claims, stable provider idempotency, dispatch leases, retry/review states, the existing email renderer, and signed assignment response links. It adds no worker, queue service, or separate delivery owner.

The processor finds currently published schedules with an indexed church/team/date-overlap query and groups their upcoming occurrences using `resolveOccurrenceIdentity`. It does not rely on initial email delivery, monthly cycles, availability forms, or a scan of historical schedules or notification history. Bounded schedule, church, and team pages retain cursors for later runs. Schedule pages explicitly order by end date, start date, and document ID so the persisted cursor exactly matches the query order. Actions are deterministic per church, schedule, logical occurrence, and member. Delivery claims are per member, canonical logical occurrence, and assignment position; initial notifications and confirmation follow-ups keep their own coverage events.

## Settings and authorization

All churches default to reminders disabled and seven calendar days' lead time. A church administrator must explicitly enable the setting after the scheduling automation master and automatic email delivery settings are enabled. The existing server email gate/provider are also required at live dispatch. Published-schedule email and confirmation follow-up settings remain independent. Each team inherits, uses its own one-to-fourteen-day lead time, or opts out. Church and team settings changes retain revision checks, audit records, and activation/deactivation timestamps. Work with a due time before any applicable activation boundary is not backfilled.

## Timing, recovery, and spacing

The due date is the occurrence's authoritative church-local service date minus the configured number of calendar days. The send-time convention is the existing scheduling automation local execution time, defaulting to 09:00. Calendar arithmetic preserves local wall time through DST. A nonexistent wall time in a spring-forward gap produces no automatic due instant and is held for review; a repeated wall time in a fall-back fold resolves to the shared earlier instant.

New schedules first observed after their due time are not caught up. Assignment creation is recorded per occurrence and position in `primaryAssignmentCreatedAt`; new or reassigned holders are stamped, unchanged cells retain their timestamp, and legacy assignments with no timestamp remain unknown. A schedule-wide `updatedAt` is never used to infer when an individual assignment was created, so unrelated responses and edits do not suppress an otherwise eligible late recovery. New assignment work first observed after due is skipped.

Future, unattempted actions follow current authorized timing. A lead-time, team inheritance/override, or local execution time change refreshes `dueAt`, `nextAttemptAt` for retryable work, lead days, local send time, settings revisions, timing timestamps, and delivery deadline together. If a timing edit moves a previously future due instant into the past, the action is skipped without catch-up. If the timing edit happens after the action's original due instant, already-due work retains that due instant and follows its recovery window. Actions with a provider dispatch attempt are not retimed.

The useful delivery deadline is the earlier of `dueAt + 72 hours` and the earliest service start in the logical occurrence group. Both endpoints are exclusive for starting a new provider request: no call begins at or after that deadline, or at or after service start. The operation checks this before preparing/sending, after claims, in the final dispatch transaction, and immediately before calling the provider. Retryable work and 24-hour spacing delays that would resume at or after the deadline are suppressed. Existing sent, unknown, and review-required provider outcomes remain authoritative and are preserved after the deadline.

Related accepted automatic emails use a 24-hour spacing rule: wait until the 24-hour mark if the service remains more than 24 hours away; otherwise suppress. Preparation and the final Firestore dispatch transaction re-read current assignment coverage for the current volunteer, schedule, logical occurrence, and cell. Initial-email intents are filtered by church, schedule, recipient, purpose, and channel with a 100-intent safety limit; initial and follow-up ledger rows are then read by stable coverage IDs, capped at 200 reads. Exceeding either genuine per-volunteer limit creates an actionable review-required reason. Immutable `acceptedMembers` ledger evidence remains valid across later failed/uncertain attempts and reassignment, while another volunteer's timestamp cannot affect spacing. Confirmation follow-up actions sort ahead of service reminders when both are due in one processor run.

## Recipient, grouping, and response rules

Accepted assignments may qualify without any initial email. Pending assignments need durable provider-accepted initial assignment-email evidence for that member and position. Pending positions without evidence, declines, guests, shadows, past/invalid occurrences, inactive/archived volunteers, stale team membership, disabled preferences, and unusable current email contacts do not receive reminders. Linked accounts and church membership are rechecked when present; accountless active roster members use the same personal signed response route.

One message groups all eligible positions for one member in one schedule and canonical logical occurrence. Positions are not grouped by email address; shared addresses keep separate volunteer identities and payloads. Combined service aliases use their canonical occurrence identity. Confirmed positions display **Confirmed** with View Assignment. Pending positions display **Confirmation needed** with Review & Respond. Every message contains only that volunteer's positions, church/team/service/time details, and personalized signed link. No send changes, infers, or resets an assignment response.

## Schedule edits and delivery integrity

Before delivery and again in a Firestore transaction immediately before a provider call, the operation rechecks current church/team authorization and activation boundaries, schedule scope and publication, church timezone, logical occurrence identity/time/service content, current primary holder, roster and linked-account status, current contact and preference, position ownership/labels, response status, intent/action/coverage claims, sending lease, and rendered subject/body/HTML fingerprint. A response decline or other eligibility change before the dispatch fence suppresses the unsent message. A receipt after a provider call is authoritative and reconciled without changing response state.

Unsent actions are refreshed for the current assignment set and timing only while still before their original due time. If a date move, grouping change, removal, unpublication, or reassignment makes the action's logical occurrence or ownership stale, it is suppressed; the existing manual schedule update workflow handles the change. Per-position accepted reminder coverage is retained under canonical occurrence/member/position keys so an accepted message does not replay on repeated processing or republishing. Expired pre-dispatch claims can be recovered. An uncertain provider outcome, missing receipt, exhausted retry window, or post-attempt content/destination change stays visible for review rather than being resent blindly.

## Operator visibility

Scheduling Automation exposes whether reminders are enabled, the current lead time and activation boundary, plus a bounded activity summary for the past and next 30 days. It separates queued/accepted/suppressed message counts from position counts and reports retryable and review-needed messages, next due time, and common reasons. Provider acceptance is explicitly not represented as inbox delivery. Schedule Messages identifies this purpose separately from initial notifications and confirmation follow-ups.

## Firestore query and indexes

Discovery queries `teamSchedules` by `churchId`, `teamId`, `endDate >= church-local today`, and `startDate <= today + 14 days`, ordered by `endDate`, `startDate`, and document ID; the existing `teamSchedules` composite index serves that query. It reads no notification history during discovery. Each run examines at most 100 schedules per team page and persists the last processed composite cursor; later pages resume on later runs, and the summary reports deferred pages. The fourteen-day overlap horizon includes the maximum supported lead time. Per-recipient delivery history reads only relevant initial-email intents and stable initial/follow-up coverage rows under the limits above; unrelated recipients and other purposes do not consume the cap. Due actions use the existing scoped indexed `teamSchedulingActions` queries with action type and due/retry/lease time. The new reminder-summary, reminder-discovery, and scoped initial-email history indexes are declared in `firestore.indexes.json`; production index deployment was not performed.

The original Phase 5C baseline counted **41 Firestore document reads** for one live, accepted, one-position recipient (19 direct gets and 22 transaction reads). After current related-coverage and deadline fencing, the same instrumented case counted **45 reads** (22 direct gets, 23 transaction reads, and 0 returned query documents). This includes missing point reads and excludes fixture setup/cleanup. The 220-record history case still delivered successfully because the records belonged to other volunteers/purposes; its scoped query did not read those 220 documents. Larger messages add targeted position and coverage reads and transaction reads per claimed position, with an 80-position per-message safety limit. Processor pages and transaction read counts remain bounded.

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

Full client regression command:

```powershell
npm.cmd test --prefix client -- --runInBand --watch=false
npm.cmd run type-check --prefix client
npm.cmd run lint:check --prefix client
npm.cmd run build --prefix client
```

Final results:

| Check | Result |
| --- | --- |
| Focused reminder policy, email, and Firestore cases | **38 passed, 0 failed, 0 skipped** under the Firestore emulator. This includes timing refreshes, late recovery, schedule pagination, identity/privacy, response eligibility, current related-email coverage, dispatch deadlines, idempotency, and read-count cases. |
| Full server suite under Firestore emulator, including Phase 3D/4B/5A/5B regressions | **1,752 passed, 0 failed, 2 skipped** (1,754 total; exit 0). Skips require Firebase Admin credentials for `createCustomToken`, and cover a Phase 3B path whose Firestore delivery behavior is covered by emulator tests. |
| Relevant client scheduling and public response/My Schedule tests | 115 passed across 5 suites. |
| Full client Jest suite | **10,127 passed, 13 failed** (10,140 total; 828 suites passed, 5 failed). The same five legacy suites recorded in Phase 5B failed: `store.test.ts`, `itemListSlice.test.ts`, `outlineHistoricalRevisions.integration.test.tsx`, `TeamsAndServices.test.tsx`, and `outlineCrossDeviceSync.pouch.test.ts`. |
| Client type-check, lint, production build | All passed. The build reports the existing `javascript:alert(1)` CSS URL warning, a dynamic/static import notice, and large-chunk warnings. |
| Changed JavaScript syntax checks, Firestore index JSON parse, and `git diff --check` | All passed. Git reported line-ending conversion warnings; no whitespace errors. |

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

**Phase 5C verdict: complete.** The focused emulator matrix and full server suite passed; the two full-suite skips require Firebase Admin credentials or refer to a legacy path covered by the emulator suites. **Phase 6 development readiness: ready to begin.** The 13 client failures are the same five legacy suites already tracked in Phase 5B and do not block Phase 6 development. **Production rollout readiness: not yet cleared** pending staging/provider validation, security and operations review, and index deployment.
