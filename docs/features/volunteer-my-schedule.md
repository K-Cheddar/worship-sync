# Unified volunteer My Schedule

Contract status: Confirmed product intent. Personal access is standard functionality for all churches, with no feature flag or church activation mechanism.
Approval source: product-owner request, 2026-10-18, “Unified My Schedule for All Volunteers.”

The October 21, 2026 “Simplify My Schedule Cards and Share the Service Card Design” request supersedes the My Schedule availability-card decision below. My Schedule is assignment-focused; this does not revoke or migrate any form, recipient, answer, intake link, or established form-submission API.

**Current workspace decision (2026-11-22):** The unified My Schedule request supersedes the assignment-only page boundary above and the earlier two-destination volunteer navigation below. My Schedule is the single volunteer self-service workspace; prior phase sections record the behavior when those decisions were made.

## Product decisions

- Assigned volunteers can read the order of service through either access method even when public sharing is off. My Schedule uses the saved logical service or group identity and displays the actual scheduled date. A combined plan is the only plan shown when it exists, including when it has no items. Otherwise, volunteers can select applicable individual plans in schedule order. After a split, only assignments that still identify the group can show its plan. Reading a plan never enables sharing. Confirmed by the December 15, 2026 My Schedule service plan retrieval request and follow-up decisions.

