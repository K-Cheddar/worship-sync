# Feature Contract: Service-plan import and refresh

**Contract status:** Mixed; Planning Center discovery, matching, and review rules are confirmed, broader workflow remains inventory only

**Approval source:** User requests, 2026-10-16 (cross-section matching, review, selection, and ordering), 2026-10-18 (saved-plan outline fallbacks and whole-chapter Scripture), 2026-11-01 (Planning Center discovery and update suggestions), 2026-11-02 (stable-ID account reorders, explicit discovery retries, and bounded date lookup), and 2026-12-29 (church Bible version resolution; see [Church default Bible version](church-bible-version.md))

**Last reviewed:** 2026-12-29

## Planning Center discovery and update suggestions (confirmed 2026-11-01 and 2026-11-02)

When a saved Service Plan opens, WorshipSync may check the connected Planning Center account for a corresponding plan. This check requires the existing edit permission and never blocks opening or editing the WorshipSync plan. Run discovery on plan opening, Planning Center connection or identity changes, and explicit retry from **Plan actions > Check Planning Center**. Ordinary local edits and successful autosaves do not start another lookup; clear stale results quietly.

- A saved `planningCenter` source link takes priority. Fetch that exact service type and plan. If either identifier is missing or that source is unavailable, show the connection or source error and do not substitute a date-based match.
- For an unlinked occurrence, use its authoritative service date and the church timezone. A confirmed service-to-service-type association may narrow the search. Administrators choose or change that association in existing Service setup; names are never used to silently create one.
- Date search pages forward from the lower edge of a bounded window in ascending `sort_date` order and stops after the upper edge. If Planning Center's page limit is reached before the window is complete or a result has no valid service date, report that the check could not be completed instead of showing no match.
- First-time matching uses Planning Center's actual service times converted to the church timezone. Ignore formatted date labels, sort date, item count, array order, and non-service plan times. A unique match may be suggested; multiple candidates require an explicit choice. A combined occurrence has no single service-type association and searches connected types globally, then follows the same unique-or-explicit-choice rule.
- An empty plan offers an Import action. A linked plan with no meaningful changes shows an unobtrusive up-to-date status. Changes open the existing selective import review. An unlinked plan with content is compared through the same reconciliation pipeline; users must review changes or explicitly link identical content before source identifiers are saved.
- Discovery and comparison are read-only. Do not create a service plan, apply a template, save source identifiers, or change content until the user imports, selects changes, or confirms a source-only link. A declined suggestion stays dismissed for the current editing session; a changed source can produce a new suggestion.
- Scope requests and previews to the church/account, occurrence, editor identity, and draft revision. Ignore stale responses, recheck the exact Planning Center content before apply, and reject stale previews. Do not open a suggested review or apply suggested changes while the plan is live.
- For account imports, stable Planning Center item IDs detect same-section reorder suggestions. Preserve operator-created rows in their existing slots, and apply a source reorder only when the operator approves its **Moved** review change.
- Manual source selection and the default-template workflow remain available. Loading available Planning Center choices must preserve an existing service type or plan selection.
- Phase 1 does not add webhooks, polling, unattended plan creation, two-way sync, or Planning Center write operations.

## Purpose

Bring an external service plan into an editable WorshipSync plan while retaining local planning work and making source changes reviewable.

## Operator workflow

An operator imports or refreshes a plan, reviews the proposed item changes, selects the changes to apply, then continues editing and saving the service plan. Other workflow details remain inventory only pending product-owner review.

## Expected behavior

