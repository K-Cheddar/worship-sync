# Scheduling Cycles Contract

**Contract status:** Availability email delivery, automated draft preparation, opt-in email notifications after manual schedule publication, and disabled-by-default assignment confirmation follow-ups are implemented behind independent settings and existing server/environment gates. Phase 5B emulator verification, production activation, index deployment, and a real-church demo remain separate steps.

**Approval source:** Product-owner request, “WorshipSync — Phase 2: Scheduling Cycles and Automation Settings,” supplied 2026-11-23.

**Phase 5B approval:** Product-owner request, “WorshipSync — Phase 5B: Automated Assignment Confirmation Follow-ups,” supplied 2026-11-30.

**Last reviewed:** 2026-11-30

## Purpose

A scheduling cycle coordinates the existing availability and team-schedule workflows for one church, team scope, and service period. It gives administrators a durable, reviewable timeline for future scheduling automation while preserving the current manual workflow.

## Operator workflow

Church administrators configure monthly church-wide defaults in the existing Teams and Services settings area. A team leader may inherit those defaults, customize the team’s timing, or disable cycle planning for a team they manage. A chronological preview shows the target period, calculated local dates and times, future planned actions, and the manual publication step. The existing Teams schedule workspace may show a compact summary for its selected period.

Saving timing settings or viewing a preview does not activate processing. The church automation master, automatic form creation, automatic draft preparation, automatic email delivery, and automatic SMS delivery remain independent. Existing churches default to draft preparation and published-schedule email disabled. Published-schedule email requires explicit administrator confirmation, the church master and email settings, the server environment gate, and a team that inherits rather than opts out. Automatic SMS remains disabled. Manual schedule and SMS workflows remain available.

## Expected behavior

- Scheduling is monthly in this first phase. The data model leaves room for additional period types without changing the identity of existing monthly cycles.
- Church administrators own church-wide defaults. Only an appropriately authorized manager for a specific team can change that team’s override.
- Timing settings resolve to inherited church defaults, a team-specific customization, or disabled cycle planning. Draft preparation has a separate team override that inherits or opts out; it cannot bypass the church master switch. Existing teams default to inheritance; automatic preparation defaults off at the church.
- A cycle snapshots its effective settings, church timezone, configuration revision, period, and planned actions. Later settings changes affect future cycles only. An existing cycle’s timeline is not silently recalculated.
- A cycle has a stable identity derived from church, scheduling scope, and period. Repeated or concurrent ensure operations reuse one durable Firestore record.
- Cycle state and individual action state are separate. A short-lived processor can claim due actions and record durable results. The availability request action creates or safely reuses a form and personalized recipients; initial requests, nonresponder reminders, leader summaries, and draft-ready notifications use durable email intents and record provider acceptance.
- Automatic draft preparation is a separate durable action. It can run with form creation and email delivery disabled, after the saved availability response deadline, using current occurrence-scoped roster answers, Time Off, serving frequency, recurring availability, active team/position eligibility, and the same Auto-fill planner as the manual workspace. Unanswered availability remains neutral under current manual Auto-fill rules. No associated form is required; existing roster occurrence answers remain the source of explicit availability. The action records a concise saved result and is idempotent.
- Draft preparation creates or reuses the existing `teamSchedules` document, adds only empty assignment cells, and leaves existing assignments untouched. Multiple owners, ambiguous occurrence identity, changed staffing shape, and unsafe overlaps are held for review. A transactional action fence and assignment-batch checks prevent a stale worker from writing after claim recovery or publication. A completed partial draft is successful and reports open positions.
- A separate draft-ready notification action can retry delivery without rerunning preparation. It rechecks team authorization, account status, contact, preference, cycle, and unpublished schedule before dispatch. Uncertain provider outcomes are held for review. The email says the schedule is a draft and links to its authenticated workspace. Publication remains manual; draft preparation does not expose assignments to volunteers or trigger assignment confirmations or reminders.
- Automatic SMS remains disabled. Phase 5A adds a separate opt-in email action only after a leader manually publishes a schedule; it does not publish schedules, send automatic SMS, send confirmation follow-ups, or send service reminders.
- Phase 5B adds a separate, explicitly enabled one-time email follow-up for assignments whose initial schedule email was accepted by the provider. Follow-ups remain off for new and existing churches until an administrator enables them; the church automation master, automatic email switch, server environment gate, and team inheritance/custom timing/opt-out still apply. Enabling any other scheduling automation does not enable follow-ups.
- The follow-up delay defaults to three church-local calendar days after the provider’s initial acceptance time, configurable from one to fourteen days. The due instant is the first instant of the target local calendar date, including across DST. Work is created atomically with the accepted receipt, only when the schedule publication, initial provider acceptance, and follow-up configuration fall within the current activation boundaries. Previews, prepared intents, `sentAt`, and uncertain provider outcomes create no follow-up work; historical deliveries are not backfilled.
- Follow-ups group only a volunteer’s currently assigned, unanswered, upcoming primary slots for one schedule. Current assignment ownership, accepted/declined answers, contact, account, preferences, publication, settings, and provider gates are checked again before dispatch. The existing signed assignment response page is the single “Review & Respond” action. Sending never changes an assignment response; the email is distinct from `assignment_confirmation`, which remains the existing post-response message.
- Follow-up actions and email intents use separate stable purpose identities, per-volunteer assignment coverage, the existing email claim/retry/receipt ledger, and the existing scheduling processor. Dry run is read-only, execute prepares durable work without provider calls, and live dispatches only after current revalidation. Uncertain outcomes and expired claims remain visible for review. No automatic SMS, service reminder sequence, or extra worker is added.
- The server is authoritative for validation, timezone conversion, authorization, persistence, and configuration revisions. Browser Firestore access remains denied by the existing rules.
- If cycle settings or preview data cannot load, the ordinary Teams scheduling workflow remains available.