- Personal links, recovery and administrator controls are available to every church. Required security configuration is documented in [deployment prerequisites](../volunteer-portal-deployment.md); missing configuration fails closed and never creates fallback authority. Approval: October 21, 2026 Remove Volunteer Portal Feature Flag request.
- My Schedule's range selector defaults to Upcoming and supports This month, Next month, This quarter, Next quarter and Custom. The initial assignment summary is bounded by selected church-calendar dates; custom ranges are limited to 366 days. It returns the volunteer's own assignment rows and plan-availability indicators, without teammate rosters or plan contents. Opening a service loads that occurrence's roster; opening its Service plan tab loads plan contents. The full range roster is loaded only when requested. Search is performed by the server inside the selected date range and checks service/date, teammate names, position names, and plan content; team/service filters remain presentation filters. Show past services applies only inside the selected range. The existing no-range API contract remains available to deployed clients. Bulk acceptance receives and enforces the same date range on the server; search and display filters do not narrow what acceptance changes. Upcoming first uses the current church-local month and resolves to the month of the next personal assignment when that month is empty. Confirmed by the December 15, 2026 WorshipSync schedule loading and performance request.
- A successful range-summary refresh is authoritative for the current list. It invalidates previously loaded roster, plan, and full-range roster data, and reissues active server-side searches so removed or reassigned services cannot remain in search results. The active detail is reloaded when needed, and other details are fetched again only when opened. A failed Upcoming fallback remains retryable, while a successful empty result is presented as an empty schedule. This preserves bounded summaries and lazy roster, plan, and export loading.
- Home's assignment summary is independent of the My Schedule range. It queries published future schedule periods from today onward and returns personal assignment summaries without teammate rosters or service-plan contents. It uses the authoritative member identity and publication/archive rules shared with My Schedule. Home combines current service, next upcoming service, and additional personal assignments under What's happening. It deduplicates by authoritative occurrence and assignment identity, shows the volunteer's positions and response states on a matching service card, and uses the shared individual response mutation and reconciliation flow for direct Accept/Decline actions. Additional assignments prioritize unanswered responses, include future periods beyond the current month, and provide a My Schedule link when the summary is capped.
- Range-scoped reads use persisted schedule `startDate`/`endDate` overlap fields. Firestore requires composite indexes for the church/range overlap query and for the member-indexed future summary query; the assignment index coverage fallback remains period-bounded. No schedule-field backfill is required for schedules that already carry period dates. Existing records without period dates are not discoverable through these new bounded queries and must be surfaced by verification before rollout.
- Phase 3 completion is an end-to-end workflow, not removal of the flag alone. An active roster member needs no account, Firebase login, human church membership or Teams permission. Volunteers with no assignments still have Time Off. Availability forms remain available through existing intake links. Temporary ingress/data failures offer an explicit retry; usable ingress remains only in memory until successful redemption or definitive denial. Background access failures keep mounted unsaved dates and provide personal-link guidance. Confirmed by the October 21, 2026 Complete and Enable Accountless My Schedule request.
- Account and accountless volunteers use the same My Schedule renderer and volunteer business operations. The server resolves church/member scope from a human session or validated personal credential; request member IDs never establish identity.
- Both identities can read their current and previous assignments and own responses, respond individually, accept all unanswered, manage time off, see conflicts and teammate display names, read permitted service details, and use applicable self-service preferences. Preserve signed-in filters, navigation, exports, history and account capabilities. Availability forms stay in their existing intake flow.
- Historical Phase 2B decision (superseded 2026-11-22): availability requests first used a separate recipient-scoped My Availability surface. The current unified workspace shows active requests within My Schedule; signed-in volunteers and personal-link volunteers still share the same scoped operations and may access only their own authorized requests. Approval of the earlier separation: current product-owner request, 2026-11-16.
- Private notes, teammate contacts/responses, administrative data and Draft assignments are excluded. Missing schedule publication metadata retains legacy Published semantics. Publication and notification delivery remain separate.
- Phase 5A permits a church administrator to opt into one grouped email after a leader manually publishes a schedule. Each email includes only that volunteer's assignments and reuses the existing signed accept/decline response links. Accountless volunteers may respond without creating an account; signed-in response and My Schedule workflows remain authoritative. Sending and republishing never reset existing responses, and email provider acceptance does not confirm inbox delivery. Approval: WorshipSync Phase 5A request supplied 2026-11-30.
- Phase 5B permits a church administrator to opt into one confirmation-request follow-up after a volunteer's initial schedule email is accepted by the provider. It contains only that volunteer's unanswered upcoming assignments and opens the existing signed response page with one Review & Respond action. Accountless and signed-in responses use the existing authority and remain the only source of assignment response state. The email does not count as an answer, and sending, retries, unpublishing, or reassignment never reset or infer an answer. It is distinct from the post-response `assignment_confirmation` email. Approval: WorshipSync Phase 5B request supplied 2026-11-30.
- Phase 5C permits an explicitly enabled, seven-day-default upcoming service reminder email for eligible published assignments. Accepted assignments may qualify without a prior notification; pending assignments require immutable provider-accepted initial-email evidence for the current volunteer and exact assignment coverage, and are labeled as needing confirmation. Later failed or uncertain attempts do not erase accepted-member evidence. Each reminder includes only that volunteer's positions for one logical service occurrence and uses the existing personalized response link, so accountless volunteers can review or respond without an account. Related initial and confirmation follow-up emails use the existing 24-hour spacing rule and another volunteer's delivery timestamp cannot delay this reminder. Sending never changes an assignment response. Reminder eligibility rechecks the current schedule, holder, response, contact, preference and automation settings through the final dispatch fence. No provider call begins after the earlier of due plus 72 hours or service start. Provider acceptance does not confirm inbox delivery. Approval: WorshipSync Phase 5C request supplied 2026-12-01.
- Phase 6A leaves the existing signed/accountless and signed-in Accept/Decline response paths authoritative. A decline on an upcoming primary assignment remains recorded on the volunteer's current assignment while a leader reviews a replacement; listing candidates and preparing a reviewed invitation do not infer, reset, or change that response. Shadows do not create primary vacancies. Approval: WorshipSync Phase 6A request supplied 2026-12-01.
- Accept all unanswered checks persisted responses in each schedule transaction. Existing answers survive concurrent bulk acceptance. Multi-schedule outcomes identify committed schedules and failures; retry skips completed answers.
- Both identities use Phase 1B's canonical pending-only acceptance over upcoming published primary assignments. Past occurrences, Drafts, existing answers and unrelated response metadata remain unchanged. Both clients follow bounded schedule pages and share partial-completion feedback. Personal credential/session generation and member authority are checked inside every independent schedule transaction, including retries. Confirmed by the October 21, 2026 Shared Volunteer Bulk Response fix request. Individual and legacy schedule-link responses retain explicit Accept/Decline semantics.
- The October 21 assignment-card decision kept availability requests outside My Schedule at that time. The November 22 unified-workspace decision supersedes that page boundary while preserving the card behavior: each assignment shows only the volunteer's actual positions and Teams; primary and shadow assignments keep their existing identities and response semantics; past answers remain read-only. Existing intake links, including `/a/:token`, recipient records, saved answers, public routes and form-submission endpoints remain unchanged. No availability data is migrated or deleted.
- Individual Accept/Decline changes display a new confirmed answer only after the operation returns `success: true` with the same response, or an authoritative schedule refresh shows that answer. After a rejected, malformed, or ambiguous write result, refresh the schedule without resubmitting. If that refresh fails, keep the prior confirmed answer and pending count, label the attempted response unconfirmed, and offer a refresh-only retry; block bulk acceptance until the individual response is resolved. Human-session and personal-link access use the same behavior. Confirmed by the October 21, 2026 “Shared Service Card and My Schedule Reliability Improvements” request.
- Individual response attempts belong to one church, volunteer identity, and exact assignment, independent of date range, search, or display filters. An unresolved attempt survives navigation between Home and My Schedule for the lifetime of the open application session and keeps a refresh-only recovery action available when its assignment is no longer visible. An authoritative different response remains the displayed answer. No ambiguous write is replayed automatically.
- Upcoming and past assigned services can be organized by month or service. Service groups use the occurrence's complete service ID set so a combined service appears once. Search and service/team filters use the assignment schedule and the volunteer's actual assignments; pending-only bulk acceptance remains separate and applies to all unanswered upcoming assignments regardless of filters. Time Off, service details and personal links remain available in their existing flows.
- Unsaved time-off drafts own their baseline dates and revision together. Refreshes, other successful actions and HTTP 409 cannot rebase a dirty draft. Conflicts preserve edits and require explicit review/discard before re-editing against current saved dates. Successful saves invalidate older page loads. Confirmed by the October 19, 2026 Final Correctness and Pilot Readiness request.
- The Time Off editor stays mounted while the volunteer changes My Schedule ranges or opens service details. Its dirty dates, note editor, and original baseline remain together until save or explicit discard. The application can refresh surrounding schedule data after a long resume without reseeding a dirty draft.
- Time Off summaries count only valid entries that have not ended in the configured church timezone, including ongoing ranges. Incomplete entries remain editable through collapse/reopen, do not increase the upcoming count, keep the separate Unsaved changes indicator, and block saving until completed or removed. Historical records and existing conflict protections remain intact for both access types. Confirmed by the October 21, 2026 Time Zone Contract Alignment and My Schedule Time Off Fix request.
- After a time-off HTTP 409, saved-date comparison and Discard require a successful current-identity, current-request refresh with a nonempty revision advanced from the draft baseline. Failed, pending, unchanged, missing or older revisions preserve the editable draft and original revision, with Save and Discard blocked and an inline retry. Personal failures retain personal-link guidance. Confirmed by the October 20, 2026 conflict-refresh correction request.
- Time-off revision, ownership and archive checks and the field-limited update must commit atomically. Concurrent unrelated administrative fields and archive state must survive. A later digest failure cannot turn a durable save into a failed mutation.
- Personal bearer credentials bind one church/member, expire after a configurable 90 days, are reused while valid, and never extend on reads. Replacement invalidates earlier credentials and sessions. Deliberate administrative revocation prevents verification-based restoration until authorized administrative restore.
- Valid personal access opens My Schedule. Authentic expired access offers explicit identity verification, then automatic fresh access. Recovery requires an independently verified uniquely mapped phone or verified unique email. Consent alone proves no identity; shared contacts cannot select a member. Unknown contacts receive generic responses. No eligible channel means administrator help.
- Browser portal sessions are isolated from human/admin sessions. Legacy 120-day schedule-response and limited availability tokens never acquire personal portal authority.
- Initial schedule SMS will contain church identification, a brief schedule-ready notification, one personal link and opt-out wording. Exact reviewed body/URL must match dispatch; changed/expired credentials require fresh review. Preserve explicit approval, consent, STOP, durable delivery identity and uncertainty fences. No automatic sends, reminders or production dispatcher activation.

