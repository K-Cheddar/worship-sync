# Song Library and song creation safety

**Contract status:** Confirmed product intent

**Approval source:** The Phase 1 Mobile & Song Library UX Improvements request, December 4, 2026; the Phase 3 request, December 6, 2026; and the Phase 5 request, December 7, 2026.

**Last reviewed:** 2026-12-07

## Purpose and operator workflow

Provide one responsive, permission-aware Song Library across browser, installed PWA, Capacitor, tablet, desktop, and Electron. Keep song search and creation reliable when a user changes screens, switches church or account, loses connectivity, or returns after an interruption.

## Expected behavior

- Layout responds to the available container width. Platform capabilities describe supported integrations, and existing permissions determine access. Native detection does not decide the library's visual layout or navigation.
- Users who can open the library can browse songs and open song details without presentation-operator access. Existing permissions continue to determine song creation, editing, deletion, resources, attachments, and presentation actions. This contract does not add a permission tier.
- Local church-library search remains available offline and searches titles, artists, and lyrics using the existing relevance and typo-tolerance rules. Local results appear before online matches.
- External lyrics search is labeled as a title search because the provider is queried by song title. A changed query, type filter, church, account, database, or library session invalidates previous online results and their actions. Retry keeps the search term.
- Loading, background synchronization, unavailable-library, empty-library, no-results, online-search loading, no-online-results, online-search failure, and offline states explain the current status. Available retry, clear, create, and import actions are shown only when the current context can perform them.
- Song details can be opened and closed without losing the library search. Background library updates do not reset the user's list position; a new search or filter change may bring the list to its start.
- An unfinished creation draft is isolated by church, account or session, database, and creation context. Standalone library, controller, and service-plan creation do not expose one another's drafts.
- Meaningful draft text, metadata, type, and timer values are preserved locally during navigation and supported lifecycle interruptions. Browser back and native Android back offer a choice to stay, leave with a saved draft, or explicitly discard. A truly empty form does not prompt.
- Draft ownership uses the logical account database identity, church, account or session, and workflow. The physical PouchDB name does not change the owner when a database initializes. Earlier physical-name drafts are recovered and migrated only when there is no conflicting logical draft; conflicting versions remain until the user chooses which to keep.
- Guest drafts use a reserved local guest identity with the demo database and workflow. They remain separate from authenticated church and account drafts.
- Saves and clears compare the persisted draft with the version the screen last read. A change from another tab or workflow pauses automatic replacement and requires an explicit choice. Account or church changes preserve the previous owner's draft before activating the next scope.
- Drafts are removed after successful creation or explicit discard. Failed persistence is reported without claiming that a recovery copy was saved. Local form recovery does not claim that a song was written to the church database or synchronized.
- The service-plan picker seeds a form once when an intentional opening session begins. Database readiness, parent rerenders, connectivity changes, and changed seed props do not replace typed content. Close requests protect an active draft, and the picker stays open while creation or attachment is pending.
- Current song-edit access is checked while the form is open. If access is reduced, song fields and import actions become read-only while the local draft remains available. Attaching existing songs remains governed by service-plan access.
- Song creation keeps a stable local retry identity until song content changes. If a write succeeds before an interruption, retrying loads that same song instead of creating a duplicate. A failed write releases the pending state so the operator can retry.
- Imported title, artist, and album values remain editable. Final reviewed form values are written to the existing `songMetadata` shape while source, licensing, and provider provenance fields are retained. Manually entered artist or album values are persisted using the existing manual metadata source.
- Duplicate review identifies available artist, album, CCLI, and arrangement information. Users can inspect or select an existing song and return to the preserved draft, or explicitly create a separate song. Alternate versions are not prohibited.
- Standalone song creation clears the previous search, reports success only after the song persistence operation resolves, and opens the new song's details. Controller creation continues to open the created item in its controller flow. Service-plan creation continues to attach the saved song and close back to the plan.
- Presentation control, overlays, auxiliary controllers, and remote output control remain available where the platform supports them. Dedicated display-page rendering remains limited to supported surfaces, with a clear route explanation.

## Behavioral boundaries

