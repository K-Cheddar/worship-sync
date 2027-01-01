# Team Scheduling Contract

## Volunteer schedule read boundaries

- Member schedule reads that supply an explicit date range query schedules by church and overlapping saved period dates before occurrence joins. The initial My Schedule summary returns only the volunteer's assignment rows and plan-availability flags. Opening a service performs an occurrence-targeted roster read; opening its Service plan tab performs an occurrence-targeted plan read. Range-wide roster detail is loaded only on request. Server search is constrained to the chosen range, joins roster and plan content for matching, then returns light occurrence summaries; ordinary summary loads do not join teammate rosters or return plan contents. Combined-service detail joins are discovered only from matching in-range occurrence IDs.
- The range overlap query requires the composite `teamSchedules` index on `churchId`, `startDate`, and `endDate`; the member-indexed variant also includes `assignedMemberIds` as an array field. Home's future summary uses the `churchId`, `assignedMemberIds`, and `endDate` index. Deploy all six `teamSchedules` composites in `firestore.indexes.json` before enabling the updated clients. Assignment-index coverage fallback remains bounded by the selected schedule periods.
- Bulk acceptance may include a date range supplied by My Schedule. The service validates and queries that range, then rechecks each occurrence's saved church-calendar date inside the existing pending-only transaction. Older callers without a date range retain the established contract.

**Contract status:** Confirmed product intent

**Approval source:** Product-owner request, “WorshipSync Scheduling Foundation, Phase 1,” supplied for this audit on 2026-10-12.

**Last reviewed:** 2026-12-17

**Phase 1 audit:** [Scheduling foundation audit](../team-scheduling-foundation-phase-1.md)

## Purpose

Team scheduling turns church service definitions into volunteer assignments that can be reviewed by editors, shared with the people serving, updated as service plans change, and used to collect availability. A person assigned to a combined service should be scheduled once for the shared occurrence, while each team sees its own staffing needs.

## Operator workflow

Recurring and one-time service definitions generate virtual occurrences automatically. Editors open a period, make an assignment or equipment change, and thereby persist a Draft schedule. A Draft can be edited privately. Editors deliberately publish it to make it visible to members, and may later unpublish it without losing schedule data. Manual sending is a separate, deliberate action that notifies people about assignments or selected updates. Publishing may also queue configured automatic notifications.

Availability and service plans refer to the same logical service occurrences used by schedules. Changes to service times or grouping must be reconciled against saved operational data, with an explicit operator choice when values conflict.

## Expected behavior

### Service occurrences

- Active recurring and one-time service definitions generate every applicable occurrence.
- The church’s configured timezone defines occurrence dates and wall-clock times, regardless of an operator’s device timezone.
- Service Plans and Availability Forms remain readable when the church timezone cannot be loaded. Saved schedules remain available during a transient refresh failure when this church's last confirmed timezone can safely be used. Creating or changing schedules, sending schedule messages that include service times, and creating or recalculating service-date coverage require a valid configured church timezone. No UTC, browser-timezone, or other-church fallback is allowed.
- A service occurrence retains its logical identity when its scheduled time changes.
- Services in a configured combined group share one scheduling occurrence and one assignment. Each team sees only the requirements for its own positions.
- Client generation, server validation, team schedules, availability, and service plans agree on occurrence identity, grouping, and service-local date.

### Schedule lifecycle

A schedule follows **Virtual → Draft ↔ Published**.

- **Virtual:** generated from service definitions; no schedule document exists.
- **Draft:** the first edit creates a saved, editable schedule that remains private from members.
- **Published:** visible to members and still editable.
- Editors publish and unpublish deliberately. Publication itself remains a manual action. By default publication queues no notification action. When the effective church and team settings authorize email or SMS, a new Draft-to-Published transition queues one durable automatic action for those channels. This background action is separate from manual Send and does not itself prove provider acceptance or delivery. Republishing does not create a duplicate action.
- Sending a Draft is disallowed. Publish & Continue opens a separate manual email confirmation; automatic notifications remain background work.
- Unpublishing preserves assignments, responses, equipment, and notification history.
- A saved schedule with no publication status is treated as Published so existing member visibility is preserved.
- Publication applies to the whole schedule document. There is no church-level mode, per-occurrence publication state, or approval workflow.
- The workspace shows one status banner for each lifecycle state: a neutral preview for Virtual schedules, an amber Draft banner with Review & Publish for editors, and a subtle green Published banner with Unpublish for editors. Published uses the normal workspace background. Read-only users can see the status without publication actions; the banner itself does not trigger notifications.

**Approval source:** Current product-owner request, 2026-11-18 (unified schedule lifecycle status banner); Scheduling & Notifications UX refinement, 2026-12-04.

The publication review shows the team, schedule, service dates, staffing, effective church/team channel and current server readiness before a new publication. It does not estimate eligible recipients before background checks. The publication request is revision-checked against the reviewed schedule and settings; stale details are refreshed and require another confirmation. The server action persists independently of the page or dialog, while the status UI distinguishes queued work, provider acceptance and delivery evidence. Manual Send remains separate, and its accepted count means provider acceptance rather than inbox delivery. Unpublishing requires confirmation: volunteers lose public visibility, queued work may be canceled, an in-progress provider request may finish, receipts and schedule history remain, and assignments/responses are preserved. Per-publication channel overrides remain deferred; channel selection continues to come from church/team settings.

### Staffing readiness and assignment filters

The workspace staffing summary reports required and filled staffing slots, open slots, and primary assignment counts for unassigned, declined, awaiting response, and accepted. Positions available to add do not count until explicitly enabled for an occurrence. An enabled occurrence-added position contributes to that occurrence's required, status, filled, and open totals; removing it removes it from those totals. It does not change permanent service requirements or other occurrences. `Required = Unassigned + Declined + Awaiting response + Accepted`; `Filled = Awaiting response + Accepted`; `Open = Unassigned + Declined`.

An assigned primary with no response or a pending response is staffed; an accepted primary is staffed; a declined primary remains assigned to its original volunteer and is open until an existing assignment or replacement action changes it. Shadow and reverse-shadow helpers do not satisfy primary staffing requirements. The schedule cell model has no separate training-assignment kind: a recorded primary remains a primary assignment even when the volunteer's qualification status is **In training**. When staffing has not started, or no staffing requirements exist, the existing lifecycle and no-requirements presentation is retained.

The toolbar filter defaults to **All assignments** and offers **Open positions**, **Unassigned**, **Declined**, **Awaiting response**, and **Accepted**. Open positions includes enabled unassigned and declined slots; each individual status filter matches the same baseline and occurrence-added staffing slots used by the summary. Positions available to add but not enabled for an occurrence stay outside the status filters. In the standard and transposed grids, matching cells are highlighted while other cell content and schedule context remain visible. The service board omits service cards without matches and shows an empty state when nothing matches. Filter state is local to the selected team, period, and saved schedule context; it survives layout changes, resets when that context changes, and is never written to Firestore.

The existing decline-specific **Needs attention** section remains responsible for replacement recommendations and invitation status. It is separate from the Open positions filter, and the original declined holder remains visible until an existing authorized assignment or replacement action resolves the position. See the [Phase 4B implementation record](../phase-4b-staffing-readiness-and-grid-filters.md) for layout decisions, verification, and screenshots.

**Approval source:** Current product-owner request, “WorshipSync — Phase 4B: Staffing Readiness and Schedule Grid Filters,” supplied 2026-12-17.

### Phase 4C replacement candidate selection and invitation preparation

The current product-owner request supplied 2026-12-17 authorizes clearer candidate context and current email/text eligibility before leaders prepare a replacement invitation. The existing Auto-fill/manual-picker eligibility boundary and candidate ordering remain unchanged. The bounded top-five recommendation list explains position eligibility, service availability, linked qualification/training status, recent service, schedule workload, preferred position and serving cadence. A separate, capped review group can show otherwise position-qualified volunteers with availability or scheduling constraints and returns them to the existing assignment picker for its established confirmations. Unknown availability remains explicitly unknown; an unavailable answer is not presented as confirmed availability.