## Recovery safeguards

Approved by the product owner in this conversation on 2026-10-18: 10-minute
single-use codes, five guesses, 60-second resend cooldown, at most five sends per
contact/member per hour, 20 per IP per hour, and 200 per church per hour. Enforce
these budgets durably. Existing unverified contacts remain ineligible until an
administrator establishes independent possession verification. Consent is not
possession proof; do not derive the latter from an administrative consent entry.

Duplicate-contact eligibility normalizes legacy phone formats before allowing
recovery. The October 20, 2026 review-fix request authorizes a bounded lookup
after migration. Replacing the legacy scan requires a
church-scoped contact index keyed by a keyed hash of the church, channel, and
normalized contact. A safe migration must dual-write the index on every contact,
archive, and church-membership change; backfill existing members; record collisions
instead of choosing one member; and audit index coverage before reads can rely
on it. Keep the roster scan as the authority until the backfill and every
contact writer are covered, then retain a fail-closed path for incomplete or
ambiguous index entries. Contact uniqueness must remain scoped to one church.

The index is derived `volunteerContactKeys` and `volunteerContactKeyId` fields on
each roster document. Contact, archive and church changes update those fields in
the same commit; colliding members remain separate indexed documents. Church
coverage markers enable indexed reads only after backfill and audit with the
current key. Unmigrated/key-mismatched churches retain a paginated authoritative
scan without a 5,000-member rejection. See the deployment procedure in
[review fixes](../volunteer-recovery-review-fixes.md).

Lost-link recovery filters stale/ineligible verification records before requiring
one eligible church/member identity, and keeps public responses non-enumerating.
All human My Schedule reads and writes use the bootstrap's strict roster identity
resolver; ambiguous, malformed or incomplete links return an account-link error.
No active linked record retains the existing empty-read/unlinked-write behavior.

## Implementation record

See [implementation plan](../volunteer-portal-plan.md). Required milestones are
A shared core, B personal access/recovery, C shared UI, D compact messaging.
This contract records approved intent, not proof that those milestones have shipped.

## My Availability: Phase 2B-2 (2026-11-18; separate page superseded)

**Approval source:** current product-owner request for Phase 2B-2, 2026-11-18.

### Before behavior

Volunteers could respond to a request through its existing form link, but had
no consolidated place to review their saved availability requests. My Schedule
remained focused on assigned services and Time Off.

### Initial behavior at that milestone (editor behavior is defined in Phase 2B-3 below)

- At that milestone, signed-in volunteers opened **My Availability** at
  `/my-availability` and accountless volunteers used `/s?view=availability`.
  These URLs remain compatible and now focus availability within My Schedule.
- Open requests with unanswered service dates appear under **Needs response**;
  submitted open requests appear under **Submitted responses**. Each date
  offers **Available**, **Unavailable**, or **Not answered**. An unanswered
  choice is neutral and does not count as unavailable.
- Saving sends the changed answers, explicit clears, and the per-occurrence
  revisions returned by the server. An omitted answer is preserved; **Not
  answered** clears only the selected occurrence, and grouped historical dates
  apply that clear to their proven raw occurrence IDs. A conflict keeps the
  volunteer's draft, displays the original and latest answers for review, and
  requires an explicit choice before another save. When a network result is
  uncertain, the client reads the server state and does not blindly repeat the
  write.
- Date and time labels use the configured church service timezone when present.
  If it is missing, the service date remains visible and the time is omitted
  rather than silently substituting the browser's timezone.
- My Schedule was assignment-only at that milestone. It now includes the
  availability section; the existing Time Off and scheduling eligibility
  behavior remains unchanged.

### Behavior intentionally unchanged

Existing form links, submissions, recipient records, saved answers, and
revision-aware APIs remain in place. The availability response editor does not
change blockouts, recurring serving preferences, positions, profile data,
consent, assignments, messages, or notification behavior. Preference
self-service was added later under Phase 2B-4.