- No song document schema or API response shape changes are introduced.
- Existing local search scoring, title-based automatic song identification, arrangement behavior, conflict resolution, offline replication, presentation synchronization, and access-tier rules remain authoritative.
- Local recovery storage contains only the in-progress data needed for the active creation or existing-song edit. Creation drafts and edit-recovery records remain separate, scoped to church/account/database/context/song/baseline, and are not church-library writes or remote synchronization acknowledgements.
- Draft conflict resolution must be explicit. One draft may not silently replace another saved draft.
- Read-only users do not receive create, edit, delete, or import controls. Viewing and searching remain available wherever their existing session can open the library.

## Phase 3 additions

The December 6, 2026 Phase 3 request confirms the following refinements while retaining the Phase 1 and Phase 2 guarantees above:

- Standalone mobile browsing keeps the title and artist/version information prominent, wraps long titles, and opens details from the song-content area. Audit timestamps and actors remain useful desktop columns but do not crowd compact rows. The desktop table, sorting, bulk selection, and administrative data remain available.
- Local search remains the primary result set and keeps the existing title, artist, lyric, relevance, typo-tolerance, offline, and stale-request behavior. Online lyrics results remain clearly separated and require lyrics/metadata review before the existing save flow creates a church song.
- Standalone song details default to **Lyrics** and organize the existing renderer into **Lyrics**, **Resources**, and **Details**. The same drawer can keep its existing workflow-specific presentation in controller and selection contexts. Existing arrangement order, repeated sections, resource permissions, audio/link handling, metadata shape, and editor behavior remain authoritative.
- A user with current service-plan edit permission may add a library song from the standalone row menu or details view even when that user cannot edit songs. The user selects an existing service plan and one of its sections; the song is appended as a new plan item in that section. **Service** is created only when the user selected a plan that was initially empty. If the original plan or section is no longer available, explain the change and require a new plan or section selection. The action writes an existing library song reference and does not create a song, choose a new schema field, alter the live service, or add anything to a presentation outline.
- Direct attachment fetches the selected plan's latest contents and saves against its current revision. A revision conflict is rebased once onto the latest plan while preserving unrelated changes. Each operation keeps stable section/item/reference/save-operation IDs across confirmed pre-commit failures and uncertain responses. A small browser recovery record is scoped to the original church, account/session, plan, destination, and song; reopening checks the saved plan for the same reference before retrying. A new destination requires an explicit selection, and a separately initiated attachment remains an intentional repeat. Server authorization stays authoritative, and obsolete account/church/song/session/route results cannot initiate later writes or present stale confirmation.
- The current service-plan song reference stores the library song ID, title, and optional key. It has no arrangement field, so direct attachment preserves the existing reference semantics and does not imply that a particular arrangement was stored.
- Confirmed attachment feedback names the destination and may offer **Open service plan**. It reports success only after the plan mutation is acknowledged or the latest saved plan confirms that the same occurrence was committed.
- The standalone create screen originally presented **Enter or paste lyrics**, **Find lyrics online**, and **Import TXT file** as immediate entry actions. The December 10, 2026 correction below supersedes that method-selector presentation while retaining reviewed imports and explicit replacement confirmation.
- The attachment dialog may open above the song details drawer. Escape closes the top dialog first and returns focus to the details action; a second Escape closes the drawer. Primary navigation stays hidden until both surfaces close.
- Shared mobile navigation remains visible during ordinary browsing, is hidden while song details or an attachment dialog is focused, and returns after those surfaces close. Desktop shell and controller-specific **Add to outline** behavior remain unchanged.

## Phase 3 product decisions

- **Song detail sections:** Use Lyrics, Resources, and Details in the standalone library, with Lyrics first. Preserve existing resource and lyrics renderers and keep the controller/selection experience adapted to its workflow. **Approval source:** Phase 3 request, December 6, 2026.
- **Direct service-plan attachment destination:** Add the song as a new item inside the section selected by the user; create the product's existing default Service section only when the user explicitly selected an initially empty plan. If an existing section is deleted or an initially empty plan gains sections, require a current destination selection and never silently redirect. Keep service-plan permission independent of song edit permission. **Approval source:** Phase 3 request, December 6, 2026.
- **Concurrent and uncertain attachment:** Read current plan content before mutation, use the existing revision-checked service-plan endpoint, preserve unrelated concurrent edits, and identify the same attempted occurrence after an uncertain response before retrying. Retain only a narrow local recovery record scoped to church, account/session, plan, destination, and song; reopen and reconcile the saved plan before reusing the same intent. A destination change creates a new explicit intent, and duplicate prevention is never based only on song ID. **Approval source:** Phase 3 request and December 6 closeout.
- **Arrangement semantics:** Do not add arrangement persistence to service-plan references; the current schema does not represent it. **Approval source:** Phase 3 request, December 6, 2026, which limits arrangement choice to cases supported by the existing service-plan model.