Assignment eligibility and invitation-channel eligibility are separate. A candidate who cannot receive one or both channels remains available through the authorized assignment picker when its existing rules permit. A focused server read checks up to five recommended roster IDs at a time, returns channel statuses and concise reasons, and never returns contact addresses or phone numbers. It requires CSRF and current Team schedule edit authorization, verifies the upcoming declined cell and current Team/position ownership, and reads only the schedule, position, Team, messaging configuration, and bounded candidate contact/preference/consent records. Eligibility is a momentary capability, not a delivery guarantee; results refresh when candidate review opens, and preparation, preview, and dispatch retain their authoritative rechecks.

Each candidate presents separate **Prepare text invitation** and **Prepare email invitation** actions only when that channel is currently available. These call the existing invitation preparation operation and open its current SMS or email review flow. Candidate review does not prepare, assign, or send anything by itself. Preparation does not assign or send; the declined holder remains visible, an active invitation continues to protect its vacancy, and provider acceptance is distinct from volunteer acceptance. No channel is silently substituted and no new invitation or ranking workflow is added. See the [Phase 4C implementation record](../testing/phase-4c-replacement-candidate-selection-and-invitation-preparation.md) for screenshots, exact checks, projection read bounds, and fixture limits.

**Approval source:** Current product-owner request, “WorshipSync — Phase 4C: Replacement Candidate Selection and Invitation Preparation,” supplied 2026-12-17.

### Shared manual and automated Auto-fill

Manual Auto-fill and automatic cycle preparation call the same pure `buildAutoFillPlan` operation. It ranks eligible roster members using the existing serving-frequency, spacing, qualification-level, desired-position and fairness rules. Explicit unavailability, Time Off, team/position ineligibility and cross-team conflicts block automatic fills. Unanswered availability stays neutral, and recurring availability remains the existing roster preference. Grouped service occurrences are produced and matched by the shared schedule-period and occurrence-identity helpers.

Automatic preparation creates or reuses the ordinary `teamSchedules` draft and proposes changes only for empty required cells. It preserves existing assignments and returns actual created, reused, preserved, generated and unfilled counts. Ambiguous ownership or occurrence changes require leader review. The server applies proposals in the existing transactional assignment batch path, which checks the current claim, draft publication state, schedule shape, roster, position, availability and conflict state before writing. Manual publication remains a separate leader action, and drafts remain private from volunteers.

**Implementation:** `client/src/pages/Teams/schedule/scheduleAutoFill.ts` and `server/schedulingDraftPreparation.js`. The selected team uses the existing values stored on each roster member; this phase does not add a new preference schema or migration.

## Phase 5A published-schedule email

Church administrators can explicitly enable **Automatic published schedule email** in Scheduling Automation after the church automation master and automatic email delivery are enabled. Existing churches default off. A team inherits or opts out. Timing saves, cycle previews, draft preparation, and already-published schedules do not activate or catch up notifications. Publication stays manual.

On a real Draft-to-Published transition, the publication transaction creates one stable `teamSchedulingActions` operation using the current settings boundary and assignment snapshot. The existing short-lived processor consumes and recovers that action without requiring a scheduling cycle. Dry run is read-only; execute prepares durable recipient intents without provider calls; live rechecks authorization and uses existing scheduling email lifecycle, signed assignment response links, and the configured email provider. Provider acceptance is not inbox delivery.

One email is grouped per eligible primary roster member, including members without linked WorshipSync accounts, with only that recipient’s upcoming assignments. Saved occurrence instants determine whether service time remains; missing or malformed times are skipped, and the valid church timezone formats the message. Automatic email excludes shadows and schedule guests. **Manual email continues to support reachable schedule guests**, preserving the previous Send behavior. Sharing an address does not merge member identities or reveal another person’s assignments. Inactive/archived members, ineligible linked accounts, disabled assignment-email preferences, and recipients without usable email are not sent; the action history records skipped reasons. Assignment changes make queued content obsolete and return those messages to the existing manual update workflow. Republishing never creates a second automatic notification identity. Responses are preserved.

Manual and automatic email share transactional claims on the notification intent and each assignment slot. Manual claims are used even when automatic settings are off or the action is complete, disabled, canceled, or under review. Provider acceptance must include a provider message ID and is persisted with the covered slots. Retryable provider rejection is distinct from an uncertain outcome. Expired sends and late receipts remain recoverable; uncertain outcomes are not resent by an ordinary repeat Send. Newly added slots can be sent without repeating accepted slots, and a changed slot holder receives a new member identity. Historical ledger rows without holder IDs remain valid accepted evidence. `sentAt`, previews, and prepared intents are not proof of provider acceptance.

The bounded operation accepts at most 200 recipients, 400 actual assignment slots, and 500 durable intents. Manual Send and each automatic run dispatch at most 12 recipient groups with concurrency 4. A schedule over a limit is held before provider dispatch; leaders should split the schedule or reduce its audience, then review the parked action. The manual send fence lasts 15 minutes; each assignment claim lasts five minutes and provider calls time out at 25 seconds.

Unpublishing cancels queued unsent work while active sends retain authoritative provider receipts. An expired or interrupted send transitions to review even if the schedule is unpublished, archived, or its recipient is now ineligible. If publication occurs between processor runs, the persisted action remains discoverable on the next run; no schedule scan, extra worker, or Heroku Scheduler is added. See the [Phase 5A verification report](../testing/phase5a-published-notifications.md) for read behavior, limits, indexes, test status, demo steps, and rollout gates.

## Phase 3B.2 manual schedule email operations

The current product-owner request authorizes a durable, manually confirmed email operation for volunteers assigned to a published schedule. Leaders may select up to 200 currently eligible volunteers, review the personalized message and exclusions, and confirm once. Confirmation stores the exact reviewed recipient and assignment scope in a standalone pending action; it does not call the email provider inline. The existing bounded scheduling processor delivers at most 12 recipients per live run and resumes the same operation until complete or held for review. Closing the dialog or browser does not cancel the queue.

The signed five-minute review binds the actor, selected volunteers, current schedule assignments and assignment generations, message content, delivery context, destination fingerprints and channel-specific coverage. Authorization repeats current permission, publication, membership, contact, preference, assignment and coverage checks when each recipient is processed. A stale recipient is suppressed without expanding the approved audience. Provider acceptance remains distinct from inbox delivery. Per-recipient status and bounded polling expose queued, processing, retrying, accepted, suppressed, failed and review-needed results without returning email addresses. Automatic published-schedule notifications, their settings, SMS, and later schedule-change notifications keep their existing contracts. See the [Phase 3B.2 implementation and verification record](../team-schedule-email-phase-3b2.md).

## Phase 5B assignment confirmation follow-ups

The Phase 5B request supplied 2026-11-30 authorizes one automatic follow-up email for each eligible initial assignment email. This setting is off by default for every church. An administrator must explicitly enable it after the church scheduling master and automatic email delivery are enabled. Teams inherit the church setting, may customize the one-to-fourteen-day delay, or may opt out. The default delay is three church-local calendar days. These settings are independent from published-schedule notifications, draft preparation, and SMS.

Eligibility starts from the initial email's provider-accepted receipt and the accepted per-assignment coverage written in the shared delivery transaction. Publication time, `sentAt`, previews, prepared intents, and uncertain outcomes are not evidence. Follow-up work is created atomically with that receipt only when the publication, initial acceptance, and enabled settings are inside their activation boundaries. Enabling or re-enabling the setting never backfills older schedules or deliveries. The follow-up action is standalone and does not require an availability cycle or form.