## My Availability response simplification (Phase 2B-3, 2026-11-19)

**Approval source:** Current product-owner request, “Simplify My Availability
and Correct Request Statuses,” 2026-11-19.

### Before behavior

My Availability used three choices for every service and grouped all open
requests with unanswered dates under **Needs response**. Saved answer counts
could look like a submitted response even when the request had never been
submitted, and closed requests shared the previous-responses group.

### After behavior

- A new request with no saved answers uses positive service checkboxes. Checked
  means available. Before first submission, a confirmation shows the resulting
  available and unavailable counts; submitting no checked services asks the
  volunteer to confirm they are unavailable for all services.
- For a first response containing partial legacy answers, and for any saved
  response with unanswered dates, the editor retains the three-state choices.
  Unanswered dates stay absent from the submitted map unless explicitly changed.
- Fully answered responses use checkboxes prepopulated from saved available
  answers. **Edit individual answer states** exposes Available, Unavailable and
  Not answered so a previously saved answer can be cleared. Checkbox choices
  are expanded to a complete map only when the volunteer submits.
- `respondedAt` or `submissionId` from the existing recipient-scoped read is the
  submission signal. Answer counts, opening the editor and local draft changes
  do not mark a request submitted. An accepted save response or authoritative
  read updates the visible status; a failed or uncertain write does not infer
  completion from an answer-map match alone.
- Open requests without submission metadata appear under **Needs response**;
  open requests with submission metadata appear under **Submitted responses**,
  with unanswered dates called out. Routine reads omit closed or expired
  requests. Volunteers can explicitly choose **Show past requests** to load
  read-only summaries, then open one authorized request at a time. Revoked or
  archived requests remain unavailable.
- Request cards show a compact service-date range, service count, deadline and
  accurate response summary. Full service names, dates and times remain inside
  the request and use the church timezone.

### Behavior intentionally unchanged

Both signed-in `/my-availability` and accountless `/s?view=availability` keep
their existing authorization and recipient scope. Saves use form-scoped
occurrence IDs and revision snapshots. The server preserves omitted answers;
only an explicit authenticated clear removes a saved occurrence, while public
accountless form links remain unable to clear an existing answer implicitly.
HTTP 409 review, uncertain-save reconciliation, dirty-draft preservation,
navigation protection and the existing three-state backend
model and Auto-fill interpretation remain unchanged. Existing `/a/:token` links,
public positive-selection checkboxes, submissions and response APIs remain
compatible. No reminder automation or preference storage is introduced.

## Active availability reads and unified-page integration (2026-11-20)

**Approval source:** Current product-owner request, “Optimize Volunteer
Availability API and Prepare for Unified My Schedule,” 2026-11-20.

- Routine reads return only active, unarchived `team_availability` forms whose
  response deadline (or legacy form end date) has not passed on the church's
  calendar date. Recipient and current Team membership are checked under the
  server-resolved church/member identity; revoked and out-of-scope recipients
  are omitted. Open unanswered and open submitted requests remain editable.
- Expired, inactive, archived, revoked and no-longer-in-scope requests are
  omitted from volunteer reads. Their stored records and answers remain intact;
  administrative form, reporting and audit paths retain their historical
  records. There is no new volunteer history endpoint or client-controlled
  authorization bypass.
- Existing callers retain the full `requests` response by default, now scoped
  to current requests. `summary=1` returns minimal `requestSummaries` and
  scheduling preferences without occurrence projection or revision snapshots.
  A full read may include `recipientId`; the server checks that exact recipient
  against the resolved identity before loading its form details. Signed-in and
  personal-link API adapters support both options.
- Preferences remain in the availability response even when no current
  requests exist. Existing schedule data already supplies member identity,
  revision, blockout dates and service timezone. Its signed-in member object
  currently includes preference fields; the accountless member projection
  omits them. Reuse schedule data where present, and use the availability
  summary preferences for accountless access. Keep the summary operation
  independent so a delayed or failed availability read cannot hold back
  assignments. Load full request details and revision snapshots when the
  volunteer opens a summary.
- Routine full reads reconcile only returned active requests that can contain
  a matching identity; active summaries and past-request summaries skip that
  work. Opening one past request may reconcile that selected form. Closed
  history never triggers reconciliation during a routine read. If evidence is
  incomplete or conflicting, the projection retains its integrity-safe
  behavior and revision checks.
- Firestore uses bounded form and recipient queries, deduplicates forms and
  Team reads, and caps each collection's work. The required composite indexes
  are declared in `firestore.indexes.json`; deploy them before production use.
  See [the API performance record](../volunteer-availability-api-performance.md)
  for measured results and emulator limitations.

## Volunteer workspace layout and navigation (owner request, 2026-11-20)

### Before behavior

My Schedule and My Availability centered and capped the combined sidebar and
content frame. Their separate page markup had no shared collapsed-sidebar
state. Volunteer section links could change routes while Time Off or an
availability response was dirty.

### After behavior

At that phase, both pages used the same full-width workspace frame and
volunteer-specific sidebar/drawer navigation. This layout and its two-section
navigation were superseded by the November 22 unified My Schedule workspace.
The current workspace has one app Menu, no volunteer sidebar or volunteer
bottom navigation, a readable-width content column, and safe-area scroll
padding. Dirty editors still guard navigation and block it during saves.

### Behavior intentionally unchanged