## Phase 4 additions

The December 7, 2026 Phase 4 request confirms the following editing behavior while retaining the Phase 1-3 permissions, data-integrity, and presentation boundaries:

- **Shared mobile editor:** Use one shared lyrics editor with three narrow-screen areas: **Lyrics**, **Order**, and **Preview**. They share editing state. The title, arrangement selector, save action, and save state remain visible. At 1024px and wider, retain the existing desktop multi-panel workflow.
- **Lyrics and formatting:** Edit actual formatted sections. Keep existing section parsing, format controls, slide generation, and import workflows. Long and multilingual text stays intact; responsive layout does not rewrite lyrics, section type, or formatting.
- **Arrangement semantics:** Arrangement IDs remain stable. The arrangement being edited is local editor context; the song's existing `selectedArrangement` remains the persisted default. Switching the editing arrangement does not silently change that default, and creating, renaming, duplicating, deleting, and selecting arrangements keeps the existing minimum-arrangement rules. No schema field is added.
- **Song-order occurrences:** Each order row is one occurrence referencing an underlying section by its current name. Repeated occurrences keep separate IDs and may move independently. Removing one occurrence does not delete lyric content; deleting a lyric section continues to remove its order references under existing behavior. Reordering supports pointer, touch, and keyboard sorting.
- **Preview isolation:** Preview uses the existing `DisplayWindow` renderer with current edited section/slide content. It is clearly labeled as preview and does not mutate the active outline, live slide, projector, monitor, stream, or auxiliary output. It must not mount the live presentation workflow or load slide background media merely to preview lyrics.
- **Existing-song recovery:** Existing-song edits use a separate narrow local recovery record, scoped to logical database, church, account, song, editor operation, and saved baseline. Recovery records have their own revisions, so stale windows cannot replace or clear a newer copy. Recovery prompts the user to inspect and explicitly restore or discard; a recovered draft is not a church-library save and is not applied over a newer saved revision automatically.
- **Save and sync evidence:** A completed local persistence mutation is reported as **Saved on this device**. Recovery is reported separately as **Draft saved on this device**. Workspace retry/failure status comes from the existing controller sync connection state. No individual song is labeled **Synced** without acknowledgement of that exact song revision. Offline editing remains available wherever the local database is available; temporary network loss does not itself mean access was revoked.
- **Interruption and partial writes:** A pending save blocks repeat submission and fixes the submitted snapshot until completion. Failure keeps the local edits. Existing Song V2 write progress is preserved and retry resumes acknowledged writer steps. A stale song/database/owner callback cannot report success for another editing session.
- **Conflict review:** A content conflict keeps the local draft and requires an explicit choice. The operator may keep editing or load the current saved song after confirming local recovery; loading starts a new editing baseline and leaves the previous draft as a separate recovery copy. A temporary network/database error is not automatically called a content conflict.
- **Shared surfaces:** Browser, PWA, Capacitor, tablet, desktop, and Electron builds use the same responsive editor. Native lifecycle hooks only add app background and back integration. Desktop and controller save semantics remain distinct, and library editing cannot change current presentation output.
- **Owner-bound editor session:** An existing-song editor stays bound to the original song, logical database, church, account/session, and permission state for that opening. If the active owner changes, preserve recovery under its original owner and block further writes from the retired editor, including when the same song ID exists in another database. Temporary database unavailability keeps the loaded editor read-only and is distinct from an owner change. Recovery identity remains stable when the same account and church reopen the application.
- **Serialized recovery lifecycle:** Debounced, lifecycle, page-dismissal, and save-preparation recovery writes share one ordered queue with explicit discard and successful-save cleanup. Every acknowledgement and deletion applies to the exact recovery ID and revision submitted. A stale acknowledgement cannot mark newer edits protected; a terminal discard or confirmed save cannot be undone by a queued write; an independently changed recovery remains available for review.
- **Pending-save dismissal:** Close, Escape, browser back, native back, parent dismissal, and route transitions cannot launch a conflicting discard or imply that a submitted song write was cancelled. Repeated save activation is blocked. Nested editor overlays close before the editor and restore focus to their trigger.
- **Exact interrupted Song V2 intent:** A resumed partial write is tied to the same song, owner/database, saved baseline, and edited intent. Previously acknowledged writer steps are not repeated. A changed baseline or edit requires conflict review, and local recovery remains intact when retry or recovery storage fails. No song schema change is introduced.
- **Attachment owner checkpoint:** Direct service-plan attachment revalidates account, church, permission, route/dialog session, and operation identity immediately after each awaited recovery checkpoint and before each plan write, including after a conflict rebase.
- **Overlay ownership:** Ordinary app dialogs remain below floating-window surfaces; editor-owned and nested dialogs use the editor or floating-window overlay host. Existing focus, dropdown, context-menu, backdrop, busy-state, and presentation behavior remains under the shared Modal and overlay conventions.
- **Attachment recovery storage:** Attachment operations use transaction-safe IndexedDB compare-and-swap revisions, not the Web Locks API. Existing localStorage v1 and v2 recovery records are copied into IndexedDB before their exact source snapshots are removed. Once an exact copied snapshot is acknowledged, it remains historical evidence and does not conflict with later revisions of its operation. Newly discovered legacy writes remain unacknowledged and conflicting intent or attempted-write evidence stays available for review. Interrupted migration remains recoverable, and unreadable or unavailable recovery storage blocks the plan write with an actionable message.