- HTML-based Service Planning imports preserve explicit AM/PM and 24-hour times. Resolve ambiguous times against the plan's source start-time header, adjacent known times, item durations, and chronological order across section boundaries. Keep the existing interpretation when that evidence is insufficient or contradictory; do not create timestamps for untimed rows or recalculate the imported schedule. Controller URL and Service Plan imports use the same HTML interpretation. Planning Center account API timestamps remain authoritative and are not inferred. (Confirmed by current user request, 2026-11-05.)
- A uniquely identified external item can match an existing item across sections. If no current item has that external identity, a template-origin item can match when normalized title and compatible type identify one item on each side, even when the incoming row has an external identity.
- An unmarked legacy item can be suggested as a match only when normalized title and compatible type identify exactly one current item and one incoming item. The suggestion appears under **Possible matches** with an unchecked **Confirm match** checkbox and must be confirmed individually, even when other plan items are source-tracked. Cross-section suggestions show the prior and destination sections; confirming and applying the match moves the original item while retaining its ID and operator-managed information. This review presentation is confirmed by the October 28, 2026 import regression request.
- Two different nonempty external identities are never equivalent through title or position. The existing item and its local information remain intact; the incoming row is handled separately.
- With legacy suggestions enabled for review, unmarked rows are excluded from automatic same-section title and position matching. Confirmed unique matches are applied only when selected.
- An ambiguous title or duplicate external identity does not claim an existing item. Manually created items are not claimed through title-only matching.
- A matched item retains its WorshipSync item ID and operator-managed information. External fields continue to follow the existing import field ownership options.
- Selecting a move also keeps its incoming source identity when field updates are skipped. For a same-section identity adoption with no move, review offers a separate **Linked** change.
- A confidently matched relocation appears as a selectable **Moved** change that names the prior and destination sections. Operators can select the move separately from updates to the item's fields.
- Planning Center PDF duplicate-title identities are assigned only to source-owned items. A changed duration may reuse an identity when exact matches or unique neighboring items identify one occurrence in the same section. Occurrence index alone is not evidence when the count of an identical-title-and-duration group changes; uncertain occurrences remain in place and appear as individually confirmable review suggestions.
- Planning Center PDF refresh preserves missing items by default. When removal review is enabled, only source-owned items absent from the PDF are proposed for removal. Unmarked items in a legacy PDF plan remain because their source ownership cannot be confirmed.
- Selected moved and new items follow source order relative to confidently matched items. Existing item order stays intact unless a selected relocation requires placement.
- A confidently matched relocation is not represented as a separate removal and addition. Skipped changes remain untouched.
- Planning Center account imports compare same-section source order by stable item ID. Operator-created items retain their existing position; reordered source items are suggestions and move only when selected.

## Behavioral boundaries

- An ambiguous match must not relocate, replace, or delete an existing item.
- An existing item reserved for an individual match review is excluded from automatic identity, title, order, and cross-section matching, removal, and PDF ordering. Only its selected `legacy_match` suggestion may associate it with an incoming row. Each existing item participates in at most one proposed association. (Confirmed by the current request, 2026-10-27.)
- When another change is approved, an unapproved PDF match retains its review-required protection through save/reload even if collision resolution removed its synthetic key. PDF source position identifies keyless review candidates. (Confirmed by the current request, 2026-10-28.)
- For Planning Center PDFs without durable row IDs, exact source identities and same-title evidence may match automatically; remaining position alone must not associate differently titled rows. An uncertain match may be offered as an unchecked, individual review suggestion. Local information stays with the existing item until its match is selected. (Confirmed by the current request, 2026-10-28.)
- A changed source note that cannot be reconciled safely requires an explicit **Keep existing notes** or **Use updated source note** decision. Keeping notes leaves the source note pending; using it replaces unchanged tracked source paragraphs while retaining locally edited and independent notes where provenance allows. If note ownership is unknown, the review must show the existing content and explain that using the update replaces it. (Confirmed by the current request, 2026-10-28.)
- Import does not apply every item's position as a blanket reorder.
- Changes beyond the selected additions, removals, updates, and moves remain untouched.

## PDF reconciliation and persistence (confirmed 2026-10-28)

**Approval source:** Current architecture-refactor request, 2026-10-28.

- Song category prefixes have the same matching meaning as their cleaned display
  title. Keep raw source text for ownership comparisons and actual title changes.
- Resolve each incoming occurrence once. The review operations and their resolved
  source sequence govern selective application; do not match again during Apply.
- Compare relative source sequences to propose a minimal, deterministic set of
  reorders. Insertion/removal shifts are not additional move approvals. Preserve
  the relative order of existing rows when only an addition or update is selected.
- Unconfirmed candidates are protected and cannot act as automatic placement
  anchors. With no confident anchor, a confirmed same-section match retains its
  existing location. Operator items are never claimed or independently moved.
- Start-time cascades are derived schedule impact from the exact selected result,
  not operations or Apply-count entries. The compact review remains unchanged.