Availability forms retain their occurrence scopes, answers, unanswered keys,
revision snapshots, request deadlines, authorization and save semantics. Past
occurrences remain in an editable form while its server-owned deadline allows
responses. Their compact group-level past indicator does not disable editing. Time Off
continues to use its existing conflict and revision checks. No service
occurrence, form, response or schedule data is migrated by this layout change.

### Historical grouped and individual occurrences

New availability forms already omit a standalone occurrence when the saved
schedule and current service catalog prove it belongs to the same grouped
service/date. Form updates preserve issued occurrence scopes. For historical
forms, My Availability projects an exact grouped/standalone pair as one logical
card only when the current service group and a saved schedule snapshot confirm
the same church-local date and service identity. The projection is read-only:
the original form occurrence IDs, `serviceAvailability` entries and individual
revision counters remain stored. Saving from the one card writes the selected
answer through to every original ID and submits every original revision.

When the saved answers agree, or only one ID has an answer, the card displays
that answer. When the IDs contain different answers, the card does not choose
one. An unresolved conflict in the focused editor offers Available, Unavailable
and Not answered only for that occurrence and requires an explicit choice
before saving; a closed request stays read-only and asks the volunteer to
contact an administrator. Forms with no matching saved
schedule, missing identity evidence, a changed service group, multiple distinct
saved group memberships or incomplete schedule evidence keep the original rows
visible. Archived schedule snapshots can prove an issued form's past identity;
archiving prevents future scheduling but does not erase that evidence.
Independent services on the same date remain separate. The reported
November 7/14/21/28 records are resolved only where these checks pass;
unresolved pairs stay visible for administrative review. No broad migration,
form rewrite or response-history deletion occurs.

Auto-fill continues to honor an explicit unavailable answer on the same saved
group/date when it is stored under one of that grouped service's historical
individual IDs. Unanswered responses remain neutral, and ranking behavior is
unchanged.

## Volunteer workspace consolidation and preference self-service (Phase 2B-4, 2026-11-20; historical navigation superseded)

The home launcher presents one **My Schedule** card at `/my-schedule`,
described as **Assignments, availability, and time off.** At that milestone,
the shared workspace sidebar and mobile navigation linked to both My Schedule
and My Availability. The November 22 unified-workspace request supersedes that
navigation and page split. Signed-in `/my-availability`, accountless
`/s?view=availability`, schedule links and existing `/a/:token` request links
remain supported; `/my-availability` and `/s?view=availability` now focus the
availability section within My Schedule.

My Availability removes the standing overview, unanswered-date and Time Off
paragraphs, routine checkbox instructions and repeated per-card past labels.
It keeps the request name/deadline, action heading, compact group-level past
counts and concise three-state guidance only when that editing mode is in use.
The shared service-occurrence grid, whole-card `Checkbox`, existing
`SegmentedControl` and design-system `Select` are reused. The first all-empty
response still requires confirmation, partial responses retain the three
states, and revision/409/uncertain-save recovery remains active.

The **Scheduling preferences** section below requests shows the member's saved
serving frequency and recurring availability, collapsed to a summary until
**Edit preferences** is selected. Saving is explicit. Signed-in and personal
link callers use self-scoped writes; the server derives the member from the
session, validates only serving frequency and recurring-week values, compares
`expectedUpdatedAt` transactionally, and updates only these two fields plus
revision/audit stamps. A stale or concurrent profile change returns 409. Drafts
remain until the volunteer reviews the latest values and explicitly keeps or
replaces them. Empty recurring-week selections still mean every week is
eligible; selected weeks remain hard scheduling eligibility rules.

General intake remains the existing onboarding and administrator-requested
form system. It may collect enabled personal details, positions, availability,
scheduling preferences, serving frequency, blockout dates and notes. Dedicated
`team_availability` forms continue to collect service-date availability. The
unified My Schedule workspace provides recurring response editing, preference
maintenance, assignments and Time Off. Existing form links, submissions,
history and review remain intact. An intake response still changes only the
enabled, explicitly submitted fields under its existing rules, so volunteers
are not asked to resubmit the whole onboarding form each month.

## Unified volunteer workspace (2026-11-22)

My Schedule is the single volunteer destination for Time Off, Scheduling
Preferences, active availability requests, upcoming assignments and collapsed
past assignments. The existing Home launcher card remains the entry point;
there is no separate volunteer sidebar or bottom navigation. The normal app
header and Menu remain.

Signed-in and validated personal-link sessions use the same workspace. Legacy
`/my-availability` and `/s?view=availability` destinations remain compatible
and focus the availability section. `/my-schedule` and `/s?view=schedule`
continue to open the same workspace. An optional `availabilityRequest` query
selects a recipient-scoped request after authorization; it carries no personal
session credential. Existing `/a/:token` intake links continue to use the
public intake flow.

Initial schedule/Time Off/member data and `loadAvailability({ summary: true })`
load independently. The summary supplies active request cards and preferences
without occurrence lists or answer revisions. Opening a request loads only its
authorized `recipientId`; closed history is fetched only after the volunteer
chooses its secondary history action. Assignment cards and availability remain
usable when the other read fails. The page reuses the established Time Off,
assignment-response, preference and availability editors, including their
revision checks, conflicts, uncertain-save recovery and shared navigation
guard. Small schedules omit search and filters until needed; larger schedules
can open the existing controls.

The code change does not deploy Firestore indexes or establish production
request latency. The index and production verification requirements remain in
[deployment prerequisites](../volunteer-portal-deployment.md) and the
[availability read-path record](../volunteer-availability-api-performance.md).