At preparation and immediately before dispatch, the processor checks active publication, current ownership, canonical response state, upcoming occurrence, linked account, contact, notification preference, settings, timezone, and accepted initial coverage. Accepted and declined assignments are excluded; stale answers from former holders remain pending under the canonical response rules. One email groups a volunteer's currently unanswered assignments for a schedule. Shared email addresses do not merge volunteer identities. The message uses one signed “Review & Respond” link and never edits responses. Its `assignment_confirmation_follow_up` intent has a separate identity from the existing post-response `assignment_confirmation` message.

The existing processor, email intents, per-assignment delivery ledger, provider idempotency, and retry/review safeguards are reused. Dry run is read-only; execute prepares the durable intent; live sends only after fresh checks. Response changes or reassignment after preparation suppress the unsent message. A provider receipt already in flight remains recorded without modifying the volunteer's answer. No recurring reminder sequence, automatic SMS, production send, or separate worker is included. See the [Phase 5B verification report](../testing/phase5b-assignment-confirmation-followups.md) for the matrix, required checks, demo instructions, and rollout gates.

## Phase 5C upcoming service reminders

The Phase 5C request supplied 2026-12-01 authorizes one separate email reminder per eligible volunteer, schedule, and logical upcoming service occurrence. Church administrators must explicitly enable it after the scheduling master and automatic email delivery gates are on. New and existing churches default off. A church can choose one through fourteen calendar days (default seven) before service; each team inherits, customizes timing, or opts out. These settings do not activate published-schedule emails or confirmation follow-ups.

The processor discovers upcoming work from bounded, indexed published-schedule date-overlap queries, including manually created schedules and assignments accepted through My Schedule. It does not depend on a monthly cycle, availability form, initial message, or historical notification scan. Schedule pages cover the fourteen-day maximum lead and resume at the last processed document ID. Assignment creation is tracked per occurrence and position; unrelated schedule edits do not stand in for assignment creation time. Reminders use the saved occurrence time and church timezone at the configured local send time (09:00 by default). Calendar arithmetic preserves the wall time across DST; a nonexistent local send time is held for review and a repeated time uses the earlier instant.

Future unattempted actions refresh due time, retry time, lead days, local send time, and settings revisions after authorized church default or team override/inheritance changes. Already-due actions keep their original due time if settings change afterward. A change before the old due that moves the new due instant into the past is skipped without catch-up. New schedules published after due and assignments added after due are not backfilled. The useful delivery deadline is the earlier of 72 hours after due and the earliest service start for the logical occurrence group; no new provider call starts at or after the deadline or service start. This applies to queued and execute-prepared work, provider retries, spacing delays, and the final dispatch transaction. Uncertain or accepted provider outcomes remain preserved.

Accepted assignments qualify directly. Pending assignments require accepted initial-email coverage and show **Confirmation needed** with the existing Review & Respond link; accepted positions show **Confirmed** and View Assignment. Declined positions, shadows, guests, inactive members, stale contacts/preferences, and removed/reassigned slots are excluded. Positions are grouped by member and canonical occurrence. Shared email addresses do not merge member identities. The durable reminder intent, per-position claims, idempotency, provider lease recovery and late-acceptance reconciliation use the existing email delivery lifecycle. Dispatch rechecks current settings, publication, occurrence and assignment data, preferences, contacts, responses, and the rendered-message fingerprint. Assignment responses are never changed by delivery.

Related accepted initial and confirmation follow-up messages are separated by 24 hours when possible. Current coverage is checked by volunteer, schedule, logical occurrence, and assignment position during preparation and in the final transaction. Initial email history is filtered by volunteer and purpose, then validated through stable delivery-ledger point reads; unrelated recipients and other email purposes do not block reminders. If spacing would resume at or after the useful deadline, the reminder is suppressed. When both actions are due together, confirmation follow-up is processed first. Immutable accepted-member evidence survives later failed/uncertain attempts and reassignment. No automated rescheduling notice is sent; leaders continue using the existing manual schedule update workflow. Provider acceptance is not proof of inbox delivery. Dry run is read-only, execute creates durable work without provider calls, and live dispatch remains behind the existing server email gate. No SMS, replacement invitation, recurring follow-up, new worker, production activation, or index deployment is included. See the [Phase 5C verification report](../testing/phase5c-upcoming-service-reminders.md) for the verification matrix, measured reads, development verdict, demo steps and rollout requirements.

## Phase 6A declined assignments and replacement recommendations

The Phase 6A request supplied 2026-12-01 authorizes team leaders to identify an upcoming decline on an active, published schedule and review a bounded, ranked set of replacement candidates. The persisted schedule remains authoritative: the declined primary assignment and its answer stay in place until a leader resolves the opening. Pending answers, accepted assignments, ordinary unfilled positions, shadows, past occurrences, virtual schedules, unpublished schedules, archived teams and removed service occurrences are not active replacement vacancies. Grouped services retain their canonical occurrence identity.

The schedule workspace shows a compact **Needs attention** section with the service's church-local date/time, Team, position, declining volunteer and replacement-invitation status. It reuses the existing scheduling message history and manual replacement invitation workflow. Candidate ranking shares Auto-fill's eligibility and fairness operation and existing manual-picker warnings. Results exclude the decliner and anyone with a hard eligibility, explicit availability, recurring unavailability, Time Off, blockout or assignment conflict; unanswered availability remains neutral and is labeled as unspecified. The leader must separately choose a candidate for the existing assignment picker or prepare an invitation for review. Viewing or selecting a recommendation does not itself change the schedule or send a message.

Replacement invitation preparation requires a valid configured church timezone and rechecks current ownership, permission, publication, active occurrence, declined primary holder, candidate membership/position, availability, conflicts and vacancy claim. A direct replacement selected from recommendations also sends the original declined-holder identity to the existing assignment mutation; the server checks that the same upcoming decline still exists in the current schedule transaction before writing. Existing preview, consent, approval and provider-dispatch safeguards remain the only send path. A response change back to accepted or another leader's assignment makes a stale recommendation fail validation; accepting or reassigning closes matching unresolved invitation state. Repeated identical response requests do not update the saved response or enqueue another leader digest. No automatic reassignment, invitation, escalation, SMS activation, production provider call, new worker, publication change or index deployment is included. See the [Phase 6A verification report](../testing/phase6a-declines-and-replacement-recommendations.md) for the test matrix, bounded read measurements, limitations and Phase 6B questions.

## Phase 6B replacement invitations and volunteer responses

The Phase 6B request supplied 2026-12-02 authorizes leaders to invite one selected eligible replacement by email after reviewing the message. Leaders may also use the existing manually reviewed SMS path with its separate church-specific consent checks. Preparation is not assignment or delivery: the original declined holder and response stay on the schedule until a replacement explicitly accepts.

Each invitation belongs to the vacancy generation (original holder, assignment creation time and decline response), candidate and attempt. One stable vacancy claim is authoritative even when older invitation history is paginated. Email dispatch is explicitly authorized only after the current invitation, publication, occurrence, candidate and assignment-conflict checks pass. Its expiry is set at dispatch authorization to the earlier of 48 hours later or service start. Delivery state remains separate from the invitation response state; uncertain provider outcomes require review, and authenticated late receipts preserve provider evidence without reopening a resolved invitation.

The personalized email identifies the church, team, service, position and expiry, and makes clear that this is an invitation rather than an existing assignment. Its purpose-scoped signed credential can respond only for that invitation and candidate. Opening the public response link is read-only; an explicit confirmation submits the response. Accountless volunteers can use the link without receiving Volunteer Portal or administrative access. Acceptance revalidates the exact claim, vacancy, decline, publication, current candidate qualifications, availability, Time Off and cross-team conflicts in the authoritative schedule transaction, then atomically assigns the candidate, records an accepted response and audit of the original decline, updates assignment timing and releases that claim. Repeated acceptance is idempotent.