No song or service-plan schema change, new synchronization engine, or new general mutation framework is authorized by Phase 4.

## Phase 5 additions

The December 7, 2026 Phase 5 request adds native runtime support while retaining the ownership, recovery, permission, save, overlay, and presentation guarantees above:

- Service-plan attachment recovery uses IndexedDB transactions and exact storage revisions so concurrent windows serialize writes without depending on Web Locks. Migration copies the existing localStorage v1 and v2 records before exact-value cleanup. An acknowledged migration snapshot is retained as historical evidence without competing with later operation revisions; a newly discovered legacy write remains detectable and conflicting migration evidence is not silently selected. Operation IDs, unresolved reference IDs, and attempted-write evidence are retained.
- Capacitor Google and Microsoft sign-in starts from the app, opens the existing hosted Firebase redirect flow in the native system-browser surface, and returns through `worshipsync://auth/callback` with only the opaque broker request ID. The broker secret remains in native secure storage; the existing one-time exchange completes the same Firebase identity and WorshipSync session. Email/password sign-in and existing provider-linking and account-collision rules remain available.
- Browser OAuth state/nonce remains owned by Firebase's redirect SDK. Native callback parsing accepts only the registered scheme, host, path, and one request-ID parameter. The client checks that ID against its persisted pending operation before polling. Email verification preserves the same current-account flow and keeps resend secrets in secure storage.
- Broker browser completion and exchange claims are persisted with Firestore transactions, so independent server instances cannot claim the same operation or consume the same exchange code. Exchange codes are single-use; an abandoned exchange claim becomes terminal after its short lease. Completed status is bound to the broker's Firebase user ID; a saved client session for another account is not accepted as the completed sign-in, and the old attempt is retired so the user can sign out and start again.
- Native secure-storage failures remain visible as actionable sign-in errors. A saved email-code resend secret is read inside the resend error boundary, and a lost or failed secure read does not silently lose the underlying storage error.
- Provider buttons are enabled for native existing-account sign-in. Native new-church creation and invite acceptance keep their existing supported email/password route; native invite acceptance directs an existing provider account to sign in first and return to the invite.
- Native back follows the active overlay stack: a nested dialog gets the first Escape, a busy dialog consumes back while it blocks dismissal, and editor exit continues through the existing unsaved-change guard. Creation and picker flows retain their current draft and history behavior.
- One Android back event delivered to more than one Capacitor listener dispatches at most one synthetic Escape in that JavaScript event turn. The shared overlay ownership rules decide which surface consumes it; hardware-back behavior still requires Android runtime verification.
- Capacitor app-resume and URL-open callbacks restore the secure pending authentication operation. External resource links opened through the shared helper use the native browser plugin; browser and Electron handling remain on their existing paths.
- The runtime verification record distinguishes code checks, builds, installed runtimes, exercised journeys, and unavailable platforms. Responsive browser results do not stand in for Android WebView, iOS, PWA, or Electron execution.
- Attachment migration compares complete recovery intent and write evidence before reconciling a localStorage copy with IndexedDB. It commits the IndexedDB copy first, then removes only an unchanged source key/value. The acknowledged migration provenance separates that historical snapshot from newly discovered older-window writes, so legitimate prepared, attempted, uncertain, and confirmed operation updates can continue while new conflicting evidence still blocks mutation for review. localStorage and IndexedDB do not share an atomic transaction; interrupted copies remain recoverable, and recovery checkpoint failures are shown before any service-plan write.