- Save the actual source enum, account identifiers, source occurrence and template
  provenance, PDF fingerprint evidence, note/assignee ownership and review decisions.
  Source positions, resolved local match IDs and proposed candidates are transient.
  A PDF position never establishes durable identity. Template creation clears dated
  PDF evidence and review state.
- Older plans missing metadata use conservative canonical-title/provenance
  fallbacks; uncertain rows require confirmation. No bulk migration is needed.
  A source enum previously overwritten by an older server cannot be reconstructed
  reliably; explicitly choosing PDF import uses PDF reconciliation for those plans.
- Edits made while reading an import or after its preview opens must not be
  overwritten by the older snapshot. Preserve the draft and ask the operator to
  import again against the current plan.

Regression evidence and module ownership: [reconciliation assessment](../planning-center-reconciliation.md).

## Live-adjusted timing display (confirmed 2026-10-27)

The current user request confirms these live timing display rules across the Service Plan Editor, Current Service Workspace, Controller Service Plan, public service plan, and Current Service Viewer:

- Use the existing service-flow timeline calculations for live and planned item times. An anchored **Make Live** action adjusts its selected item and later items; items before it keep their planned times.
- Keep saved `startTime` values as the editable planned schedule. View mode may display adjusted times, but live timing is never written into those fields.
- Continue showing normal planned times when no live adjustment is active. Use a blue time color only when its displayed value differs from the scheduled timeline, and expose the planned time as accessible context for changed values.
- Reflect remote live-state updates in every view. Keep the existing live-item highlight and badge separate from the timing color.
- Preserve automatic advancement, manual pinning, pause/resume, and Return to Planned Schedule behavior. Projected live times remain separate from recorded actual start times.
- Public snapshots continue deriving their planned baseline from existing timeline utilities; no public data shape or persisted field changes are required.

Regression coverage: `ServicePlanElementRow.test.tsx`, `ServicePlanEditor.test.tsx`, `ControllerServicePlanView.test.tsx`, `ServicePublicView.test.tsx`, and `CurrentServiceViewer.test.tsx`.

## Saved-plan outline sync (confirmed 2026-10-18)

The current user request authorizes these rules for syncing a saved Service Plan to the Controller outline:

- Insert actionable attachments beneath their resolved mapped heading when it exists. If an explicitly mapped heading is missing, append the content at the outline end in Service Plan order. Do not create a heading or substitute a similarly named heading.
- Recheck placement against the latest outline after asynchronous item creation. If the destination heading was removed, append to that same outline only while its original context remains valid. Stop requests finish the active item and leave later items untouched.
- Count successful fallbacks as added content and explain the missing heading in the added item's summary. Report the fallback only after insertion, including in partial-success or combined outline/overlay summaries.
- Accept whole-chapter Scripture such as Psalms 105 alongside explicit verse ranges. Use the existing Bible loader and requested version; invalid or unavailable passages must not produce empty items.
- Retain stable attachment/list IDs and skip already-present items on repeated sync. Preserve saved Service Plan data.
- Automatic outline sync adds a library song only when its document ID is absent from the outline and from earlier planned insertions; existing manual repetitions and their customizations remain intact. Informational resources and dismissed inferred references are ignored, while unresolved explicit attachments are reported with identifying details. Preview and the compact result summary distinguish already-present content from skipped attachments. (Confirmed by the current request, 2026-10-29.)
- Library refreshes caused by indexing imported Bible items do not interrupt the remaining saved-plan attachments; outline, database, source-plan, and component ownership checks still apply.
- Newly synced Scripture uses the configured Bible background, media, brightness, and font mode. Repeated passage names must receive unused document IDs so an older document cannot replace the generated slides. Existing outline items and their operator edits remain untouched. (Confirmed by the current request, 2026-10-29.)
- Unversioned service planning Scripture references use the church default Bible version captured once for that import or plan-to-outline push. An explicit imported version or the saved version on an existing attachment takes precedence; previews, generated names, stored metadata, and fetched text use the same resolved version. (Confirmed by the current user request, 2026-12-29; see [Church default Bible version](church-bible-version.md).)