Decline, expiry, cancellation, schedule/occurrence invalidation, original-volunteer reacceptance, manual assignment or candidate ineligibility closes only the matching invitation and releases only its claim. Expiry is reconciled lazily on invitation reads and subsequent preparation; no new worker is added. Accepted invitations use the normal schedule assignment data consumed by Phase 5C upcoming-service reminders. They do not create initial-assignment email acceptance or an assignment-confirmation follow-up. No automatic candidate selection, outreach, SMS activation, configurable expiry, escalation, automatic publication, new worker, production provider call, production activation or index deployment is included. See the [Phase 6B verification report](../testing/phase6b-replacement-invitations-and-responses.md) for the test matrix, security and delivery details, index requirements and limitations.

### Phase 7A.1 SMS delivery foundation and replacement compatibility

The product-owner request supplied 2026-12-02 extends the same secure replacement response to manually authorized SMS invitations. SMS identifies the church, service, position and invitation purpose, carries the existing purpose-scoped invitation credential, and retains the required STOP language. Opening either channel's link is read-only; explicit acceptance or decline uses the same accountless response endpoint and authoritative schedule transaction. Historical SMS messages without a response credential remain on the leader's manual resolution path.

SMS continues through the existing church configuration, Twilio provider, operator review, current-phone and church-specific consent checks, durable attempt identity, status callback and uncertain-outcome reconciliation. The provider attempt and invitation response states remain separate; a late acceptance receipt records delivery but does not reopen an expired, canceled or otherwise resolved invitation. A manually authorized provider attempt fixes invitation expiry at the earlier of 48 hours later or service start, and safe retries reuse that expiry and the reviewed message. Automatic SMS delivery remains disabled independently of email automation settings.

The existing scheduling processor, notification intents, SMS attempts, grouped delivery controls, segment estimation, and per-channel delivery evidence are the foundation for a later published-schedule SMS phase. No channel settings UI or automated published-schedule, availability, confirmation, or reminder SMS is included here. See the [Phase 7A.1 verification report](../testing/phase7a1-sms-delivery-foundation.md) for the proposed channel settings contract, verification matrix and Phase 7A.2 work.

### Public view-only schedule links

**Approval source:** Current product-owner request, 2026-11-04.

- Each occurrence shows its saved position requirements and only the additional slots saved for that occurrence. Required but unassigned slots stay visible; assignments and equipment do not create staffing requirements by themselves.
- When an occurrence has no requirement snapshot, resolve its service defaults. If neither the occurrence nor its service defines requirements, use the schedule editor's one-slot-per-team-position fallback only for legacy saved schedules; generated-period schedules do not use this fallback.
- The public snapshot contains only the schedule fields needed to render the published view, and limits requirement and additional-slot data to the included occurrences and team positions. It excludes responses, guest contact details, and other private schedule data.

### Ownership and service inclusion

- At most one active schedule owns a given team and logical occurrence. Different teams may schedule the same occurrence.
- Concurrent schedule creation and edits must preserve unique ownership and avoid lost updates.
- Deleting a schedule releases only occurrence claims that still reference its exact church, team, and schedule ID. Deletion and concurrent generation preserve any replacement owner's claims, allowing the same period to be generated again. Deleting a team continues to preserve its schedules.
- Schedules with different occurrences may have overlapping date ranges.
- Reuse an applicable saved schedule where possible; do not make a duplicate merely because a period was opened from a different view.
- Adding an ad-hoc service automatically adds its occurrence to the applicable existing period schedule and preserves its assignments.
- An occurrence added to a Published schedule is visible as part of that Published schedule.
- Do not silently delete, replace, or merge legacy overlapping or duplicate schedules. Ask the operator to resolve genuine ownership ambiguity.

### Reconciliation and communication

- A service time change retains the logical occurrence and its assignments.
- Grouping and ungrouping preserve member, guest, microphone, IEM, extra-position, response, and notification data wherever the mapping is unambiguous.
- Apply unambiguous mappings automatically. Surface incompatible values for an explicit operator decision; never silently discard one.
- Archiving or removing a service does not destroy historical schedule records.
- Publishing controls visibility and may queue the configured automatic notification action. Manual sending remains a separate deliberate action.
- Assignment edits do not automatically send messages. Publishing can queue configured automatic notifications; support manual sends for relevant updates or selected services without needless resending.
- An unmatched independent service is an addition, not an identity conflict. Include it automatically in an applicable saved schedule only after authoritative service validation and exclusive ownership checks. Retain the schedule ID, occurrence keys, assignments, equipment, responses, extra/optional slots, publication and notification history.
- Reconciled services appear in the applicable schedule without a separate new-service banner, dismissal action, or review workflow. The workspace staffing summary uses the visible schedule occurrences and existing staffing calculation; it updates with optimistic assignment edits and incoming schedule changes. A virtual preview or loading schedule must not present an unpersisted assignment map as zero saved staffing. Show a completed state when all required positions are filled, and omit progress when there are no staffing requirements.
- Genuine grouping and identity conflicts keep populated saved rows visible and their data unchanged. Reconcile only uniquely identifiable rows with no other active owner; leave conflicted rows untouched and block writes to them until their identity is validated. Do not show a comparison panel for routine additions. When duplicate ownership blocks an action, show a concise warning naming the affected service and link to schedule management.
- Unchanged persisted rows with a unique owner remain editable during an unrelated reconciliation failure or conflict. New, changed or multiply owned rows still require strict validation; a preview is never evidence of persisted ownership.
- Email and SMS send confirmations use only assignments saved in the selected schedule. They identify visible service previews that are excluded and show affected dates where practical. Sending does not reconcile services, create assignments or resolve conflicts; persisted but unassigned occurrences remain part of the saved schedule, and permitted sends remain available.
- Historical schedules remain available through Schedule history. Routine reconciliation keeps the current period open and does not require switching to a saved-version comparison view.

**Approval source:** Current product-owner request, 2026-11-03, service-addition scheduling workflow and staffing summary. The existing conservative protection for a name/instant collision with unresolved logical identity remains in force; it does not substitute one service ID for another.

### Forms and upcoming availability