## Timing policy

The initial request is planned 14 calendar days before preparation, the nonresponder follow-up 3 calendar days after the request, and the leader summary 3 calendar days after the follow-up. The preparation day is configurable in the preceding month. The volunteer response deadline is independently configurable from 1–14 calendar days before preparation, defaults to three days, and is not the leader-summary date. Validation ensures the request, follow-up, and summary occur before the response deadline, leaving volunteers time to respond and leaders time to prepare.

The local execution-time default is 9:00 AM in the church timezone. Relative offsets use local calendar-day arithmetic. A configured preparation day that is absent from a month clamps to that month’s final day. The planner must produce deterministic local dates and UTC instants and must not use the browser or server timezone.

## Important scenarios

| Scenario | Confirmed expected behavior | Current implementation or test evidence | Status / open question |
| --- | --- | --- | --- |
| Existing church with no new configuration | Manual scheduling continues; all automation is opt-in, including assignment confirmation follow-ups. | Current schedule workflow and team schedules are independent of this contract. | Confirmed by current request. |
| Team without an override | Effective settings inherit church defaults. | Revisioned team settings resolve to the latest church defaults. | Implemented. |
| Team manager changes an override | Server verifies team-scoped edit authority and church ownership. | Existing `requireTeamsEditForTeamSession` authorization helper guards team settings writes. | Implemented. |
| Church defaults change | Future cycles use new settings; existing cycle snapshots remain unchanged. | Cycle ensure snapshots the effective settings and revision; deterministic existing cycle IDs are reused without recalculation. | Implemented. |
| Preview is opened or recalculated | It has no operational side effects. | Preview calls the planner directly and does not invoke forms, notification, or schedule mutation handlers. | Implemented. |
| Response deadline | Configurable from 1–14 calendar days before preparation; defaults to three days and remains distinct from the leader-summary date. | The planner validates the timing sequence and snapshots the configured value. | Implemented; default confirmed by product owner on 2026-11-24. |
| DST transition at configured local execution time | Conversion is deterministic in the church timezone and reports an invalid local time rather than silently using another timezone. | Existing occurrence helpers define church-local service dates and have explicit gap/fold handling. | Confirm exact planner policy in implementation tests. |