Regression coverage: `servicePlanOutlineBridge.test.ts`, `useServicePlanOutlinePush.test.tsx`, `ServicePlanningSyncFloatingWindow.test.tsx`.

## Controller saved-plan source (confirmed 2026-10-27)

**Approval source:** Current user request, 2026-10-27.

- Services owns plan creation, import, and maintenance. Its Service Planning URL, Planning Center account, and Planning Center PDF imports remain available.
- The Controller automatically selects the current service's saved plan and allows a deliberate selection of another saved plan. No saved plan means an empty Controller plan view, with no independent URL import.
- Retire Configurations > Service Planning. Redirect `/controller/service-planning` to `/controller`; discard the removed route when remembering configuration navigation.
- The Service Plan floating window keeps Refresh, Sync All, Sync Outline, Sync Overlays, overlay preview, and sync results. A compact Outline preview starts collapsed and reports native attachment identity, duplicate prevention, unresolved references, and section placement using `planServicePlanOutlineItems`.
- Live updates, reconnects, and Refresh update previews only. Presentation outline and overlay changes require an explicit sync action. Native outline sync continues through `useServicePlanOutlinePush`; existing overlay sync rules remain unchanged.
- Historical URL previews cannot become the Controller source or appear beneath an unrelated service. Preserve historical documents, outline content, `servicePlanBinding`, Credits Editor's historical data access, permissions, and independent controller profiles. No database migration is required.

**Product decision:** Saved Services plans replace the independent Controller URL source. The rejected alternative is keeping a second Controller import workflow that can override the saved plan.

Regression coverage: `useCurrentServicePlanSource.test.tsx`, `useCurrentServicePlanSource.stale.test.tsx`, `ServicePlanningSyncFloatingWindow.test.tsx`, `ServicePlanOutlinePreview.test.tsx`, route/navigation tests, and the native outline bridge/push tests.

## Native WorshipSync transfer (confirmed 2026-10-25)

The current user request confirms these native transfer behaviors:

- Export the current editable draft as a versioned WorshipSync JSON file. Exclude publication, live playback, revisions, share tokens, and server-only metadata.
- Import a supported WorshipSync JSON version or import the snapshot returned by an existing public service-plan link. A Current Service link resolves once at import time.
- Preserve the destination occurrence identity, date, service association, and publishing settings. Re-key imported items and remove outline-push and external-sync tracking.
- Keep usable same-church library references. When churches differ, match songs by title when possible, retain usable content, and show unresolved song references for review.
- Ask before replacing content in a populated destination. Apply the accepted import as one `updateDraft()` edit so undo and autosave remain available.
- Native transfer is a one-time copy and must not create continuous source-refresh tracking. Existing public links and Planning Center / Service Planning behavior remain unchanged.
- JSON and public-link imports belong to the full editor identity and draft version captured at start. Recheck after loading and before applying a replacement; retire pending proposals on identity changes. A changed draft requires another import, and stale completion cannot change the current import's loading state or show success. (Current request, 2026-10-29.)
- Native JSON transfers preserve optional `pre`, `main`, and `post` section phases and order, including across churches. Legacy absence retains main-service semantics; format version 1, regenerated IDs, and ownership stripping remain unchanged. (Current request, 2026-10-29.)

**Approval source/date:** Current user request, 2026-10-25.

Regression coverage: `servicePlanNativeTransfer.test.ts` and the public-link replacement flow in `ServicePlanEditor.test.tsx`.

## Important scenarios

| Scenario | Confirmed expected behavior | Current implementation or test evidence | Status / open question |
| --- | --- | --- | --- |
| Template-origin item moves to another section | Keep its ID and local information; show one selectable move; honor imported relative placement | `servicePlanImportSync.test.ts`, `servicePlanImportSummary.test.ts`, `ServicePlanImportReviewWindow.test.tsx` | Confirmed by current request |
| Unique durable source identity moves | Match across sections before local title/order reconciliation | Existing durable-ID relocation test and current request | Confirmed by current request |
| Duplicate or missing identity and duplicate title | Match only with safe, unique template provenance; otherwise retain existing items without silent relocation or deletion | Duplicate-ID and duplicate-title regression tests | Confirmed by current request |
| Template plan created before item provenance was stored | Offer a unique title/type match for individual confirmation; leave it untouched if skipped | Earlier template clones stored no template-item provenance; current clone path now stores it | Confirmed by owner reply and current request, 2026-10-16 |
| Import field update alongside a move | Apply the move and selected imported fields independently | `servicePlanImportSync.test.ts` and selected-apply summary test | Confirmed by current request |
| Repeated import | Preserve identity and avoid duplicate items | Reconciliation idempotence tests | Confirmed by current request |
| Broader import, save/sync, and publication behavior | Existing behavior pending a complete workflow contract | Feature registry inventory | Open; outside this contract's confirmed scope |

