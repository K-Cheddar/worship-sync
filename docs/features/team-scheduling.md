# Team Scheduling Contract

## Volunteer schedule read boundaries

- Member schedule reads that supply an explicit date range query schedules by church and overlapping saved period dates before occurrence joins. The initial My Schedule summary returns only the volunteer's assignment rows and plan-availability flags. Opening a service performs an occurrence-targeted roster read; opening its Service plan tab performs an occurrence-targeted plan read. Range-wide roster detail is loaded only on request. Server search is constrained to the chosen range, joins roster and plan content for matching, then returns light occurrence summaries; ordinary summary loads do not join teammate rosters or return plan contents. Combined-service detail joins are discovered only from matching in-range occurrence IDs.
- The range overlap query requires the composite `teamSchedules` index on `churchId`, `startDate`, and `endDate`; the member-indexed variant also includes `assignedMemberIds` as an array field. Home's future summary uses the `churchId`, `assignedMemberIds`, and `endDate` index. Deploy all six `teamSchedules` composites in `firestore.indexes.json` before enabling the updated clients. Assignment-index coverage fallback remains bounded by the selected schedule periods.
- Bulk acceptance may include a date range supplied by My Schedule. The service validates and queries that range, then rechecks each occurrence's saved church-calendar date inside the existing pending-only transaction. Older callers without a date range retain the established contract.

**Contract status:** Confirmed product intent

**Approval source:** Product-owner request, “WorshipSync Scheduling Foundation, Phase 1,” supplied for this audit on 2026-10-12.

**Last reviewed:** 2026-11-03

**Phase 1 audit:** [Scheduling foundation audit](../team-scheduling-foundation-phase-1.md)

## Purpose

Team scheduling turns church service definitions into volunteer assignments that can be reviewed by editors, shared with the people serving, updated as service plans change, and used to collect availability. A person assigned to a combined service should be scheduled once for the shared occurrence, while each team sees its own staffing needs.

## Operator workflow

Recurring and one-time service definitions generate virtual occurrences automatically. Editors open a period, make an assignment or equipment change, and thereby persist a Draft schedule. A Draft can be edited privately. Editors deliberately publish it to make it visible to members, and may later unpublish it without losing schedule data. Sending is a separate action that notifies people about assignments or selected updates.

Availability and service plans refer to the same logical service occurrences used by schedules. Changes to service times or grouping must be reconciled against saved operational data, with an explicit operator choice when values conflict.

## Expected behavior

### Service occurrences

- Active recurring and one-time service definitions generate every applicable occurrence.
- The church’s configured timezone defines occurrence dates and wall-clock times, regardless of an operator’s device timezone.
- Service Plans and Availability Forms remain readable when the church timezone cannot be loaded. Saved schedules remain available during a transient refresh failure when this church's last confirmed timezone can safely be used. Creating or changing schedules, sending schedule messages that include service times, and creating or recalculating service-date coverage require a valid configured church timezone. No UTC, browser-timezone, or other-church fallback is allowed.
- A service occurrence retains its logical identity when its scheduled time changes.
- Services in a configured combined group share one scheduling occurrence and one assignment. Each team sees only the requirements for its own positions.
- Client generation, server validation, team schedules, availability, and service plans agree on occurrence identity, grouping, and service-local date.

### Staffing totals and occurrence-added positions

**Contract status:** Confirmed product intent

**Approval source:** Product-owner clarification supplied for Phase 4B staffing correction, 2026-12-17.

- Positions available to add do not count toward staffing until a leader explicitly adds them to a service occurrence. An enabled occurrence-added position becomes part of that service's staffing target; assigning it fills the position, a decline reopens it, and removing it removes it from the target.
- Occurrence-added positions affect only their designated occurrence and never change permanent service requirements or other services.
- Baseline required positions and enabled occurrence-added positions use one shared staffing definition in the summary, grid filters, service board, occurrence fill badges, and publication review. `Required = Unassigned + Declined + Awaiting response + Accepted`; `Filled = Awaiting response + Accepted`; `Open = Unassigned + Declined`.
- Status is determined by the current primary assignee and that assignee's response. Shadow and reverse-shadow helpers do not satisfy primary staffing. Only enabled occurrence-added positions participate in status totals and filters; unadded positions stay outside them.