After a confirmed Time Off or Scheduling Preferences save, the server returns a
minimal member snapshot from that same transaction, including the shared
revision and the saved fields needed by both editors. An explicit conflict or
uncertain-save refresh can request the same safe member projection from the
existing availability read, without an extra member lookup. Routine startup
summaries stay compact. My Schedule adopts snapshots without refreshing
assignment responses. A clean editor can use the latest saved state on its next
edit; a dirty editor keeps its draft and original revision and uses the existing
explicit conflict review. A rejected mutation is never retried automatically.
Confirmed by the product-owner request for the Unified My Schedule reliability
review, 2026-11-23.

## Focused availability response editor (2026-11-23)

**Approval source:** current product-owner request, “WorshipSync — Simplify Availability Editing and Introduce a Focused Subpage,” 2026-11-23.

### Before behavior

Request cards were whole-card buttons. Opening one expanded its editor inline below Time Off and Scheduling Preferences. Volunteers could switch between a checkbox list and three choices for every service, even when a request only needed a routine available/unavailable response.

### After behavior

- Request cards are informational containers. Only the reusable **Respond** or **Change response** button opens a request. The action uses the existing CTA variant when no response is submitted and the secondary variant when a response exists.
- Opening a request adds its recipient-specific availabilityRequest query value to the existing route. My Schedule keeps its application header and Menu while showing only the selected request, service checklist and necessary review, conflict or recovery UI. **Back to My Schedule**, browser Back and Forward return to the surrounding workspace; the existing navigation guard protects dirty drafts and in-flight saves. Direct recipient links open the same focused view.
- The routine editor uses one checkbox per logical service, grouped by church date, with a compact selected count and Select all where applicable. A checked service is available. For a new response, Review response confirms the complete available/unavailable counts; selecting no services retains the existing all-unavailable confirmation.
- Previously saved available services stay checked and unavailable services stay unchecked. Historical unanswered services remain unanswered until the volunteer selects them or uses the contextual **Mark unavailable** action. **Clear response** returns an existing answer to unanswered when supported. Unresolved grouped/standalone answer conflicts still require one explicit choice in the affected service only. A partial response is never silently completed.
- An accepted save updates the request summary and returns to My Schedule with concise success feedback. An uncertain outcome keeps the editor and draft until an authoritative read reconciles it. Opening a request fetches only its recipient detail; a direct focused link skips overview summaries and assignments until the volunteer returns to the workspace.
- Historical alias projection remains server-owned. Proven grouped and standalone aliases render once and save to every original occurrence ID and revision. Exact church/team scope, group membership, service identity, timezone date and saved schedule evidence remain required; unknown or conflicting evidence never causes a guessed merge. Archived schedule snapshots remain eligible historical evidence because archiving prevents future scheduling but does not erase the identity of a service already on an issued form.

### Behavior intentionally unchanged

Signed-in and accountless volunteers share this editor and its existing recipient-scoped authorization. The /my-schedule, /my-availability, /s?view=schedule, /s?view=availability, recipient-specific deep links and /a/:token routes remain supported. Availability writes retain the complete scoped map, original occurrence IDs, revision snapshots, HTTP 409 review, uncertain-save reconciliation and no-automatic-retry behavior. Auto-fill continues to treat unanswered availability as neutral. Assignment responses, Time Off, scheduling preferences, request deadlines and historical records remain unchanged; no data migration or deletion is introduced.


## Final availability correctness and save acknowledgment (2026-11-23)

**Approval source:** current product-owner request, “WorshipSync — Final
Availability Correctness, UX Polish, and Performance,” 2026-11-23.

- Historical grouped and standalone occurrences are reconciled order-independently only with exact church/team, group, service, date and saved-schedule evidence. A proven logical service appears once while retaining every raw response occurrence ID, answer and revision. Unknown or contradictory identity remains separate and visible for review; names alone never prove identity.
- A successful availability mutation returns a minimal request summary from the same commit, including recipient, form, display name, deadline, response timestamp and submission ID. It includes no occurrence projection. The focused editor updates the overview from this committed summary without a second detail read; uncertain or incomplete acknowledgments still require an authoritative read before the client reports success.
- On HTTP 409, the volunteer can compare the original answers, current saved answers and local draft. Keeping a draft is available only if the canonical and raw occurrence scope is unchanged: locally changed or explicitly cleared choices remain, while untouched choices adopt the latest saved state and revisions. If scope or alias mappings changed, **Use latest answers** reloads the current map and revisions before further editing. Choosing the latest state removes stale clear and conflict-resolution metadata.
- **Select all** selects every eligible service while leaving unresolved conflicts for an explicit service choice. The selected count includes all services. **Clear response** and **Mark unavailable** are contextual service actions; checkbox cards use one visible border and retain full service/date/time labels for assistive technology.
- Switching recipient-specific routes invalidates the earlier in-flight detail read. Late results cannot replace the newly requested service list or leave its loading state attached to the prior request.

Behavior remains recipient-scoped for signed-in and accountless volunteers. Writes retain per-occurrence revision checks, full form scope, explicit conflict review, uncertain-save reconciliation and no automatic retry. Unanswered stays distinct from unavailable and neutral to Auto-fill. No response history is migrated or deleted.

## Personal credential foundation: Phase 2 contract (2026-10-21)