## Product decisions

- **Question/problem:** A Make Live timeline adjustment was visible on the public service plan, while internal plan views could keep showing the saved schedule or lose adjusted times after automatic advancement.
- **Approved behavior:** Use the shared timeline calculations across the editor, current workspace, controller, public plan, and current viewer. Keep the original schedule editable and persisted, distinguish only visibly changed times in blue, and retain existing live-state controls and indicators.
- **Why:** Operators and viewers need a consistent timeline while keeping the saved schedule available for editing and recovery.
- **Material alternative rejected:** Persist projected times into the planned schedule or show blue merely because a plan is anchored.
- **Approval source/date:** Current user request, 2026-10-27.
- **Affected workflow/contract:** Service-plan live timing display.

- **Question/problem:** An item present in the source plan changes sections, or a template-origin item has no durable external identity.
- **Approved behavior:** Match uniquely by durable source identity first. For template-origin items without source IDs, match by normalized title and compatible type only when the match is unambiguous. Review relocation as an independent selectable change and place selected moves/additions from source-relative order.
- **Why:** The two rows represent the same logical item, while ambiguous matches and operator edits must remain safe.
- **Material alternative rejected:** Treat the old item as removed and the incoming item as a new addition, or infer a title match against an arbitrary manual item.
- **Approval source/date:** Current request, 2026-10-16.
- **Affected workflow/contract:** Service-plan import and refresh.

- **Question/problem:** Planning Center PDF duplicate-title rows have no durable source item IDs, and item durations can change between imports.
- **Approved behavior:** Match duplicate rows by their stable duration identity when possible. If that evidence changes, reuse the identity only when unique neighboring items or another reliable existing identifier identify the source-owned occurrence within its section. When an identical-title-and-duration group changes in count, do not use shifted occurrence indices as a match; preserve existing rows and show uncertain matches individually for confirmation. Keep operator-created items outside PDF identity matching and exclude unconfirmed candidates from automatic ordering.
- **Why:** A duration edit should not orphan local work, while an uncertain occurrence must not inherit notes, assignments, equipment, attachments, or identity without operator review.
- **Material alternative rejected:** Treat every changed duplicate duration as an unrelated addition or silently choose one same-title occurrence based on its new position.
- **Approval source/date:** Current user request, 2026-10-27.
- **Affected workflow/contract:** Planning Center PDF refresh.

- **Question/problem:** A declined ambiguous PDF match could be automatically associated on the next refresh, and an ordering pass could use a candidate omitted from its source-order calculation.
- **Approved behavior:** Preserve the unconfirmed row at its existing location and carry its review-required state through save/reload. Repeated refreshes continue to offer that candidate individually until approved. Apply the same eligibility rule when selecting source-owned rows and when reordering them; manual rows and their relative positions remain intact.
- **Why:** Each review choice must affect only its selected change, and repeated refreshes must neither duplicate nor lose existing or proposed items.
- **Material alternative rejected:** Let a declined row fall back into exact-position matching or include it in one half of a reorder operation.
- **Approval source/date:** Current user request, 2026-10-27.
- **Affected workflow/contract:** Planning Center PDF refresh.

- **Question/problem:** Planning Center PDF refresh cannot remove source items that are no longer present, while automatic removal risks deleting local work.
- **Approved behavior:** Keep removal off by default. When enabled, show source-owned missing items in the existing import review and apply only the removals the operator selects. Never propose unmarked legacy PDF items for removal because ownership is unknown.
- **Why:** Operators can clean up a tracked source refresh without losing manually created items or legacy items whose ownership is not recorded.
- **Material alternative rejected:** Delete missing rows automatically or infer source ownership for unmarked PDF items.
- **Approval source/date:** Current user request, 2026-10-27.
- **Affected workflow/contract:** Planning Center PDF refresh.