## Product decisions

- **Question/problem:** How should the response deadline preserve time for leaders to prepare?
- **Approved behavior:** Make the deadline configurable; use three calendar days before preparation by default.
- **Why:** Churches can select a response window that fits their preparation needs while retaining a sensible default.
- **Approval source/date:** Product owner confirmation on 2026-11-24.
- **Affected workflow/contract:** Scheduling Cycles settings and timeline preview.

## Implementation references

- Entry point: Existing Teams and Services settings and the Teams schedule workspace.
- Implementation: `server/schedulingCycles.js`, `server/schedulingCycleHandlers.js`, `client/src/pages/Teams/components/SchedulingAutomationPanel.tsx`.
- Tests: `server/schedulingCycles.test.js`, `server/schedulingCycles.firestore.test.js`, `server/teamsApi.test.js`, and `client/src/pages/Teams/components/SchedulingAutomationPanel.test.tsx`.

## Technical design notes

- Reuse `teamSchedules`, `teamIntakeForms` with purpose `team_availability`, personalized `teamIntakeRecipients`, `notificationIntents`, church service timezone, and existing schedule-period utilities. Automatic form creation and email delivery are separate durable actions. The email action uses the existing Resend wrapper and availability email template; manual SMS behavior is unchanged.
- Store church defaults and team overrides as revisioned server-owned settings. Store cycles and planned actions with deterministic IDs in dedicated Firestore collections and create them transactionally.
- Keep cycle reads church-scoped and period-targeted. Processor due-action, intent reconciliation, schedule ownership, and conflict queries use the indexes declared in `firestore.indexes.json`; deploy required index changes before scheduled production use. Keep browser rules closed.
- No broad schedule scans are introduced for draft preparation. The operation bounds team positions, schedules, roster members, qualification levels, and cross-team conflict candidates; it holds oversized inputs for leader review.
- No Heroku Scheduler or worker is configured. Operators can run the short-lived CLI against scoped demo data; production delivery remains disabled until the environment and church gates are deliberately configured.

## Phase 3 activation and execution boundary

The Phase 3 request supplied on 2026-11-24 authorizes a short-lived processor for automatic availability form creation and initial email delivery. Timing configuration remains separate from four activation controls: church master automation, automatic form creation, automatic email delivery, and automatic SMS delivery. Existing churches and newly saved timing settings remain disabled. Only a church administrator can change the first three. Activation is revision-safe and audited; enabling a started period requires review of the selected timeline. The environment gate `SCHEDULING_AUTOMATION_EMAIL_ENABLED=true` and Resend configuration are also required before live email. Team overrides can disable their own scope but cannot bypass the master switch. Automatic SMS remains disabled.

The processor can ensure the next four monthly cycles, using deterministic cycle and action identifiers and transactional cycle creation. It snapshots settings and church timezone once and does not rewrite an existing timeline. Global discovery now continues through church and team pages using revision-checked cursors; each run examines at most 100 church settings, 50 teams per church, and 250 team scopes within an eight-minute budget. Existing cycles do not consume the cycle-creation budget. Scoped runs and dry runs do not write global cursor state. A malformed church or team configuration is recorded as a scoped skip so other scopes can continue.

Due actions are discovered independently from cycle discovery. Pending, retryable, and expired-claim records use separate indexed queries; a cycle-scoped command reads that cycle's deterministic action IDs. Claims use a unique token, owner, expiry, and attempt counter. The worker renews the five-minute claim lease while it runs, and finalization still checks the token and current lease. Form creation remains idempotent by cycle-based form identity, and retryable failures preserve their retry time, attempt count, and failure classification when the cycle is rediscovered.