### Schedule lifecycle

A schedule follows **Virtual → Draft ↔ Published**.

- **Virtual:** generated from service definitions; no schedule document exists.
- **Draft:** the first edit creates a saved, editable schedule that remains private from members.
- **Published:** visible to members and still editable.
- Editors can publish and unpublish deliberately. Publishing does not send SMS or email.
- Sending a Draft is disallowed. A deliberate Publish & Send action may be offered.
- Unpublishing preserves assignments, responses, equipment, and notification history.
- A saved schedule with no publication status is treated as Published so existing member visibility is preserved.
- Publication applies to the whole schedule document. There is no church-level mode, per-occurrence publication state, or approval workflow.
- The workspace shows one status banner for each lifecycle state: a neutral preview for Virtual schedules, an amber Draft banner with Publish for editors, and a subtle green Published banner with Unpublish for editors. Published uses the normal workspace background. Read-only users can see the status without publication actions; the banner never sends notifications.

**Approval source:** Current product-owner request, 2026-11-18 (unified schedule lifecycle status banner).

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
- Publishing controls visibility; sending controls notifications. Both are deliberate and separate.
- Assignment edits and publishing do not automatically send messages. Support sending relevant updates or selected services without needless resending.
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
- A suggested draft includes only uncovered Team/date coverage and uses `purpose: "team_availability"`. Teams share a draft only when their missing logical occurrence sets match; different staffed members of one combined occurrence are unioned for the shared draft, while unrelated events on the same date stay separate. Teams with different missing occurrences receive separate drafts.
- Saved combined occurrences cover only their intersection with the form's known service list. Legacy forms without service lists retain their saved occurrence member. Closed or expired forms that cover future dates are grouped into one review suggestion per form, with affected Teams and dates. An existing form is suggested for update only when its scope and service-date additions are safe and no requests or responses have been issued; otherwise, uncovered dates use a separate draft.
- The Team selector does not change the selected date range. Team options and suggestions are limited to authorized active Teams, and a church or permission-scope change cannot retain a stale Team selection.

**Approval source:** Current product-owner request, 2026-10-15. This Forms behavior adds Team-level availability coverage and filtering without changing scheduling, form-link, response, SMS, or authorization contracts.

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
6. Schedule visibility changes do not mutate assignments or notification history. Notification delivery happens only through an explicit send action.

## Important scenarios

| Scenario | Confirmed expected behavior |
| --- | --- |
| A team opens a period without editing | Occurrences are virtual; do not create a schedule document just by viewing. |
| First assignment or equipment edit | Persist a Draft schedule. |
| Add a one-time service to an existing period | Include it in the applicable schedule and preserve the existing assignments. |
| Change a service’s time | Keep the occurrence’s logical identity and assignments. |
| Two services become one combined occurrence | Preserve nonconflicting values and ask about conflicting assignments or equipment. |
| Existing duplicate schedule records | Preserve them and ask an operator to resolve ownership ambiguity. |
| Publish or unpublish | Change member visibility for the schedule; preserve its operational data; do not send a message. |
| Previously saved schedule has no status | Treat it as Published. |
| Member reader requests a Draft | The server does not expose it. |
| Send an assignment update | Send only after an explicit send action, with deduplication/relevant-update behavior. |

## Product decisions

Administrator service availability editing (current product-owner request, 2026-11-02): add a collapsible availability section to the full member editor with current and next month shown by default and later months available by navigation. Save only changed occurrence keys through a church-wide authorized, revision-checked operation; keep Not set as absence of a preference and retain unsaved edits for conflict review. Do not extend the capability to team-scoped managers or change intake, scheduling eligibility, assignments, or notifications.

Service additions and historical differences (product-owner request, 2026-11-03): preserve populated schedules while reconciling only unambiguous, exclusively owned rows. Historical Sabbath grouping differences in the regression fixture come from saved `group:sabbath` occurrences containing Worship + Study while the current test definitions omit `serviceGroupId` and generate two standalone rows. The read model correctly marks those mappings ambiguous; it cannot determine when a service grouping changed because no definition history is stored. The repository does not include a production schedule snapshot, so the live church data must not be inferred from this fixture. Unrelated additions are reconciled through the existing ensure transaction, while mismatched rows and all operational maps remain unchanged. See [root cause and historical verification](../team-scheduling-service-changes.md).