No song or service-plan schema change, provider token in a redirect URL, new account system, synchronization engine, or general mutation framework is introduced by Phase 5.

## December 8 editor UX corrections

The December 8, 2026 correction request restores the production desktop interaction and refines the shared mobile editor while retaining the Phase 1-5 persistence, recovery, authorization, synchronization, and mutation-safety guarantees:

- Song-order rows use a compact production-style layout with a subtle drag indicator, readable section name, and one remove action. The whole row is sortable with a keyboard-accessible interaction; visible Move up/Move down actions and repeated-occurrence descriptions are not required. Each occurrence retains its own identity and removal behavior. Removing one occurrence cannot delete its underlying lyrics, and the remove control cannot initiate sorting or change selection through event propagation.
- Touch reordering uses an activation delay and leaves vertical panning available for natural scrolling. Pending-save and disabled behavior remains authoritative.
- Mobile arrangement switching and the existing arrangement manager are grouped near the editor header. Editing a non-default arrangement remains distinct from the persisted default; the distinction is shown only when they differ.
- Lyrics, Order, and Preview remain focused mobile tasks. Section creation, import, and the add-to-order preference remain available through a compact contextual action. Preview remains isolated from live presentation output.
- Opening the controller lyrics editor hides the controller toolbar and gives its space to the editor without unmounting controller state or changing the selected item, presentation mode, or live output. Closing the editor restores the prior controller layout. Standalone Song Library and service-plan entry points retain their existing owner-aware dialogs and dismissal behavior.
- Desktop order rows and editor action sizing follow the production desktop editor on `master`; the song-order sidebar width does not need to increase.

Approval source: current user request, December 8, 2026. No persistence, recovery, authorization, synchronization, or schema behavior is changed.

## December 10 song creation UX correction

The December 10, 2026 request restores a cohesive production-style song form across standalone Song Library, controller, and service-plan creation while retaining the existing recovery, permission, import, metadata, duplicate, persistence, and attachment guarantees:

- Song name, optional artist and album, lyrics, processing options, advanced settings where available, and the primary create action remain in one form. Manual lyrics entry is immediately available. TXT import and online search sit together near Lyrics; there is no separate creation-method selector.
- Online lyrics search uses the entered song name and optional artist and album. Search stays unavailable until a valid name is entered. Results retain provider identification, preview, attribution, reviewed metadata, stale-request protection, and explicit confirmation before replacing meaningful draft content. Closing or cancelling search retires its request so late results cannot reopen the surface or apply lyrics.
- Desktop search results use the space beside the form. Mobile search presents results as a focused surface and returns to the reviewed form after application or close.
- TXT selection remains direct. Its full review surface includes editable title and artist, parsed CCLI and copyright metadata, lyrics, formatting preview, and warnings. Cancelling leaves the current form unchanged; applying over meaningful draft content requires explicit confirmation.
- Standalone Song Library uses **Create song** and **Back to Song Library**. Service-plan creation uses **Create and attach** and keeps plan-appropriate back wording. Controller creation keeps its existing action and outline behavior. Duplicate guidance follows the active creation context.
- When online results are closed, the form centers within an adaptive maximum width. The form remains readable in constrained controller containers and at mobile widths, with comfortable touch controls and an accessible primary action.

No song schema, persistence, synchronization, permission, service-plan attachment, or controller outline behavior changes are authorized by this UX correction.

## December 10 product decision

- **Song creation entry surface:** Keep manual lyrics entry directly available in the creation form. Place TXT import and online search together near Lyrics and remove the standalone three-method section. Use one reviewed form across creation contexts; focus mobile on search results while retaining the side-by-side desktop experience. Closing online search retires the associated request. **Approval source:** current user request, December 10, 2026. This decision supersedes only the standalone creation-method presentation approved in Phase 3; the reviewed-import, replacement-confirmation, draft-recovery, metadata, permission, and persistence decisions remain in force.