**Approval source:** current product-owner Phase 2 request, after the explicit request to merge local `in-progress` into `in-progress-2` (merge `0ca4eb74`). This section defines the credential foundation. The broader renderer, recovery and messaging code arrived in that merge; this phase does not expand or activate those later workflows.

### Confirmed lifecycle and authority

- A bearer is 192 random bits, scoped to one authoritative church/member pair. Contact values and names never establish identity, even when shared or identical.
- Default issuance lifetime is 90 days, configurable by `AUTH_VOLUNTEER_ACCESS_DAYS`. Expiry is fixed at issuance. My Schedule reads, redemption, refresh and reuse never extend expiry or rotate a valid credential.
- `prepare(identity)` is an intentional server operation. It issues only when no current valid credential exists, otherwise returns the identical valid token and expiry. `current(identity)` recovers an existing active credential only and never issues. Neither operation belongs in ordinary page GET/bootstrap/background reads.
- A damaged, missing, wrong-key or substituted live envelope fails token recovery with an operational error. It cannot silently authorize replacement. Digest-valid authority does not depend on recovering a delivery envelope; a damaged delivery envelope does not mint a different bearer.
- Administrative revocation persists separately from credential expiry. Expiration and contact recovery cannot clear it. Only an authorized explicit restore permits new issuance. Restore never revives an old token/session. Repeated revoke/restore of the same state is idempotent.
- Intentional replacement requires a stable 16-128 character `requestKey`. A receipt under the access record binds the resulting generation/digest and actor to that operation. Retrying the same committed request returns its existing valid credential; a superseded/expired receipt returns conflict, never another rotation or resurrection. Future notification/admin workflows must retain their operation key through an uncertain response. The existing member-editor control retains only this non-secret operation ID in church/member-scoped sessionStorage through retries and editor reloads; successful lifecycle adoption clears it. No bearer/envelope enters that storage.
- Only one active generation is authoritative. Replacement/revocation invalidates all older tokens and portal sessions immediately at their next authorization check. Member archival/deletion also ends access. These operations never create church memberships, Firebase accounts, ordinary human sessions, or Teams permissions.

### Storage and key management

`volunteerPersonalCredentials` is looked up by domain-separated HMAC-SHA256 token digest. `volunteerPersonalAccess` owns generation, revocation, current digest and the server-only encrypted delivery envelope. `volunteerPersonalSessions` stores digested random session identifiers and credential ownership. Browser Firestore rules deny all direct reads/writes.

New access IDs are SHA-256 over a domain-separated church/member tuple, independent of the encryption key. Legacy keyed IDs are found through an exact, bounded church/member query; ambiguous records fail closed. Existing legacy records retain their identity rather than resetting revocation. No schedule or roster migration is performed.

Envelopes use AES-256-GCM with a fresh 96-bit nonce and a 128-bit tag. Version `v2` authenticates the domain/version, church, member, credential digest and generation. The encryption derivation is separate from token/session/CSRF digest domains. Version `v1` compatibility is confined to reading its original envelope and validating the recovered token against authoritative digest/generation; intentional reuse upgrades it to v2 without changing token or expiry. Ordinary reads do not rewrite it.

Provision a dedicated high-entropy `AUTH_VOLUNTEER_PORTAL_SECRET` (at least 32 random bytes, encoded for storage), held only in the server secret store and backed up according to deployment policy. Missing keys fail closed. There is one configured key, not an automatic keyring: changing it invalidates prior token/session digests. Crucially, it does not hide member revocation. A live envelope encrypted under another key cannot be silently replaced; explicit administrator replacement or restored original key material is required. Coordinated rolling deployment and any future keyring/re-encryption procedure require a separate reviewed operation.

Encrypted envelopes are never returned from roster/bootstrap/status endpoints, placed in client state, or logged. Reusable redaction masks envelope fields and raw personal bearer/session patterns; Sentry drops personal API/administrative credential request events entirely. Schedule-specific response links retain their separate authority.

### Ingress and browser session