- **Question/problem:** An operator selects a relocation but skips the imported field changes, or a matched item receives a new external identity without other visible changes.
- **Approved behavior:** A selected move adopts the incoming source identity independently of field updates. A same-section identity-only adoption appears as a separately selectable **Linked** change.
- **Why:** Future imports need the durable association, while operators must be able to skip unrelated content updates.
- **Material alternative rejected:** Couple external identity adoption to the visible field update, making the selected move lose its future source match when that update is skipped.
- **Approval source/date:** Current request, 2026-10-16.
- **Affected workflow/contract:** Service-plan import and refresh.

- **Question/problem:** Planning Center PDF rows without durable identities could inherit local item data from a different row at the same position, and a source-note conflict had no way to resolve the note decision.
- **Approved behavior:** Do not pair differently titled PDF rows by position alone. Preserve local data with its existing item, and present note-ownership conflicts with explicit keep-existing or use-updated choices. Keeping notes leaves the source change pending; using it follows stored note provenance and preserves locally edited tracked paragraphs, or clearly replaces the full note when ownership cannot be distinguished.
- **Why:** Source order can change while local notes, assignments, equipment, and attachments still belong to the previous item. Operators need to choose how a genuine note conflict is handled without losing unrelated local notes.
- **Material alternative rejected:** Guess that rows at similar positions are the same item, or let a generic acknowledgment mark an unresolved note conflict as handled.
- **Approval source/date:** Current user request, 2026-10-28.
- **Affected workflow/contract:** Planning Center PDF refresh and source-note reconciliation.

- **Question/problem:** A plan created from a template before item provenance was stored has an unmarked same-title item, which may instead be manual.
- **Approved behavior:** Leave unmarked items untouched rather than using title/type alone to relocate them across sections.
- **Why:** Avoid claiming or moving arbitrary manually created items.
- **Material alternative rejected:** Automatically relocate a unique title/type match without evidence that it came from a template.
- **Approval source/date:** Owner reply to current request, 2026-10-16.
- **Affected workflow/contract:** Service-plan import and refresh.

- **Question/problem:** Some legacy template clones have no stored template-item marker, but their source row may have moved.
- **Approved behavior:** Offer unique title/type matches for unmarked legacy items as individual, initially unchecked review changes. Show suggestions in first-import and mixed-provenance plans; apply a match only when that specific change is selected.
- **Why:** Operators can confirm a likely template match without silently claiming a manually created item.
- **Material alternative rejected:** Silently infer template ownership from title/type alone, or hide candidates because other items already have source provenance.
- **Approval source/date:** Current request, 2026-10-16.
- **Affected workflow/contract:** Service-plan import and refresh.

- **Question/problem:** An incoming row has the same title as an existing source-managed item but a different external identity.
- **Approved behavior:** Do not pair the rows by title or position, and protect the existing item and its local data from removal based on that conflicting row.
- **Why:** External identities are durable ownership evidence and must not be reassigned to a different source row.
- **Material alternative rejected:** Reuse the existing item and overwrite its external identity based on a matching title.
- **Approval source/date:** Current request, 2026-10-16.
- **Affected workflow/contract:** Service-plan import and refresh.

## Implementation references

- Entry point: `client/src/pages/Services/ServicePlanEditor.tsx`
- Implementation: `client/src/pages/Services/servicePlanImportSync.ts`, `servicePlanImportSummary.ts`, `servicePlanFromImport.ts`, `servicePlanDraftUtils.ts`
- Tests: `client/src/pages/Services/servicePlanImportSync.test.ts`, `servicePlanImportSummary.test.ts`, `servicePlanDraftUtils.test.ts`, `ServicePlanImportReviewWindow.test.tsx`

## Technical design notes

Template-to-plan cloning stores the original template element ID and item type on each cloned element. Reconciliation resolves local IDs before constructing the proposed source sequence. Existing and new sections execute the same selected placement operations. Field-ownership reconciliation stays in the existing ownership/merge functions; durable source types and source-state normalization are shared with the server in `shared/servicePlanImportMetadata.ts`.