Request timing uses one shared policy for processor dry runs and the settings preview. On-time execution, including a delay of up to 24 hours after the planned local execution instant, honors the saved response window even when it is shorter than seven days. A request more than 24 hours late is eligible only when the start of the date after the church-local deadline is at least seven calendar dates after the current church-local date. Otherwise it is held for leader review. The response window still expires at the first instant of the local date after the deadline date, including DST changes.

The first operation creates or reuses a dedicated `team_availability` form with only availability fields. It selects occurrences with the existing schedule-period and grouped-service helpers, compares date-scoped canonical identities, and holds ambiguous scope for review. Historical grouped membership is not inferred from current service configuration. A stable cycle-based form identity and shared church/team form-creation guard recover interrupted or concurrent creates; an exact manual form may be reused, while competing or ambiguous overlap is held for review. The transaction validates a winning form before reuse, including church/team/cycle/operation identity, period, deadline, occurrence scope, and active/archive state. Personalized recipients are materialized through the existing recipient/token helper; retries reuse valid credentials. Recipient eligibility is independent of email contact. Direct team membership, active member-side membership, and active position assignments share one current-scope check; archived members, teams, and positions are excluded. Reads target the selected team and referenced positions rather than loading the church roster, with bounded results and transactional rechecks.

The response deadline is a church-local calendar date, not an execution timestamp. A November 21 deadline remains open through November 21 and expires when November 22 begins in the church timezone. The processor does not expire forms; the existing form response validator remains authoritative. DST transitions use the first instant of the next local date, which may be 23 or 25 hours after the preceding local date began.