- Forms has an authorized active-Team filter independent of its date-range filter. Administrators start at **All teams**; a manager of one active Team starts at that Team. A legacy form with an empty Team scope applies to all teams.
- Upcoming availability is calculated for each selected Team's future occurrences using the same church-timezone schedule generation, combined-service identity, saved occurrence overrides, requirements, and explicit position slots as Team Scheduling. Combined groups are projected to each Team's staffing-relevant service members before coverage is compared; saved occurrence overrides apply across the group while service membership remains team-specific. Past services do not count as missing.
- Existing open availability forms cover only their actual Team scope and the service dates they include. Coverage is accumulated across eligible forms, and volunteer responses do not affect coverage.
- Volunteer request reads use only active, unarchived, unexpired forms and current recipient/team scope. This read filter does not remove historical forms or change administrator reporting, form coverage suggestions, Auto-fill, or audit records. The confirmed response-read contract is in [Unified volunteer My Schedule](volunteer-my-schedule.md#active-availability-reads-and-unified-page-integration-2026-11-20).
- A suggested draft includes only uncovered Team/date coverage and uses `purpose: "team_availability"`. Teams share a draft only when their missing logical occurrence sets match; different staffed members of one combined occurrence are unioned for the shared draft, while unrelated events on the same date stay separate. Teams with different missing occurrences receive separate drafts.
- Saved combined occurrences cover only their intersection with the form's known service list. Legacy forms without service lists retain their saved occurrence member. Closed or expired forms that cover future dates are grouped into one review suggestion per form, with affected Teams and dates. An existing form is suggested for update only when its scope and service-date additions are safe and no requests or responses have been issued; otherwise, uncovered dates use a separate draft.
- The Team selector does not change the selected date range. Team options and suggestions are limited to authorized active Teams, and a church or permission-scope change cannot retain a stale Team selection.

**Approval source:** Current product-owner request, 2026-10-15. This Forms behavior adds Team-level availability coverage and filtering without changing scheduling, form-link, response, SMS, or authorization contracts.

### Availability answers and Auto-fill

- The canonical date-specific answer is `teamRosterMembers.serviceAvailability`, keyed by logical service occurrence. Recurring preferences and time-off dates remain separate inputs to scheduling.
- An availability request is optional. A missing or unanswered date is unknown and does not exclude a volunteer from Auto-fill. Only an explicit `unavailable` answer excludes that volunteer under the existing Auto-fill rules.
- Saving an availability response changes only the occurrence scope of that form. Per-occurrence server revisions prevent an older response from silently replacing a newer answer from another device, form or administrator. Disjoint occurrence edits and unrelated roster fields remain intact.
- The revision check does not change assignment ranking, eligibility, blockout, qualification or cross-Team conflict rules. It does not require a prior request before schedule creation.

**Approval source:** Current product-owner Phase 2B-1 request, 2026-11-16.

The availability response simplification, now shown inside My Schedule, is confirmed by the current
product-owner request, 2026-11-19. Submission status comes from the existing
recipient `respondedAt` / `submissionId` fields, independently of the saved
occurrence answer map. Unanswered remains unknown until explicitly answered;
the initial positive-checkbox response maps unchecked dates to unavailable
only after confirmation. Partially answered legacy data retains three-state
editing. These presentation and confirmation rules do not change Auto-fill:
only an explicit unavailable answer excludes a volunteer.

The 2026-11-23 availability correctness follow-up confirms that clearing an
existing answer displays **Not answered** and leaves the submitted value
unanswered until the volunteer explicitly chooses Available or Unavailable.
An authoritative read can confirm an uncertain save only when the attempted
answers match and the read contains no unresolved grouped-occurrence conflicts;
conflicting answers stay in the existing review flow.

The 2026-11-23 availability correctness review confirmed that a historical
grouped service and its standalone aliases are projected once regardless of
row order only when exact church/team scope, group membership, service identity,
timezone date and saved-schedule evidence all agree. Every proven alias keeps
its original occurrence ID, answer and revision for save. Missing or conflicting
evidence remains separate for explicit review; it is never merged by name or
date alone. This identity projection does not change the unknown/unanswered
Auto-fill rule.

### Church-wide member service availability editing

- Administrators and users with church-wide Teams edit permission can review a member's upcoming service occurrences in the full Members editor. The view uses the configured church timezone and the shared service occurrence generator, including combined services and occurrences without saved schedules.
- Each occurrence can be set to Available, Unavailable, or Not set. Not set removes an explicit response and remains distinct from Unavailable.
- Save changes update only the selected member's `serviceAvailability` keys. Other occurrence responses and profile fields remain intact. A stale member revision returns a conflict and keeps the local edits available for review.
- Team-scoped member editors do not receive this capability. Availability edits do not modify assignments, responses, intake history, or notification state.

**Approval source:** Current product-owner request, “WorshipSync — Phase 1: Admin Service Availability Editing,” 2026-11-02.

### Volunteer account identity and church membership

- Signed-in My Schedule resolves identity only from the authenticated account's roster link in the requested church. Names and email addresses are never used to find a roster record.
- An account may link to one roster member per church. When existing links are ambiguous, My Schedule asks the volunteer to have a church administrator correct them; it never selects the first match.
- Archived roster members do not expose My Schedule assignments and cannot use signed-in schedule responses or time-off changes. Existing schedule-specific response links remain available to eligible roster members and guests.
- Manual linking, self-claiming, invitation acceptance, unlinking, and church removal preserve the one-link rule under concurrent requests. A linked account is not reassigned implicitly; an authorized unlink or correction is required. If a roster-bound invitation conflicts with an existing link, invitation acceptance and church membership creation are rejected together. The volunteer must ask a church administrator to correct the links and then retry acceptance.
- Removing church membership also clears that account's roster link and link metadata in that church. It retains roster records, assignments, blockouts, other church data, and historical schedules, and does not delete the authentication account or match another person by email.

**Approval source:** Current product-owner request, 2026-10-19 (Phase 1A identity-integrity follow-up).

### Pending assignment responses

- A signed-in volunteer can accept all unanswered assignments across their upcoming published schedules and Teams in one action. Eligibility is derived from the authenticated account, its single active roster link, current primary assignments, and persisted future occurrence times.
- Bulk acceptance is pending-only at commit time. It preserves accepted and declined answers, including answers submitted concurrently from another device. A repeated request is safe; schedules commit independently and partial completion is reported for retry.
- Only changed schedules emit the existing schedule update and queue the coalesced response digest. This action does not send per-assignment email or SMS. Existing individual schedule-response links retain their explicit Accept/Decline behavior.
- Signed-in `Accept All Pending` and personal-link `Accept All Unanswered` use the same canonical operation, upcoming primary targets, commit-time publication/ownership checks, and preservation-oriented response helper. Unrelated response records and metadata are retained exactly. Discovery scans at most 100 schedules per request and processes at most 25 eligible schedule groups; both clients follow the returned cursor. Each personal schedule transaction revalidates the session's credential generation and current member authority. Revocation/replacement prevents later commits; already committed schedules survive and retries process remaining pending work only.

**Approval source:** Current product-owner request, 2026-10-20 (Volunteer Portal Phase 1B: Accept All Pending).
Shared identity parity and preservation clarified by the October 21, 2026 Shared Volunteer Bulk Response fix request.

## Core data invariants

1. Each logical occurrence has a canonical identity that survives start-time edits, its original recurrence date and current church-local date/start instant, service membership, and optional group identity.
2. Every schedule assignment, response, guest, equipment allocation, availability reference, and service-plan association resolves to that occurrence identity or to an explicit, reviewable legacy mapping.
3. Each team-occurrence pair has at most one active schedule owner. The same occurrence may have one owner per team.
4. Reconciliation either preserves every source value or reports a conflict for the operator; it never resolves a collision by dropping data.
5. Missing publication metadata means Published for legacy schedule documents.
6. Schedule visibility changes do not mutate assignments or notification history. Notification delivery uses configured automatic actions or separately confirmed manual sends; publication visibility and delivery state remain distinct.

## Important scenarios

| Scenario | Confirmed expected behavior |
| --- | --- |
| A team opens a period without editing | Occurrences are virtual; do not create a schedule document just by viewing. |
| First assignment or equipment edit | Persist a Draft schedule. |
| Add a one-time service to an existing period | Include it in the applicable schedule and preserve the existing assignments. |
| Change a service’s time | Keep the occurrence’s logical identity and assignments. |
| Two services become one combined occurrence | Preserve nonconflicting values and ask about conflicting assignments or equipment. |
| Existing duplicate schedule records | Preserve them and ask an operator to resolve ownership ambiguity. |
| Publish or unpublish | Change member visibility and preserve its operational data. Publication may queue configured automatic work; queueing does not mean a provider accepted or delivered a message. |
| Previously saved schedule has no status | Treat it as Published. |
| Member reader requests a Draft | The server does not expose it. |
| Send an assignment update | Send only after an explicit send action, with deduplication/relevant-update behavior. |

## Product decisions

Schedule communication center, Phase 3A (product-owner request, 2026-12-06): the selected schedule's live primary assignments and current response records define the volunteer list and response summaries. The contextual drawer counts people with primary assignments once; shadow roles remain visible but do not count for response or initial-contact coverage. Awaiting response means at least one current assignment is pending; Declined means at least one is declined; Accepted means every current assignment is accepted. Those response categories can overlap. Contact coverage comes only from the schedule assignment delivery ledger for the current holder and assignment generation. A provider-accepted receipt means contacted, not delivered or read; SMS delivery callbacks and individual attempt states remain separate. Missing, ambiguous, capped, or stale evidence is unknown and never inferred from intents. Needs attention includes a current decline and unresolved current-generation channel failures, retry states, and review states; pending responses, not-sent outcomes, and already resolved failures are not communication issues. Incomplete response and issue evidence is surfaced separately, and incomplete metric counts are lower bounds. Coverage loads when the communication center opens, on an explicit center refresh, or when its current assignment snapshot changes while open. Ordinary schedule selection, publication review, schedule/member history pagination, and history expansion do not request coverage. Schedule and member history use 10-item cursor pages; older messages can be loaded in the expanded volunteer row. Closing the center retires its in-flight recipient-history work. Opening, filtering, searching, and refreshing do not dispatch messages. The general Messages route is shown only when available under the existing navigation permissions. Existing explicit email, SMS, follow-up and replacement workflows retain their authorization and eligibility checks; availability intake remains distinct. See the [Phase 3A architecture audit](../team-schedule-messaging-phase-3a.md).

Administrator service availability editing (current product-owner request, 2026-11-02): add a collapsible availability section to the full member editor with current and next month shown by default and later months available by navigation. Save only changed occurrence keys through a church-wide authorized, revision-checked operation; keep Not set as absence of a preference and retain unsaved edits for conflict review. Do not extend the capability to team-scoped managers or change intake, scheduling eligibility, assignments, or notifications.

Service additions and historical differences (product-owner request, 2026-11-03): preserve populated schedules while reconciling only unambiguous, exclusively owned rows. Historical Sabbath grouping differences in the regression fixture come from saved `group:sabbath` occurrences containing Worship + Study while the current test definitions omit `serviceGroupId` and generate two standalone rows. The read model correctly marks those mappings ambiguous; it cannot determine when a service grouping changed because no definition history is stored. The repository does not include a production schedule snapshot, so the live church data must not be inferred from this fixture. Unrelated additions are reconciled through the existing ensure transaction, while mismatched rows and all operational maps remain unchanged. See [root cause and historical verification](../team-scheduling-service-changes.md).

Send scope (product-owner request, 2026-11-03): Email and SMS confirmations state that only saved assignments are included, identify unreconciled current previews and affected dates, and clarify that sending does not reconcile services, create assignments or resolve conflicts. A permitted send continues against the saved schedule when previews or conflicts remain; the email action does not invoke period reconciliation before sending. Delivery, publication, recipient, authorization, consent and deduplication rules are unchanged.

One-time creation regression (product-owner request, 2026-11-03): service setup interprets picker wall times in the configured church timezone and persists an explicit instant. Legacy timezone-less picker values use that same church timezone when generating and validating occurrences. An unrelated reconciliation failure does not block a targeted assignment to an unchanged persisted row; new/unreconciled rows still require strict ensure validation. Existing ownership, operational data, publication, and notification safeguards remain. See [investigation and verification](../book-launch-scheduling-investigation.md).

Review-correction guarantees (product-owner request, 2026-10-15): schedule metadata edits preserve persisted fields outside the validated editable payload, including responses, public links, publication and sending history. Superseded shadow retries cannot restore removed assignments or overwrite newer choices. Imported occurrences acquire the same exclusive ownership protection as schedule creation; absent standalone group IDs compare as null while genuine group conflicts remain blocked. These corrections do not enable messaging or change publication behavior.

Repeatable scheduling verification (product-owner requests, 2026-10-20): browser tests always target built-in church `demo`; `E2E_DEMO_CHURCH_ID` is deprecated and only accepted when its value is `demo`. Before scheduling fixtures are provisioned or recovered, the saved authenticated server session must identify `demo` and have edit access to the reserved test-owned team. Smoke does not open Scheduling and blocks church-scoped mutations. A separate workflow suite exercises virtual viewing, first-edit Draft persistence, real reconciliation, deletion, and regeneration with exact ownership manifests and authoritative cleanup. Existing unowned demo records are preserved; neither suite enables publication or messaging. New generated schedules explicitly persist `published: false`; existing schedules retain their publication metadata. See [browser test configuration and cleanup](../testing/smoke-coverage.md).

Phase 3B (product-owner request, 2026-10-12): administrators and church-wide Teams editors retain schedule messaging access. Current editors of the persisted schedule's Team may inspect its message history, review and explicitly send individual SMS, and prepare/resolve replacement invitations. Read-only or unrelated-Team access does not grant these actions. Authorization is repeated immediately before dispatch; an old approval is not a permission grant. Combined occurrence identity does not combine Team permissions. Scoped operators cannot manage messaging for legacy schedules with inconsistent assignment position ownership; administrators can review those records. Existing identities, email sending, personalized responses, manual confirmation, consent and uncertain-send safeguards remain intact. This phase changes neither publication nor bulk/background sending. See the [endpoint audit and next-step plan](../team-schedule-messaging-phase-3b.md).

Phase 3B.2 (current product-owner request): manual initial schedule email supports explicit selection of up to 200 eligible volunteers and a durable queue that survives dialog or browser closure. The five-minute signed approval is bound to the reviewed actor, recipient scope, assignment generations, contacts, message and delivery context. Confirmation creates a standalone action; the existing processor shares a limit of 12 recipient dispatches across all manual email operations in one live run. Progress distinguishes approved, already-covered, dispatched, provider-accepted, suppressed, and uncertain assignment outcomes. The client recovers interrupted confirmation, reloads eligibility after authorization, and discovers active and review-needed operations with bounded queries. Routine polling reads saved progress; explicit refresh reconciles unresolved ledger evidence. Current authorization and recipient eligibility are rechecked before dispatch; the operation never adds recipients after confirmation. Manual email requires provider configuration and a live processor run, not automatic schedule-email activation. Retention for terminal operation and delivery records remains an operational follow-up; unresolved evidence must be retained. SMS approval remains separate, and Phase 3C schedule-change notifications are outside this change.

Phase 3C implementation status (product-owner request, 2026-10-12): a published schedule can be reviewed for an initial grouped SMS without first sending email. The persisted schedule's current Team controls access; each roster member has one stable initial identity and one message containing their current primary assignments and one schedule response link. Scoped review masks full phone numbers and response tokens. Draft schedules are blocked, while legacy schedules without publication metadata remain Published. At that phase publishing never sent; Phase 5A later added the separately opted-in email action described above, and Phase 7A.2 added separately selected, authorized published-schedule SMS. `sentAt` retains its existing manual-send-history meaning. See the [Phase 3C handoff](../team-schedule-messaging-phase-3c.md).

Timezone recovery behavior (product-owner requests, 2026-10-13, 2026-10-14, and 2026-10-21): saved plans and availability forms remain readable during a timezone load failure. Operators can review forms and plans, and make form wording changes that preserve saved occurrences. Date-based scheduling and coverage changes require a valid configured church timezone.

- With a valid, confirmed timezone for the current church and session identity, retain that value and keep date-dependent pages and actions available. Background refresh failures never produce a timezone-specific warning, including prolonged transient outages and authentication, permission, or configuration failures. Transient failures recover quietly through the existing authenticated revision stream and retry mechanisms; there is no periodic timezone polling.
- Without a valid confirmed timezone, prevent operations requiring church-local date calculations and show actionable loading/error guidance, with Retry for retryable failures. A confirmed unconfigured church instead shows guidance directing authorized administrators to Service setup.
- Never use another church's or identity scope's cached timezone, the browser timezone, or an unconfigured UTC display value as a fallback. Authentication and authorization workflows remain responsible for session/access problems; a cached timezone is never proof of authorization for protected operations.

**Approval source for refresh and error presentation:** product-owner requests, 2026-10-14 and 2026-10-21.

My Schedule Time Off summaries (product-owner request, 2026-10-21): count only valid current or future date entries, including ongoing ranges whose end date has not passed in the configured church timezone. Incomplete drafts stay visible when the compact editor is reopened and are excluded from the count; Unsaved changes remains a separate indicator, and incomplete entries cannot be saved. Historical dates and unrelated persisted records remain preserved, and existing revision/conflict protection applies to signed-in and personal-link edits.

The Phase 2 product-owner request (2026-10-12) finalizes two occurrence rules:

- **D1 — Daylight-saving transitions:** Omit a recurring occurrence when its configured church-local wall time falls in the spring-forward gap. Do not move it. During fall-back, use the earlier instant for an ambiguous local time. Client generation and server validation use the same rules. Preserve historical records created under earlier behavior.
- **D2 — Countdown override:** `overrideDateTimeISO` temporarily adjusts a live countdown. It does not change the scheduled occurrence, identity, start time, service date, team assignments, availability, or service-plan association. Permanent changes use the service definition fields. Timer and live-service controls retain their existing override behavior.

These decisions were explicitly approved in the Phase 2 request; the [decision log](../team-scheduling-foundation-phase-1.md#decision-log) records the authorization and implementation boundary.

### Phase 3C published schedule updates

The first Draft-to-Published transaction saves an immutable, bounded responsibility baseline for that schedule. Older already-published schedules receive a forward-only baseline at the first authorized change-summary read, so existing edits do not become a notification backlog. Outstanding differences are derived from the current saved schedule against that boundary; edits coalesce, reversals disappear, and response state, notes, workspace preferences, timestamps, shadows, and unrelated metadata do not create changes. A changed assignment generation alone is identity metadata, not a new responsibility.

Editors can review new/removed assignments, reassignments, unambiguous position changes, saved service occurrence changes, and known position-name changes. The recipient-focused Schedule updates review reconciles those facts with accepted content, incomplete legacy coverage, and bounded pending or uncertain work. Leaders can choose eligible volunteers and one channel, then inspect a five-minute, signed review of the exact selected scope and preview. Opening and preparing reviews send nothing; there is no change-message dispatch, permanent dismissal, or cancellation action in Phase 3C. Service changes are detected only in saved occurrence snapshots, with no explicit service-cancellation evidence in the current model. See the [Phase 3C.1 tracking record](../team-schedule-change-tracking-phase-3c1.md) and [Phase 3C.2 reconciliation record](../team-schedule-change-tracking-phase-3c2.md) for evidence, consent, privacy, query, generation, and lifecycle boundaries.

**Approval source:** Current product-owner request, “WorshipSync — Scheduling & Notifications UX Refinement, Phase 3C.2: Communicated-State Reconciliation and Schedule Change Review,” supplied 2026-12-07. The publication baseline and saved-state difference behavior remain as approved in Phase 3C.1.

**Phase 3C.3 implementation status (product-owner request, 2026-12-09):** Leaders can explicitly confirm one email or SMS channel for the exact reviewed schedule-change scope. Confirmation is authenticated, signed-review and permission checked, deterministic, and durable; operations can be reopened after leaving the page. The existing schedule email processor and SMS batch/intent/attempt/callback paths perform bounded delivery with their established idempotency, retry, consent, STOP, and uncertain-outcome protections. Only provider acceptance records the actual change content and resolves the applicable assignment differences. Assignment removals do not imply service cancellation, which remains unsupported without saved cancellation evidence. No edit-triggered messages, combined-channel delivery, new worker service, or communication ledger was added. See the [Phase 3C.3 implementation record](../team-schedule-change-delivery-phase-3c3.md) for implementation boundaries, verification, and index rollout prerequisite.

## Implementation references

These references locate current code, not additional product requirements.

- Phase 3A safe schedule reuse, additive occurrence inclusion, ownership claims, and remaining Phase 3 / Phase 4 boundaries: [implementation record](../team-scheduling-foundation-phase-3a.md)

- Editor entry: client/src/pages/Teams/schedule/ScheduleTab.tsx
- Occurrence generation: client/src/utils/teamScheduleOccurrences.ts
- Period construction and schedule selection: client/src/pages/Teams/schedule/teamSchedulePeriod.ts and client/src/pages/Teams/schedule/schedulePeriodUtils.ts
- Assignment reconciliation: client/src/pages/Teams/schedule/scheduleDraftUtils.ts
- Availability suggestion: client/src/pages/Teams/intakeAvailabilitySuggestion.ts
- Service-plan occurrence lookup: client/src/pages/Services/servicePlanOccurrences.ts and client/src/utils/servicePlanKeys.ts
- Server validation, persistence, member/public reads, and explicit sending: server/teamsAuthHandlers.js
- Shared Auto-fill and automatic draft preparation: client/src/pages/Teams/schedule/scheduleAutoFill.ts and server/schedulingDraftPreparation.js. [Phase 4B scheduling and notification safeguards](scheduling-cycles.md#phase-4-automatic-draft-preparation-and-review).
- Public schedule occurrence staffing and export rendering: client/src/pages/Teams/TeamSchedulePublic.tsx and client/src/pages/Teams/schedule/scheduleRequirements.ts
- Focused current tests: client/src/pages/Teams/schedule/, client/src/utils/teamScheduleOccurrences.test.ts, client/src/pages/Services/servicePlanOccurrences.test.ts, and server/teamsApi.test.js

## Technical design notes

The current schedule document is persisted in the teamSchedules collection. Its occurrence list is referenced by assignments, responses, guests, microphone and IEM allocations, and additional position slots. Availability forms and service plans keep their own occurrence references/keys. The Phase 1 report maps those relationships and the compatibility risks of changing them.

### Volunteer schedule assignment lookup

**Approval source:** Product-owner approval in the December 15, 2026 My Schedule performance request.

Schedule assignments are nested maps and cannot be queried by member identity. Schedule writes now maintain a derived `assignedMemberIds` array containing each primary and shadow holder, plus `occurrenceIds` for every occurrence in the schedule. Signed-in identity resolution uses church-and-user and canonical church-and-member queries. My Schedule reads the volunteer's own roster record and fetches only teammate roster members, positions, and teams referenced by matching occurrences. Signed-in and accountless My Schedule reads use the church-and-member schedule query only when `teamScheduleAssignmentIndexCoverage/{churchId}` is marked `ready` for the current index version. The reader then queries sibling schedules for those exact occurrence IDs so cross-team serving rosters remain complete. During migration or for older deployments, reads retain a complete paginated church-scoped schedule query. Visibility, archive, response, and service-plan rules remain applied by the shared projection.

All schedule writes that can change assignments or occurrences maintain `assignedMemberIds`, `occurrenceIds`, `startDate`, and `endDate` on the same schedule document. The bounded, idempotent `backfill:team-schedule-assignment-index` command re-reads each current schedule in a transaction, tracks a per-church cursor, and marks coverage ready only after the final successful page. Deploy all composite Firestore indexes and the dual-writing server before applying the backfill. Do not mark a church ready while older server instances that omit any derived field can still write its schedules. Preview first with `npm run backfill:team-schedule-assignment-index -- --church-id=<church-id> --limit=500`; apply each reviewed page with `--apply`, continuing with the printed `nextAfterId` until `complete` is true. A ready marker from an earlier index version is not valid for version 3 and must be rebuilt. The backfill is an explicit operator action and is not run by this change.

#### Date-range index rollout and production audit

Before enabling the bounded range and Upcoming readers:

1. Run the aggregate, read-only audit with `npm run audit:team-schedule-query-index -- --page-size=500`. Add `--church-id=<church-id>` to inspect one church. It reports document and coverage counts only; it does not change Firestore.
2. Review unresolvable schedule periods and active assigned occurrence keys without occurrence records. Repair malformed periods before backfill. Assignment keys whose IDs end in a valid `@YYYY-MM-DD` remain discoverable in My Schedule; preserve those assignments for explicit schedule reconciliation instead of deleting them during migration.
3. Deploy the six `teamSchedules` composite indexes from `firestore.indexes.json` with `firebase deploy --only firestore:indexes --project worshipsync-d8e28`. Wait until each is `READY` in the Firebase Console before proceeding. Firestore appends the document name to composite index ordering; retain the query order and tuple cursor used by the server.
4. Roll out the server version that dual-writes all four derived fields. Stop old writers that do not maintain the current fields before starting the backfill.
5. Preview each church with `npm run backfill:team-schedule-assignment-index -- --church-id=<church-id> --limit=500`. Apply reviewed pages in order with `--apply` and the printed `--after-id=<nextAfterId>` until `complete` is true. An unresolvable record or failed page must be corrected and retried; only a complete final page writes the version 3 ready marker.
6. Re-run `npm run audit:team-schedule-query-index -- --assert-release-ready` for all churches and once per church with `--church-id=<church-id>`. This read-only gate exits nonzero unless every inspected schedule has a valid covering period, current member and occurrence arrays, no orphaned assignment keys, and every church with schedules has ready version 3 coverage. Review the reported assignment/occurrence orphans and verify any deliberately retained legacy occurrence is represented in Upcoming by its church-local date.
7. Smoke-test signed-in and accountless My Schedule reads for bounded date ranges, Upcoming, same-date schedule tie pagination, exact-occurrence authorization, and church isolation before enabling the updated clients. Do not enable date-bounded readers while the release-readiness audit fails.

Read-only production audit on 2026-12-16 found 46 schedule documents across 3 churches. Forty-four documents lack current member and occurrence arrays; all three churches lack a ready version 3 marker. No schedule has a missing/invalid period or a period that fails to cover its occurrences. Fifteen active assigned occurrence keys have no occurrence record. This confirms the stored period dates are ready for bounded queries, while index deployment and the version 3 backfill remain required before rollout. The audit did not write production data.

The derived arrays are queried with composite `churchId` plus `assignedMemberIds` and `churchId` plus `occurrenceIds` array indexes. Identity resolution uses composite `churchId` plus `userId` and `churchId` plus `memberId` indexes. Roster, position, and team details use bounded `in` queries combined with `churchId` and their canonical entity IDs. Service plans are queried in batches by their exact church-scoped document IDs for the volunteer's occurrence dates, so other dates for the same recurring service remain unread. Schedule reads therefore scale with the volunteer's assigned schedules and the schedules serving the same occurrences after coverage is ready. The schedule index does not omit past assignments, drafts, or archived records during backfill; the reader still applies existing visibility behavior. A failed or partial backfill leaves the church on the complete-query fallback.

Schedule Undo and Redo retries use a request ID and a private per-schedule receipt ledger. The server replays the original accepted and skipped cells for the same editor and request payload, so a lost acknowledgment can recover without treating a coincidentally matching cell value as proof of success. The ledger retains the 100 most recent batch outcomes per schedule, matching the local history limit. If a receipt is no longer retained, the request uses the ordinary guarded mutation path; the client never infers acceptance from the cell's final value.



### Quick member creation from schedule cells

**Approval source:** Product-owner request, 2026-10-18.

- The normal primary-assignment picker offers Add new member alongside Add guest. Typed names prefill the compact form; first and last names are required, and mobile phone and email are optional.
- Quick creation assigns the selected team and position through the roster API's existing membership synchronization. Scheduling never reconstructs a whole-team settings update. Existing equipment flags survive omitted-field updates; explicit true/false still enable/disable them.
- Team-scoped candidate lookup exposes safe names/avatars only. Operators explicitly select an existing member or confirm that a matching name represents a different person. Selecting an existing person uses roster membership and team-profile APIs and preserves unrelated member data.
- If a creation response is lost or the server reports an uncertain failure, refresh the authorized roster before permitting another create; on-team matches also require an explicit existing/distinct-person decision.
- Creation and assignment are separate durable steps. A failed create preserves the draft; a failed assignment retains the saved member and retries using its ID. Church, team, period, schedule selection and slot changes invalidate old UI callbacks.
- Saving a phone number never records consent, sends a message, creates an account or issues an invitation. Administrators may separately record already-obtained consent using the existing consent modal, only after current server eligibility confirms consent is needed. STOP restrictions remain enforced.

Regression coverage: ScheduleAssignmentPicker.test.tsx, TeamsAndServices.test.tsx, server/teamsApi.test.js, and the scheduling quick-member browser suite.


Unified workspace Phase 1 (product-owner request, 2026-10-19): establish a pure Team/date-range read model across saved owners and generated occurrences, preserving saved occurrence keys, staffing overrides, custom services and unsafe legacy rows. Summary-only owners remain explicitly unhydrated, never empty staffing. This phase extracts stable period logic but preserves existing selection/editing, overlap review, publication, permissions and communication. Unified grid integration and owner-aware mutations are deferred. See the [Phase 1 implementation and integration boundaries](../unified-scheduling-workspace-phase-1.md).

### Publication event retention and Firestore TTL

`teamSchedulePublicationEvents` is a delivery outbox for publication security audits, Teams updates, and public service-plan invalidations. Pending records have no `expiresAt`; the existing recovery worker continues retrying them. Successful records receive a native timestamp 30 days after `completedAt`. Firestore TTL deletes only documents in this collection group. The durable `securityEvents` audit collection is separate and has no publication-event TTL policy.

The repository declares the policy and a single-field index exemption in `firestore.indexes.json`. This declaration does not configure the live Firestore database until the index configuration is deployed. The current `.firebaserc` default project is `worshipsync-d8e28`, using the default database in `nam5`.

To configure or verify the live policy:

1. Deploy the checked-in configuration: `firebase deploy --only firestore:indexes --project=worshipsync-d8e28`. Its `fieldOverrides` entry enables TTL for collection group `teamSchedulePublicationEvents`, field `expiresAt`, and sets `indexes: []` to exempt that unused field from single-field indexing. This repository's `npm run firebase:update-indexes` script runs the same deployment target.
2. Or create the policy in Google Cloud Console: open **Firestore > Databases**, select `(default)`, open **Time-to-live**, choose **Create policy**, enter collection group `teamSchedulePublicationEvents` and field `expiresAt`, leave the expiration offset at zero, and create it. In **Indexes > Single-field**, exempt `expiresAt` for that collection group. The Firestore index reference describes combining TTL and an empty `indexes` list in a field override: [TTL and field overrides](https://firebase.google.com/docs/reference/firestore/indexes).
3. Or run `gcloud firestore fields ttls update expiresAt --collection-group=teamSchedulePublicationEvents --database='(default)' --project=worshipsync-d8e28 --enable-ttl`, then add the same single-field indexing exemption in the Console or deploy the checked-in `firestore.indexes.json` override. Check the active policy with `gcloud firestore fields ttls list --collection-group=teamSchedulePublicationEvents --database='(default)' --project=worshipsync-d8e28` and confirm it in the Console. Writing `expiresAt` alone does not enable deletion. Firestore typically deletes expired documents within 24 hours, but that timing is not guaranteed ([TTL behavior](https://cloud.google.com/firestore/docs/ttl)). TTL deletes require billing and incur delete charges ([Firestore pricing](https://cloud.google.com/firestore/pricing)).

Completed outbox records created before `expiresAt` was introduced will not be TTL-deleted until backfilled. The bounded, idempotent backfill uses `completedAt + 30 days`, skips pending records and already populated fields, and processes at most 500 records per invocation. Preview one page with `npm run backfill:team-schedule-publication-event-ttl -- --limit=500`; apply a reviewed page with `npm run backfill:team-schedule-publication-event-ttl -- --limit=500 --after-id=PASTE_NEXT_AFTER_ID --apply`, using the `nextAfterId` printed by the preceding page until it is `null`. The script requires the normal Firebase server credentials and is not run automatically. No TTL policy has been applied to the live project by this code change.