Send scope (product-owner request, 2026-11-03): Email and SMS confirmations state that only saved assignments are included, identify unreconciled current previews and affected dates, and clarify that sending does not reconcile services, create assignments or resolve conflicts. A permitted send continues against the saved schedule when previews or conflicts remain; the email action does not invoke period reconciliation before sending. Delivery, publication, recipient, authorization, consent and deduplication rules are unchanged.

One-time creation regression (product-owner request, 2026-11-03): service setup interprets picker wall times in the configured church timezone and persists an explicit instant. Legacy timezone-less picker values use that same church timezone when generating and validating occurrences. An unrelated reconciliation failure does not block a targeted assignment to an unchanged persisted row; new/unreconciled rows still require strict ensure validation. Existing ownership, operational data, publication, and notification safeguards remain. See [investigation and verification](../book-launch-scheduling-investigation.md).

Review-correction guarantees (product-owner request, 2026-10-15): schedule metadata edits preserve persisted fields outside the validated editable payload, including responses, public links, publication and sending history. Superseded shadow retries cannot restore removed assignments or overwrite newer choices. Imported occurrences acquire the same exclusive ownership protection as schedule creation; absent standalone group IDs compare as null while genuine group conflicts remain blocked. These corrections do not enable messaging or change publication behavior.

Repeatable scheduling verification (product-owner requests, 2026-10-20): browser tests always target built-in church `demo`; `E2E_DEMO_CHURCH_ID` is deprecated and only accepted when its value is `demo`. Before scheduling fixtures are provisioned or recovered, the saved authenticated server session must identify `demo` and have edit access to the reserved test-owned team. Smoke does not open Scheduling and blocks church-scoped mutations. A separate workflow suite exercises virtual viewing, first-edit Draft persistence, real reconciliation, deletion, and regeneration with exact ownership manifests and authoritative cleanup. Existing unowned demo records are preserved; neither suite enables publication or messaging. New generated schedules explicitly persist `published: false`; existing schedules retain their publication metadata. See [browser test configuration and cleanup](../testing/smoke-coverage.md).

Phase 3B (product-owner request, 2026-10-12): administrators and church-wide Teams editors retain schedule messaging access. Current editors of the persisted schedule's Team may inspect its message history, review and explicitly send individual SMS, and prepare/resolve replacement invitations. Read-only or unrelated-Team access does not grant these actions. Authorization is repeated immediately before dispatch; an old approval is not a permission grant. Combined occurrence identity does not combine Team permissions. Scoped operators cannot manage messaging for legacy schedules with inconsistent assignment position ownership; administrators can review those records. Existing identities, email sending, personalized responses, manual confirmation, consent and uncertain-send safeguards remain intact. This phase changes neither publication nor bulk/background sending. See the [endpoint audit and next-step plan](../team-schedule-messaging-phase-3b.md).

Phase 3C implementation status (product-owner request, 2026-10-12): a published schedule can be reviewed for an initial grouped SMS without first sending email. The persisted schedule's current Team controls access; each roster member has one stable initial identity and one message containing their current primary assignments and one schedule response link. Scoped review masks full phone numbers and response tokens. Draft schedules are blocked, while legacy schedules without publication metadata remain Published. Publishing still never sends; `sentAt` retains its existing send-history meaning. Recipient selection and personalized batch review are implemented, but bulk dispatch remains disabled pending safe continuation and restart recovery. This status is implementation progress, not an end-to-end sending capability. See the [Phase 3C handoff](../team-schedule-messaging-phase-3c.md).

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
6. Re-run the audit for each church and for all churches. Confirm every church has version 3 coverage, no missing or stale member/occurrence arrays, and no unresolvable periods. Review remaining active assignment keys without occurrence records and verify they are represented in Upcoming by their church-local date.
7. Smoke-test signed-in and accountless My Schedule reads for bounded date ranges, Upcoming, same-date schedule tie pagination, exact-occurrence authorization, and church isolation before enabling the updated clients.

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