Selected format: **`https://<first-party-origin>/s#<token>`**, also accepted at `/s/` by the bootstrap. No live credential is placed in a path or query. Heroku documents request paths in router logs; application redaction cannot make those paths private. Fragments do not reach HTTP servers or Referer headers. Sources: [Heroku HTTP routing](https://devcenter.heroku.com/articles/http-routing), [URI fragments](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment), [Referer header](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Referer).

The existing public bootstrap scrubs the fragment with `history.replaceState` before enabling console forwarding/telemetry and retains it only in a module variable until exchange. It POSTs JSON over HTTPS to the dedicated redemption adapter. Raw tokens never enter localStorage, Redux, browser databases, cache entries or public redemption/session/data response bodies. Authorized explicit administrator preparation/reuse returns the personal URL intentionally. Browser extensions, clipboard and the initial pre-JavaScript address still have the original link; a fragment is a transport protection, not verified contact ownership.

The administrator's personal-link/recovery controls are excluded from session replay, including link `href` attributes and verification fields. Default replay text masking alone does not protect link attributes. Preparation, copy, replacement and revocation provide pending and completion feedback; uncertain replacement retries retain the existing non-secret operation key.

Redemption issues a separate `__Host-worshipsync-volunteer` Secure, HttpOnly, SameSite=Strict cookie. Path `/` is required by the host prefix and prevents weaker subdomain/domain cookie injection; the credential is consumed only by volunteer APIs and never by human authentication. Its expiry cannot exceed the credential's effective expiry. A parallel human/admin browser identity never overrides the explicitly redeemed volunteer identity.

Volunteer endpoints have no-store/no-cache, no-referrer, nosniff and noindex headers and per-IP HTTP rate limits; redemption has its own narrower limit. Known preview crawlers and prefetch requests cannot redeem. Preview metadata is generic and cannot create credentials. Mutations require exact first-party Origin plus the dedicated session-derived CSRF header.

### Phase 3 integration boundary

The canonical transport identity carries `accessType: personal-volunteer-credential`, church/member, credential digest, generation, effective expiry, and a server-created `authorize(transaction)` callback. The validated session and authoritative member/state establish these fields. Bodies, phone/email and human bootstrap never select the volunteer.

`sessionIdentity` validates each request. Individual response and time-off writers call the authorizer inside the transaction that commits their existing business rules. `createVolunteerOperations.acceptPendingAssignments` now supports the same trusted authorizer **inside every independent schedule transaction**, and stops remaining work on authority loss. Both HTTP identities pass it through and share per-schedule outcomes, pagination and the existing My Schedule renderer/rules. Permitted read projections remain explicit: own assignments/responses/time off, teammate display names and volunteer-safe service details; no contacts, teammate responses, private notes, Drafts, administrative controls or unrestricted nested loaders.

The October 21, 2026 standard-feature decision supersedes the earlier Phase 2 activation restriction. Portal, recovery and administrator endpoints have no feature gate. The dedicated security secret, lifetime validation, Firestore authority and administrator/session authorization remain required. No deployment or real delivery is authorized by this code change.

### Remaining decisions and verification limits

No unresolved product choice blocks Phase 3. It uses the existing verified recovery workflow and credential-bounded session policy. Production configuration, provider readiness and operational verification remain separate, as documented in [deployment prerequisites](../volunteer-portal-deployment.md). Live Heroku access is excluded from this code task. Fragment ingress deliberately does not rely on proving path-log suppression. Local browser checks do not certify production log-body settings, physical-device behavior or deployed Firestore IAM/indexes.

## Phase 3 completion evidence

The existing operator member editor and public MySchedule run through the built browser entries and real HTTP/Firestore in the [completion review](../volunteer-portal-phase-3-completion-review.md). Coverage includes admin preparation/copy/reuse/replacement/revocation, a desktop personal visit with human admin credentials present, a fresh mobile accountless visit, current/past assignments across Teams, search/filters, permitted nested plans/PDF, individual and partial/retried bulk responses, dirty date conflicts, lost save success, no-assignment self-service, new-tab session restoration, verified expired recovery and archived/deleted member rejection. No second renderer, privileged supporting API or automatic delivery is introduced.

## My Schedule range optimization evidence

Representative rendered list and date-range screenshots use the synthetic browser fixture: [mobile at 390px](../../client/e2e/visual-review/my-schedule-range/my-schedule-range-mobile-390.png) and [desktop at 1280px](../../client/e2e/visual-review/my-schedule-range/my-schedule-range-desktop-1280.png). Recreate them with `npm run test:e2e:my-schedule-cards` from `client/`.

The synthetic `teamsApi.test.js` fixture adds 24 historical assigned schedules spanning more than a year, one near-term and one later future assignment, a co-serving teammate and an 80-item plan. It varies unrelated church data across 10, 60 and 600 members. The unbounded response retrieves 26 personal occurrences using 9 queries and 60 Firestore-style reads (about 28.3 KB), including 26 schedule documents and one plan. The selected-range full-detail response retrieves one occurrence using 9 queries and 10 reads (about 11.9 KB), including one schedule and one plan. The initial summary with plan-availability flags uses 7 queries and 8 reads (about 1.63 KB), including one schedule and one plan. That is 20% fewer reads and 86% less payload than full-detail range loading; compared with unbounded loading it is about 87% fewer reads and 94% less payload. The Home upcoming summary returns both future assignments, including the one beyond the initial month, with 6 queries, 8 reads, two schedule documents, no plan documents and about 2.22 KB. Targeted roster detail uses 8 reads and about 1.95 KB; targeted plan detail uses 7 reads and about 11.5 KB. Unrelated church data growth did not increase the observed reads for these scoped paths.

Across the three in-memory church sizes, median handler time was 2.40 ms unbounded, 0.62 ms for selected-range full detail, 0.48 ms for the selected-range summary, 0.48 ms for targeted roster, 0.46 ms for targeted plan and 0.52 ms for Home’s upcoming summary. These are local fixture timings, not Firestore production latency. The plan-availability flag still reads the matching plan document.

The split detail path is covered by tests for range summaries, targeted roster and plan reads, server-side search, retry, and the empty-current-month Upcoming fallback. Home’s separate upcoming-summary request and the absence of historical and plan reads are covered by the same scale fixture. The range and targeted-detail flow also passed against the Firestore Emulator. In the local browser fixture, the median was 387 ms from navigation to usable assignment controls, 86 ms to the selected roster, and 59 ms to the plan panel across eight viewport widths. Its mocked responses were 3,572 bytes for the six-card summary, 1,424 bytes for the targeted roster and 1,481 bytes for the targeted plan. These are synthetic localhost measurements, not production latency or physical-device behavior. Production Firestore counts and latency, physical-device behavior, and deployed-index readiness remain unverified. The new composite indexes in `firestore.indexes.json` must be deployed before enabling the range and Home upcoming queries in production.