## Product decisions

- **Unfinished creation:** A meaningful draft is saved/recoverable across supported interruptions and requires an explicit discard choice. Empty forms do not prompt. Scope recovery by church, account/session, database, and context. This protects operator work without allowing a global or cross-church draft. Approval: Phase 1 request, December 4, 2026.
- **Canonical draft ownership:** The logical account database name is the stable owner key across the creator, library, picker, and import surfaces. The physical PouchDB name is used only to locate a former key for safe recovery. Migration never merges or replaces differing copies without a user choice. Guest drafts use a reserved local identity. Approval: Phase 1 closeout request, December 5, 2026.
- **Concurrent draft changes:** Automatic writes and clears apply only to the exact snapshot last read. If another screen changes the saved copy, the current form remains intact until the user resumes, replaces, or discards a version. Approval: Phase 1 closeout request, December 5, 2026.
- **Picker opening and pending work:** Initial search/form values are applied once per intentional opening. A pending create or attach blocks close requests; if attachment fails after creation, the saved song remains searchable and the picker explains how to retry attachment. Approval: Phase 1 closeout request, December 5, 2026.
- **Permission changes during creation:** A live loss of song-edit access disables song editing and import without deleting local recovery data. Existing-song attachment continues under its existing service-plan permission. Approval: Phase 1 closeout request, December 5, 2026.
- **Imported metadata edits:** Final reviewed title, artist, and album win over imported values while provenance remains. This preserves explicit user corrections and attribution. Approval: Phase 1 request, December 4, 2026.
- **View versus mutation access:** Library browsing and details do not require presentation-operator access. Existing songs remain attachable in a service plan, while song creation/import/edit/delete uses the existing `canEditSongContent` access rule, including when a create route is opened directly. This makes the library discoverable without creating a new permission model. Approval: Phase 1 request, December 4, 2026.
- **Create destinations:** Standalone success opens the created song's details; service-plan success attaches the persisted song and returns to the plan; controller success keeps its existing controller destination. This provides a useful next step within each user's active workflow. Approval: Phase 1 request, December 4, 2026.
- **Platform capability messaging:** Native controller, overlay, auxiliary, and remote output features remain available when supported; dedicated display rendering remains separately restricted. This avoids confusing controller capability with display rendering. Approval: Phase 1 request, December 4, 2026.

## Important scenarios and regression evidence

