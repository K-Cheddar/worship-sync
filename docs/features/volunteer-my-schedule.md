# Unified volunteer My Schedule

Contract status: Confirmed product intent. Personal access is standard functionality for all churches, with no feature flag or church activation mechanism.
Approval source: product-owner request, 2026-10-18, “Unified My Schedule for All Volunteers.”

The October 21, 2026 “Simplify My Schedule Cards and Share the Service Card Design” request supersedes the My Schedule availability-card decision below. My Schedule is assignment-focused; this does not revoke or migrate any form, recipient, answer, intake link, or established form-submission API.

## Product decisions

- Assigned volunteers can read the order of service through either access method even when public sharing is off. My Schedule uses the saved logical service or group identity and displays the actual scheduled date. A combined plan is the only plan shown when it exists, including when it has no items. Otherwise, volunteers can select applicable individual plans in schedule order. After a split, only assignments that still identify the group can show its plan. Reading a plan never enables sharing. Confirmed by the December 15, 2026 My Schedule service plan retrieval request and follow-up decisions.

- Personal links, recovery and administrator controls are available to every church. Required security configuration is documented in [deployment prerequisites](../volunteer-portal-deployment.md); missing configuration fails closed and never creates fallback authority. Approval: October 21, 2026 Remove Volunteer Portal Feature Flag request.
- My Schedule's range selector defaults to Upcoming and supports This month, Next month, This quarter, Next quarter and Custom. The initial assignment summary is bounded by selected church-calendar dates; custom ranges are limited to 366 days. It returns the volunteer's own assignment rows and plan-availability indicators, without teammate rosters or plan contents. Opening a service loads that occurrence's roster; opening its Service plan tab loads plan contents. The full range roster is loaded only when requested. Search is performed by the server inside the selected date range and checks service/date, teammate names, position names, and plan content; team/service filters remain presentation filters. Show past services applies only inside the selected range. The existing no-range API contract remains available to deployed clients. Bulk acceptance receives and enforces the same date range on the server; search and display filters do not narrow what acceptance changes. Upcoming first uses the current church-local month and resolves to the month of the next personal assignment when that month is empty. Confirmed by the December 15, 2026 WorshipSync schedule loading and performance request.
- Home's assignment summary is independent of the My Schedule range. It queries published future schedule periods from today onward and returns personal assignment summaries without teammate rosters or service-plan contents. It uses the authoritative member identity and publication/archive rules shared with My Schedule. Home combines current service, next upcoming service, and additional personal assignments under What's happening. It deduplicates by authoritative occurrence and assignment identity, shows the volunteer's positions and response states on a matching service card, and uses the shared individual response mutation and reconciliation flow for direct Accept/Decline actions. Additional assignments prioritize unanswered responses, include future periods beyond the current month, and provide a My Schedule link when the summary is capped.
- Range-scoped reads use persisted schedule `startDate`/`endDate` overlap fields. Firestore requires composite indexes for the church/range overlap query and for the member-indexed future summary query; the assignment index coverage fallback remains period-bounded. No schedule-field backfill is required for schedules that already carry period dates. Existing records without period dates are not discoverable through these new bounded queries and must be surfaced by verification before rollout.
- Phase 3 completion is an end-to-end workflow, not removal of the flag alone. An active roster member needs no account, Firebase login, human church membership or Teams permission. Volunteers with no assignments still have Time Off. Availability forms remain available through existing intake links. Temporary ingress/data failures offer an explicit retry; usable ingress remains only in memory until successful redemption or definitive denial. Background access failures keep mounted unsaved dates and provide personal-link guidance. Confirmed by the October 21, 2026 Complete and Enable Accountless My Schedule request.
- Account and accountless volunteers use the same My Schedule renderer and volunteer business operations. The server resolves church/member scope from a human session or validated personal credential; request member IDs never establish identity.
- Both identities can read their current and previous assignments and own responses, respond individually, accept all unanswered, manage time off, see conflicts and teammate display names, read permitted service details, and use applicable self-service preferences. Preserve signed-in filters, navigation, exports, history and account capabilities. Availability forms stay in their existing intake flow.
- Private notes, teammate contacts/responses, administrative data and Draft assignments are excluded. Missing schedule publication metadata retains legacy Published semantics. Publication and notification delivery remain separate.
- Accept all unanswered checks persisted responses in each schedule transaction. Existing answers survive concurrent bulk acceptance. Multi-schedule outcomes identify committed schedules and failures; retry skips completed answers.
- Both identities use Phase 1B's canonical pending-only acceptance over upcoming published primary assignments. Past occurrences, Drafts, existing answers and unrelated response metadata remain unchanged. Both clients follow bounded schedule pages and share partial-completion feedback. Personal credential/session generation and member authority are checked inside every independent schedule transaction, including retries. Confirmed by the October 21, 2026 Shared Volunteer Bulk Response fix request. Individual and legacy schedule-link responses retain explicit Accept/Decline semantics.
- My Schedule lists assigned services only. Each card shows only the volunteer's actual positions and Teams; multiple primary and shadow assignments retain their existing identities and independent response semantics. Primary assignments have direct Accept/Decline controls, answered assignments show noninteractive Accepted/Declined status with Change response, and past answers remain read-only. Availability requests and availability-only cards are not part of My Schedule. Volunteers use their existing intake links, including `/a/:token`, to submit those forms. Existing recipient records, saved answers, links, public routes and established whole-form submission endpoints remain unchanged; this decision does not migrate or delete availability data. Confirmed by the October 21, 2026 “Simplify My Schedule Cards and Share the Service Card Design” request.
- Individual Accept/Decline changes display a new confirmed answer only after the operation returns `success: true` with the same response, or an authoritative schedule refresh shows that answer. After a rejected, malformed, or ambiguous write result, refresh the schedule without resubmitting. If that refresh fails, keep the prior confirmed answer and pending count, label the attempted response unconfirmed, and offer a refresh-only retry; block bulk acceptance until the individual response is resolved. Human-session and personal-link access use the same behavior. Confirmed by the October 21, 2026 “Shared Service Card and My Schedule Reliability Improvements” request.
- Upcoming and past assigned services can be organized by month or service. Service groups use the occurrence's complete service ID set so a combined service appears once. Search and service/team filters use the assignment schedule and the volunteer's actual assignments; pending-only bulk acceptance remains separate and applies to all unanswered upcoming assignments regardless of filters. Time Off, service details and personal links remain available in their existing flows.
- Unsaved time-off drafts own their baseline dates and revision together. Refreshes, other successful actions and HTTP 409 cannot rebase a dirty draft. Conflicts preserve edits and require explicit review/discard before re-editing against current saved dates. Successful saves invalidate older page loads. Confirmed by the October 19, 2026 Final Correctness and Pilot Readiness request.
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