Dry run is read-only. For an eligible availability request it reports whether the scoped form would be created or reused, recipient and email eligibility estimates, missing contact, and preference/account exclusions. It does not create cycles, forms, recipients, tokens, intents, claims, or provider calls. `--execute` ensures cycles, claims due actions transactionally, and creates/reuses forms and recipients; it does not create email intents or call a provider. `--live` is available only when the server gate and Resend are configured; each delivery also rechecks church master/email state, team state, cycle, form, recipient, contact, and preference immediately before dispatch. Live processing can create the separate email action after form creation and pick it up within the same bounded run when capacity remains. Resend retains email idempotency keys for 24 hours and expects the same request payload on retries ([provider documentation](https://resend.com/changelog/idempotency-keys)); retryable provider 429 responses are retried at most three times within that window. A timeout or interrupted `sending` intent becomes uncertain and requires review; it is never blindly resent. Processor action claims stop after five interrupted or failed attempts, then disable the action for leader review.

The [Phase 3D handoff](../automatic-availability-notifications-phase-3d.md) defines activation-boundary and one-time catch-up policy, reminder timing, leader audience and counts, purpose-targeted intent queries, and controlled demo steps. Existing open requests from before email activation require administrator authorization; closed requests and previously accepted notifications never replay. A reminder waits for the full configured interval after initial provider acceptance and is skipped when that interval cannot fit before the response deadline. Response eligibility and form deadlines remain authoritative; the processor never closes a form early. Provider acceptance does not mean inbox delivery. No production email or SMS delivery has been activated, and no Heroku Scheduler job or production index has been configured.

## Phase 4 automatic draft preparation and review

The Phase 4 request supplied on 2026-11-29 authorizes automatic draft preparation and draft-ready email behind explicit settings. Church defaults include `automaticDraftPreparationEnabled`, disabled for existing churches, plus `automaticDraftPreparationActivatedAt`. Team settings include `automaticDraftPreparationMode: inherit|disabled`. Saving timing, enabling availability automation, enabling form creation, enabling email, or ensuring a cycle never opts a church into draft preparation. Disabling and re-enabling records a new boundary; future eligible cycles use the new boundary, while started or pre-boundary cycles require one-time administrator authorization. That authorization targets the durable preparation action and never resets assignments or completed evidence.

Preparation uses the cycle's existing church-local configured preparation date and waits for both that date and the response deadline. The period must remain current, and an existing published schedule prevents automatic changes. Form creation and email delivery are not prerequisites. When no cycle-associated form exists, current `teamRosterMembers.serviceAvailability` values matching the current logical service occurrence are used; manual occurrence answers are therefore supported. Missing answers remain neutral, matching manual Auto-fill. The existing recurring availability, serving frequency, Time Off, position eligibility, workload/fairness ranking, grouped occurrence and cross-team conflict rules remain shared with manual Auto-fill. Time Off and explicit unavailable answers remain hard exclusions. The current member preference fields are read from the existing roster model; no new preference settings or migration are introduced.

The server module `server/schedulingDraftPreparation.js` calls the extracted `client/src/pages/Teams/schedule/scheduleAutoFill.ts` domain planner. It generates service occurrences and position requirements with the existing schedule period utilities, persists through the existing schedule ownership operation, then applies only empty-cell proposals with the existing revision-safe assignment batch mutation. Transactions recheck the active team, church/team/cycle gates, unpublished state, claim token, staffing shape, current position and volunteer eligibility, Time Off, availability, and assignment conflicts. The mutation persists cycle schedule association with the draft. A repeat reuses the deterministic generated-period schedule and counts existing assignments instead of clearing or regenerating them. Ownership ambiguity and unresolvable conflicts require review.

The preparation result records schedule created/reused, ID, occurrence and required-position counts, preserved and generated assignments, remaining open positions, and manual publication. Unfilled slots are not a processing failure. `dry-run` calls the same planner read-only and reports create/reuse estimates, existing assignments, proposed fills, blockers, and manual-publication policy without creating a claim or schedule. `--execute` can prepare the draft but cannot dispatch email. `--live` can separately dispatch the draft-ready notification only after preparation and both email gates. A 429 retry reuses the same durable intent and provider idempotency key; an uncertain result is held, not resent. Notification retries never invoke Auto-fill again.

Phase 4B (product-owner request, 2026-11-29) requires the draft-ready action to match the current church email activation boundary immediately before every provider call. A historical action needs explicit administrator catch-up for that boundary. Catch-up can continue a partially delivered action with conclusive delivery history. Recipients with an accepted receipt retain that receipt, and unresolved attempts require review. Each dispatch checks the current action and send claims, unpublished and unarchived status, church and team settings, leader permissions, account, contact, and preference. Intents are reconciled by operation even when their recipients leave the current audience. Obsolete unsent intents are suppressed. A receipt that arrives after recovery is accepted only for the same attempt.

Preparation and assignment conflict checks use indexed date overlaps and direct occurrence ownership lookups. Dated legacy schedules still use canonical occurrence matching, including saved occurrence keys and grouped services. Concurrent creation and assignment writes recheck the relevant schedule scope in Firestore transactions. Saved staffing changes invalidate a stale assignment plan, and current service requirements are refreshed immediately before each write step. [Phase 4 verification](../testing/phase4-automated-draft-preparation.md).

The review timeline distinguishes planned, in-progress, completed, skipped, retry-pending, and review-required actions; it shows the actual preparation result and links directly to the saved schedule. The panel explicitly states publication stays manual. To recover historical cycles or a missed invocation, administrators can authorize one eligible preparation action from the cycle timeline. This is a one-time durable authorization, not a generic reset.

Controlled demo sequence: configure church timing, keep the church master and email gates deliberate, enable automatic preparation, preview a cycle, and run the scoped `--execute` command below against emulator/demo data. If testing delivery, use only mocked or controlled email accounts, enable the church email gate and server email gate, then use `--live`. Submit representative availability first when the demo needs explicit answers; otherwise unanswered dates are neutral as in manual Auto-fill. Inspect the saved unpublished schedule, edit it in the ordinary workspace, and publish only through the existing leader action.

```powershell
npm run process:scheduling-automation -- --dry-run --church=DEMO_CHURCH_ID --team=DEMO_TEAM_ID --period=2027-01
npm run process:scheduling-automation -- --execute --church=DEMO_CHURCH_ID --team=DEMO_TEAM_ID --period=2027-01 --limit=10
npm run process:scheduling-automation -- --live --church=DEMO_CHURCH_ID --team=DEMO_TEAM_ID --period=2027-01 --limit=10
```

The emulator integration test `server/schedulingAvailabilityEmailIntegration.firestore.test.js` runs a deterministic December 2026 cycle through dry run, draft creation, four shared Auto-fill assignments, separate execute/live modes, a controlled 429 notification retry, idempotent repeat, and manual-publication checks. The same test file retains the Phase 3D end-to-end availability email, reminder, summary, preference-change, deadline, and recipient regressions. This verification does not configure Heroku Scheduler, deploy production indexes, activate production email, or prove a real-church demo.

Emergency disable: disable automatic draft preparation in church settings to prevent new preparation claims, then disable the church automation master to stop future cycle processing; disable email delivery or the server environment gate to stop new email sends. Already accepted notification intents remain durable. In-flight uncertain email results require review. Manual schedule editing and publication continue independently.

## Phase 3D verification resolution

The final Phase 3D review fixes the previously identified stale preference race by reading current account, church membership, team scope, contact, form/recipient scope, submission state, and email preference at dispatch. Reminder processing distinguishes an initial send not yet prepared from a definitive suppression/failure and waits for the configured interval after provider acceptance; it does not complete while initial delivery can still continue and never sends past the response deadline. Delivery reads use bounded pages/concurrency and reuse operation-local roster/submission state for leader summaries, while dispatch authorization remains fresh. Catch-up authorization is limited in the UI and server to explicitly supported activation-history causes; failures and uncertain provider outcomes do not appear as ordinary catch-up work. The controlled emulator scenario still verifies one form, 53 personalized recipients, 52 accepted initial emails, 49 accepted reminders, two leader summaries, no duplicate accepted sends, obsolete-intent suppression, and changed preference/membership suppression. See the [Phase 3D handoff](../automatic-availability-notifications-phase-3d.md) and the emulator test file above.

## Operations and deployment preparation

Run from the repository root:

```powershell
npm run process:scheduling-automation -- --dry-run
npm run process:scheduling-automation -- --execute --church=DEMO_CHURCH_ID
npm run process:scheduling-automation -- --execute --church=DEMO_CHURCH_ID --team=DEMO_TEAM_ID --period=2027-01
npm run process:scheduling-automation -- --execute --cycle=SAVED_CYCLE_ID
```

The CLI accepts only the listed mode flags and `--church=`, `--team=`, `--period=`, `--cycle=`, and `--limit=` values. It rejects empty or duplicate values, unknown arguments, malformed identifiers, a team without a church, a period without church and team, and limits outside 1-100. A supplied filter is checked again inside the claim transaction.

`--execute` is a write mode: it can create cycle records, availability forms, and personalized recipients, but not email intents or provider sends. `--live` can dispatch email only with both delivery gates active and uses the same scoped CLI arguments. Example controlled commands:

```powershell
npm run process:scheduling-automation -- --dry-run --church=DEMO_CHURCH_ID --team=DEMO_TEAM_ID --period=2027-01
npm run process:scheduling-automation -- --execute --church=DEMO_CHURCH_ID --team=DEMO_TEAM_ID --period=2027-01 --limit=10
npm run process:scheduling-automation -- --live --church=DEMO_CHURCH_ID --team=DEMO_TEAM_ID --period=2027-01 --limit=10
```

The `--live` example requires `SCHEDULING_AUTOMATION_EMAIL_ENABLED=true`, `RESEND_API_KEY`, and `RESEND_FROM_EMAIL`, plus the church master and email controls. Use only controlled test addresses. `--limit` must be 1-100 and the default is 100. The processor stops between operations on SIGINT/SIGTERM and on its eight-minute time budget. Structured JSON output contains run/cycle/action identifiers and privacy-safe counts, not recipient tokens, URLs, or contact details.

`firestore.indexes.json` includes the active availability-form overlap query, the existing due-action and targeted recipient queries, and the purpose/channel/state index used for email intent reconciliation. The Phase 3D integration suite exercises initial requests, reminders, summaries, concurrency, response changes, deadlines, and more than 500 unrelated historical SMS rows with a controlled provider. Verify indexes with the Firestore emulator and intended environment before scheduling; this change does not deploy indexes. Review the demo church's dry-run, form/recipient counts, delivery actions, and provider acceptance results. No Heroku Scheduler job or production index deployment is included.

Emergency disable: use **Disable email delivery** first to stop new provider calls; use **Disable automation** to stop form and email actions across the church. The environment gate can also be turned off before the next invocation. A claimed operation rechecks gates before each provider call; uncertain in-flight provider outcomes stay held for review. To recover after interruption, inspect the action and intent states; do not edit claims or retry unknown outcomes by hand. For an end-to-end test, run the mocked-provider Firestore integration test in CI or a local emulator, using a position-assigned volunteer and a member without email. Confirm one scoped form, current recipient access, provider acceptance, no duplicate intent on a repeated run, and no SMS dispatch.

## Product decisions

- **Question/problem:** Should timing settings, cycle creation, or timeline viewing activate recurring actions?
- **Approved behavior:** No. Church-wide availability automation and automatic draft preparation are separate opt-in settings, existing churches default to disabled, and each activation records a boundary timestamp. Team disable and church master disable are enforced independently from timing inheritance.
- **Why:** Routine configuration and preview must not authorize automatic operations or replay historical actions.
- **Approval source/date:** Product-owner Phase 3 request supplied 2026-11-24.
- **Affected workflow/contract:** Church scheduling settings, cycle discovery, and the short-lived automation processor.

- **Question/problem:** Should a church activation setting also enable form creation or email delivery?
- **Approved behavior:** Keep the church master switch, automatic form creation, automatic email, and automatic SMS as separate settings. Email requires a separate deliberate confirmation and the server environment gate; SMS remains disabled.
- **Why:** Churches can prepare forms without sending email, enable email for an existing relevant request, and stop one automation layer without silently activating another.
- **Approval source/date:** Product-owner Phase 3C request supplied 2026-11-24.
- **Affected workflow/contract:** Scheduling automation settings, availability request actions, and initial email delivery.

- **Question/problem:** What may the first processor execute while production delivery remains unapproved?
- **Approved behavior:** `--execute` may prepare cycles, forms, recipients, and eligible unpublished drafts without dispatching email. `--live` may separately deliver initial availability requests, reminders, summaries, and draft-ready leader notifications after server and church gates are enabled. Do not configure a scheduler or activate production delivery as part of this implementation.
- **Reason:** The Phase 3C request authorizes a complete, gated email path and mocked-provider integration while withholding production activation and unattended scheduling.
- **Approval source/date:** Product-owner Phase 3C request supplied 2026-11-24.
- **Affected workflow/contract:** Availability and draft-ready email delivery and processor execution modes.

- **Question/problem:** May the processor generate and publish schedules automatically?
- **Approved behavior:** The processor may create or reuse an unpublished draft after the saved preparation date and response deadline. It reuses manual Auto-fill logic and existing revision-safe schedule mutations. It never publishes, sends assignment confirmations, or notifies volunteers. Leaders review and publish manually.
- **Why:** A useful draft can be prepared consistently while assignments and publication remain under leader control.
- **Approval source/date:** Product-owner Phase 4 request supplied 2026-11-29.
- **Affected workflow/contract:** `prepare_schedule_draft`, draft-ready leader notification, and manual schedule publication.

## Phase 5A automated published-schedule notifications

The current Phase 5A request supplied 2026-11-30 authorizes one grouped initial email per eligible volunteer after an authorized leader manually publishes a schedule. Automatic publication, confirmations, reminders, replacement invitations, automatic SMS, production activation, index deployment, and scheduler configuration are outside this phase.

The church-level `automaticPublishedScheduleNotificationsEnabled` setting defaults off and has its own activation boundary. Only a church administrator can enable it, after the church automation master and existing automatic email setting are active. Team setting `automaticPublishedScheduleNotificationsMode` inherits or opts out. A setting change is revision-safe and audited. Timing saves, cycle creation/preparation, previews, and currently published schedules do not enqueue work. Only a new Draft-to-Published transition reads current settings and writes the durable action in the same publication transaction.

The action uses a stable church/schedule identity, publication boundary, and assignment snapshot. It is discoverable without a cycle and is recovered by the existing bounded processor. `dry-run` reads only; `execute` persists recipient intents but never calls the email provider; `live` rechecks church/team scope, all activation boundaries, publication, assignments, account/roster, contact, preference, email environment/configuration, action claim, and response-link expiry before sending. It uses stable recipient/member/email/slot identities, a stable provider idempotency key for that exact slot set, shared email lifecycle helpers, and per-assignment delivery coverage. Preview intents and schedule `sentAt` do not count as accepted sends. Uncertain outcomes are held for review. Manual sends remain authorized when automatic settings are disabled and share transactional claims for the intent and each uncovered slot; an action fence serializes manual and automatic work while the action is active. Repeated Send requests do not replay an uncertain outcome, and late provider receipts from the original claim remain authoritative.

Automatic recipients are current primary roster assignments with usable email; members do not need a linked WorshipSync account. Automatic guest email remains excluded, while manual email preserves its existing support for reachable schedule guests. Shadows, inactive/archived members, inactive linked accounts, disabled assignment-email preferences, and missing email contacts are not automatically sent; skipped recipients remain visible in durable history. A member’s email groups only their upcoming assigned slots; saved occurrence instants determine whether a service is upcoming, and a missing or malformed instant is skipped. The valid church timezone formats service times and is required; it never falls back. Accountless roster volunteers use the existing signed response link, while signed-in volunteers retain My Schedule and existing responses. Schedule edits after publication suppress queued stale content and remain on the manual update workflow. Unpublishing cancels unsent work but does not hide an unresolved send; late provider acceptance is retained. Republishing does not create a second logical identity or reset responses. No historical catch-up occurs.

The operation performs bounded reads (200 recipients, 400 actual assignment cells, 500 intents) and bounded provider dispatch per run. Manual Send applies the same audience/slot limits, caps each request at 12 recipient groups, and limits provider concurrency to four. One coverage claim or acceptance transaction touches at most 402 documents. Before stabilization, each recipient dispatch reloaded the full audience; it now reads the audience once and performs targeted recipient/position refreshes at dispatch. Durable intents are reconciled independently of the current audience. Over-limit work is parked before dispatch; leaders should split the schedule or reduce the audience before retrying. The processor uses existing `teamSchedulingActions` due-action indexes, a single-field `operationId` intent query, and the existing schedule history composite index `(churchId, sourceId, sourceType, createdAt)`; no production index deployment is authorized.

See the [Phase 5A verification report](../testing/phase5a-published-notifications.md) for the actual scenario matrix, focused test results, controlled demo and remaining rollout requirements.

- **Question/problem:** Should a published schedule automatically notify volunteers?
- **Approved behavior:** Only after explicit church administrator activation and a real manual Draft-to-Published transition, send grouped assignment email through the existing bounded processor. Keep the team opt-out, automation master, email setting, server gate, history and response link safeguards; never send historical catch-up or automatic SMS.
- **Why:** Leaders retain control of assignments and publication while opting into prompt volunteer notice.
- **Approval source/date:** Product-owner Phase 5A request supplied 2026-11-30.
- **Affected workflow/contract:** Scheduling Automation settings, manual schedule publication, assignment email, Schedule Messages history and volunteer responses.