| Scenario | Expected outcome | Tests |
| --- | --- | --- |
| Manually entered artist or album | Both appear in the saved song metadata | `CreateItem.test.tsx` |
| Imported candidate with edits | Final title, artist, album, and lyrics override imported values; provenance remains | `CreateItem.test.tsx`; TXT import coverage |
| Reload, return, account switch, or church switch | Correct draft resumes only in its original owner scope | draft persistence and `CreateItem.test.tsx` |
| Back, cancel, and explicit discard | Meaningful work is preserved unless the user confirms discard; empty draft exits directly | `CreateItem.test.tsx`; native behavior still needs device verification |
| Duplicate title or CCLI | Existing song can be opened/attached and the draft can be resumed; separate creation is explicit | `CreateItem.test.tsx`; Service Plan picker tests |
| New standalone song | Library search clears and details open for the saved ID | `SongLibrary.test.tsx`; `CreateItem.test.tsx` |
| Local search and online search race | Online rows appear above local rows when requested; a stale response cannot appear or be acted upon | `FilteredItems.test.tsx`; responsive browser suite |
| Read-only library | Songs and details remain available without edit, delete, or create actions | Home, FilteredItems, and responsive browser tests |
| Read-only service-plan picker | Existing songs can be attached; song creation and import remain unavailable | `ServicePlanLibraryPicker.test.tsx`; `CreateItem.test.tsx` |
| Logical and physical database names differ | One canonical key is used before and after DB initialization; a safe legacy key is migrated, while conflicting copies stay intact | `createItemDraftPersistence.test.ts`; `CreateItem.test.tsx`; `ServicePlanLibraryPicker.test.tsx` |
| Guest cancellation | Save-and-return stores a guest-only recovery draft | `CreateItem.test.tsx`; `createItemDraftPersistence.test.ts` |
| Cross-screen or legacy conflict during owner change | Existing copies remain unchanged until a version is explicitly selected | `createItemDraftPersistence.test.ts`; `CreateItem.test.tsx` |
| Another screen changes the draft while discard confirmation is open | Discard applies only to the exact version shown before confirmation; the newer version remains saved | `SongLibrary.test.tsx` |
| Song permission is reduced while the form is open | Editing and import stop; the persisted draft remains available | `CreateItem.test.tsx` |
| Song write fails or is interrupted after commit | Failed writes can be retried with the same ID; committed songs are returned without a duplicate write | `CreateItem.test.tsx`; `itemUtil.test.ts` |
| Picker props or local DB readiness change while lyrics are typed | Opening seed does not replace current Redux form content | `ServicePlanLibraryPicker.test.tsx` |
| Attachment is pending or fails | Close is blocked during the request; failure keeps the picker open with actionable feedback | `ServicePlanLibraryPicker.test.tsx`; `ServicePlanContentPanel.test.tsx` |
| Responsive library | Wrapped rows and touch targets work without horizontal overflow | `test:e2e:song-library-responsive` at required viewport widths |
| Standalone song details | Lyrics is the default tab; Resources and Details retain existing data and actions; controller selection details keep their existing workflow | `ViewSongSectionsDrawer.test.tsx`; responsive browser suite |
| Attach an existing song from its row or details | Current service-plan edit permission is checked independently of song edit access; the target section receives one new reference after the revision-checked save | `AddSongToServicePlanDialog.test.tsx`; `FilteredItems.test.tsx` |
| Concurrent plan change during direct attachment | A revision conflict reloads the current plan and preserves unrelated additions; an uncertain save recognizes the same reference ID before retry | `servicePlanSongQuickAttach.test.ts` |
| Failed/offline service-plan list load | Retry performs a new eligible-plan request, shows pending state, and succeeds after failure or reconnect | `AddSongToServicePlanDialog.test.tsx` |
| Empty-plan attachment loses response or fails before commit | Retry keeps section/item/reference/operation IDs and leaves exactly one committed song reference | `AddSongToServicePlanDialog.test.tsx`; `servicePlanSongQuickAttach.test.ts` |
| Selected section is removed or empty plan gains sections | No default section is recreated for a deleted target and no song is redirected; select a current section | `servicePlanSongQuickAttach.test.ts`; `AddSongToServicePlanDialog.test.tsx` |
| Uncertain attachment is reloaded or reopened | The original reference is checked against the current saved plan; the selected section is kept when still valid | `AddSongToServicePlanDialog.test.tsx` |
| Route, account, church, song, or permission changes during a read | Retired reads cannot start a save or show stale confirmation | `AddSongToServicePlanDialog.test.tsx`; `servicePlanSongQuickAttach.test.ts` |
| Add-to-plan opens above song details | Escape closes the top modal first, returns focus, and leaves the drawer open; a second Escape closes the drawer and restores navigation | `test:e2e:song-library-responsive` |
| Cancel online lyrics search while a request is pending | The request is retired; late results cannot reopen search or replace lyrics | `CreateItem.test.tsx`; `test:e2e:song-library-responsive` |
| Standalone song creation form | Manual lyrics remain immediately available; search and TXT import stay beside Lyrics; labels describe the Song Library workflow | `CreateItem.test.tsx`; `test:e2e:song-library-responsive` |
| Original plan is no longer listed during recovery | Reconcile the original plan key, explain that it is unavailable, and wait for an explicit current-plan choice | `AddSongToServicePlanDialog.test.tsx` |
| Existing-song lyrics editor on a phone | Lyrics, Order, and Preview share one edit state; title, arrangement, and save remain discoverable | `LyricsEditor.test.tsx`; `test:e2e:song-library-responsive` |
| Repeated order sections | Reorder or remove one Chorus occurrence without deleting the underlying Chorus lyrics | `LyricsEditor.test.tsx`; `test:e2e:song-library-responsive` |
| Arrangement default versus editing context | Switch/edit an arrangement without changing the persisted default unless the user explicitly sets it | `LyricsEditor.test.tsx`; responsive browser suite |
| Newly created arrangement has no slides yet | Save it with the existing song's slide layout, or generate the standard title/body/blank layout when the song has no template | `overflow.test.ts`; responsive browser suite |
| Existing-song recovery after close/background/reopen | Offer a scoped local draft for explicit restore, preserve its saved baseline, and isolate another account/church | `songLibraryEditRecovery.test.ts`; responsive browser suite |
| Local save versus remote synchronization | Show local persistence only after the save callback acknowledges it; use workspace sync state separately and do not claim a song is synced without its revision acknowledgement | `LyricsEditor.test.tsx`; responsive browser suite |
| Delayed save and edits during submission | Prevent duplicate submission and hold the form snapshot until save resolves; a failed write keeps the draft | responsive browser suite |
| Existing-song revision conflict | Preserve local edits, load the current revision only on request, and keep the earlier draft in a separate recovery record | responsive browser suite; `songV2Writer.test.ts` |
| Song V2 interrupted write | Retry only the writer's unacknowledged progress and retain the saved draft across interruption | `songV2Writer.test.ts`; `songLibraryEditSave.test.ts` |
| Existing-song editor owner changes while mounted | Retain the loaded draft and recovery under the original owner; block new writes after account, church, database, or permission changes, including equal song IDs | `LyricsEditor.test.tsx`; `LyricsEditor.v2Hydration.test.tsx`; `songLibraryEditRecovery.test.ts` |
| Recovery acknowledgement arrives after another edit | Do not label the newer snapshot protected until its own write is acknowledged | `LyricsEditor.test.tsx` |
| Queued recovery followed by discard or successful save | Drain the in-flight write, then compare-and-delete its exact acknowledged revision; do not recreate terminal drafts | `LyricsEditor.test.tsx`; `songLibraryEditRecovery.test.ts` |
| Browser/native back during song save | Keep the editor open, block repeat save/discard, and explain the pending operation | `LyricsEditor.test.tsx` |
| Interrupted Song V2 retry no longer matches its intent | Preserve progress for review and reject retry against a changed owner, baseline, or editing snapshot | `songLibraryEditSave.test.ts`; `songV2Writer.test.ts` |
| Attachment owner retires during an awaited recovery checkpoint | Do not initiate a plan write under the retired account, church, permission, route, dialog, or rebased workflow | `servicePlanSongQuickAttach.test.ts` |
| Existing localStorage attachment recovery migrates | Copy v1/v2 snapshots to IndexedDB transactionally, preserve operation identity, and delete only an unchanged source value after commit | `servicePlanSongAttachmentRecovery.test.ts` |
| Two windows update or clear the same attachment recovery | Use transaction revision compare-and-swap so a stale writer cannot replace or clear a newer operation | `servicePlanSongAttachmentRecovery.test.ts`; `AddSongToServicePlanDialog.test.tsx` |
| Native Google/Microsoft sign-in returns to Capacitor | Accept only a matching opaque broker ID, keep its secret in secure storage, and finish the existing one-time Firebase/WorshipSync exchange | `nativeAuthCallback.test.ts`; `authStorage.test.ts`; `authDesktopBroker.test.js` |
| App dialog composes with floating windows | Keep unrelated dialogs under floating windows and keep nested editor dialogs in their owning overlay layer | `Modal.test.tsx`; `test:e2e:song-library-responsive` |

## Implementation references

- `client/src/pages/SongLibrary.tsx`
- `client/src/containers/CreateItem/CreateItem.tsx`
- `client/src/utils/createItemDraftPersistence.ts`
- `client/src/components/FilteredItems/FilteredItems.tsx`
- `client/src/containers/ItemLibrary/ItemLibrary.tsx`
- `client/src/pages/Services/ServicePlanLibraryPicker.tsx`
- `client/src/pages/Services/AddSongToServicePlanDialog.tsx`
- `client/src/pages/Services/servicePlanSongQuickAttach.ts`
- `client/src/pages/Services/servicePlanSongAttachmentRecovery.ts`
- `client/src/containers/ItemEditor/LyricsEditorPanel.tsx`
- `client/src/utils/overflow.ts`
- `client/src/components/Modal/Modal.tsx`
- `client/src/utils/songLibraryEditRecovery.ts`
- `client/src/utils/songLibraryEditSave.ts`
- `client/src/pages/Login.tsx`
- `client/src/utils/nativeAuthCallback.ts`
- `client/src/utils/secureNativeStorage.ts`
- `client/src/utils/platformCapabilities.ts`
- [Manual item-library search](item-library-search.md)
- [Song TXT import](song-txt-import.md)
