# Mobile and Song Library UX roadmap

- **Branch:** `in-progress-2`
- **Phase 1 closeout review date:** December 5, 2026
**Phase 3 implementation review date:** December 6, 2026
**Phase 4 implementation review date:** December 7, 2026
**Current phase:** Phase 5 implementation and the Phase 5A reliability closeout are recorded below. Phase 5B installed PWA, native-device, and Electron runtime sign-off remains open. Phase 6 remains proposed.
**Scope:** Song Library browsing and editing, song details, creation/import discovery, direct service-plan attachment, and safe local recovery, preserving the Phase 1 safety guarantees and Phase 2 shared responsive application shell.

## Roadmap

1. **UX correctness, safety, and shared experience foundation** — protect unfinished work, persist reviewed metadata, correct access and capability messaging, improve search/library states, and verify responsive interactions. **Complete; see Phase 1 closeout below.**
2. **Shared responsive mobile navigation, Home, onboarding, and application shell** — organize entry points and onboarding around available space, session, permission, and capability while retaining one shared application shell. **Complete; see Phase 2 closeout below.**
3. **Song Library browsing, song details, creation, and service-plan integration redesign** — implementation and responsive browser verification complete; installed PWA, native-device, and Electron runtime sign-off remains open. See Phase 3 implementation record below.
4. **Mobile-first lyrics editing, arrangement editing, and synchronization confidence** — make editing comfortable at phone widths and show clear local-save, sync, and recovery status without weakening existing conflict handling.
5. **Native integration and platform-specific polish** — verify and improve native lifecycle, secure storage, SQLite, app update, and device integration where a true platform capability calls for it.
6. **Advanced song organization, favorites, rehearsal mode, and audio improvements** — consider organization and rehearsal features after the shared foundation and editing workflow are reliable.

## Phase 1 closeout

### Audit findings

| Finding | Result | Evidence / implementation |
| --- | --- | --- |
| Leaving embedded song creation reset the Redux form without an explicit discard choice. | Confirmed. | `CreateItem` now offers keep, save-and-return, or explicit discard for meaningful drafts; empty drafts exit directly. |
| Manual artist and album values were not consistently merged into saved song metadata. | Confirmed. | Creation now persists the final reviewed title, artist, and album while preserving import provenance and licensing fields in the current metadata shape. |
| Standalone creation could leave the user at the library without opening the song just created. | Confirmed. | On successful persistence, the search clears, success is announced, and the saved song's details open. |
| Standalone duplicate review lacked a useful existing-song action. | Confirmed. | Existing songs can be opened; the unfinished draft is saved and remains available to resume. Service-plan selection keeps its attach behavior. |
| Standalone Song Library visibility was tied to operator access, and read-only screens did not consistently explain available access. | Confirmed. | Authenticated and guest sessions can discover the library under the existing route/session checks. Read-only users can browse details and attach existing songs to service plans; song create/import/edit/delete actions stay hidden or disabled under `canEditSongContent`, including direct create-route attempts. |
| Home and sign-in copy varied by native detection, and some mobile controller copy implied unsupported output limits too broadly. | Confirmed. | Shared product copy now reflects supported presentation, overlays, auxiliary controllers, and remote output control. The display-route guard explains the remaining dedicated-rendering limitation. |
| Local library feedback did not distinguish all loading, empty, unavailable, no-result, background-sync, and online-search states. | Confirmed. | `FilteredItems` and `ItemLibrary` now provide distinct states and relevant recovery actions, with copy appropriate to songs, custom items, timers, and read-only access. |
| Online search wording did not say it searches by title; stale requests could leave obsolete results actionable. | Confirmed. | The action says “Search online by title”; the provider receives `trackName`; local results are listed first; query/session ownership invalidates stale requests and actions. |
| Native local database errors directed people to browser-storage settings. | Confirmed. | Capacitor now receives app restart guidance; Electron receives desktop-app guidance; browser/PWA surfaces keep browser-storage guidance. The underlying startup/retry behavior is unchanged. |
| Draft ownership could switch from the logical account database to the prefixed physical PouchDB name. | Confirmed. | All creation, library, picker, recovery, duplicate, import, cancel, and discard flows now use the same logical database owner. Safe old-key recovery migrates only when one copy exists; different copies stay until an explicit choice. |
| Picker initialization could reseed the shared Redux form after its owner, database readiness, or seed props changed. | Confirmed. | Seed values now apply once per open session. Existing edits survive rerenders and database readiness changes. Picker close paths save or discard against the exact saved draft. |
| An owner transition or discard confirmation could replace a saved-draft version that changed elsewhere. | Confirmed. | Automatic saves pause while canonical or legacy conflicts remain. Owner transitions and lifecycle flushes compare against the last observed version. Library discard now snapshots the exact version before confirmation and keeps a newer cross-screen version intact. |
| Guest mode had no church or account key and could not recover a draft. | Confirmed. | Guest drafts now use a reserved local guest identity under the demo database, separate from authenticated users and churches. |
| Open song forms could remain editable after song-edit permission was reduced. | Confirmed. | Form fields, TXT import, and online lyrics import follow current `canEditSongContent`; the local draft remains stored, and permitted existing-song attachment remains available. |
| Failed song creation left the pending state locked, and an interrupted committed write could be retried with a new ID. | Confirmed. | Failed requests release the pending state. A persisted per-draft retry ID makes a retry load an already-created song rather than writing a second document. |
| A parent plan-element change could close the picker during creation or redirect attachment to the newly selected element. | Confirmed. | Parent closure is deferred while work is pending. Attachment checks the plan element where the picker opened and reports a saved-but-unattached result if that target changed. |

### Findings already handled by existing code

- The shared local search already covered title, artist, and lyric evidence, relevance ranking, conservative typo retrieval, and lyric excerpts. Phase 1 preserved these rules and added current-result/action guards and clearer result counts.
- TXT import already parses locally, presents an explicit review/apply step, flags ambiguous content, and asks before replacing an existing draft. Phase 1 changed how final reviewed fields are persisted, not the parser or its schema.
- Song creation already writes through the existing PouchDB path, and service-plan attachment waits for the saved item and completed plan update. The closeout keeps those durability boundaries and makes retry/target-change outcomes explicit.
- Controller startup already distinguishes local database readiness from initial/background replication and retries server failures. Existing cached-content and authentication recovery paths were preserved; this phase corrected platform-specific local-database error copy only.

### Findings not reproduced

- No defect was found in the local relevance scorer, typo handling, or lyric excerpt matching while exercising the existing search contract and tests.
- No premature success was reproduced in the service-plan create-and-attach path: the existing create utility resolves after the database write, and the picker attaches the returned saved item.
- No evidence required a Song V2 schema change. The patch keeps the current song document shape and does not alter the codec or migrations.
- Temporary server unavailability was not treated as definitive authorization revocation in the examined startup path. Existing retries and local-cache readiness tests remain authoritative. Song mutations now consistently use the existing access-tier rule; authentication and tenant-isolation boundaries were not changed.
- No search-ranking, Song V2, or live presentation behavior change was needed for this closeout. The local search and presentation workflows continue through their existing implementations and focused suites.

### Behavior before and after

**Before:** In addition to the original Phase 1 issues, draft ownership could vary with database readiness, picker rerenders could reseed active lyrics, owner changes could write through unresolved conflicts, guest drafts had no stable local scope, and failed song creation could not be retried safely. A permission reduction or plan-element change could leave stale actions or an ambiguous attachment result.

**After:** Drafts use one logical owner across create, library, picker, import, recovery, and cancellation surfaces. Safe legacy copies migrate; conflicting versions remain until chosen. Guest recovery is isolated. Picker edits survive rerenders, access drops disable editing while preserving drafts, stale plan targets are guarded, and failed or interrupted writes can be retried without duplicating a saved song. The original Phase 1 outcomes remain: reviewed metadata persists, standalone success opens details, duplicates remain actionable, search states are explicit, and platform copy follows capability.

**Behavior intentionally unchanged:** Existing local search ranking, TXT classification/review, song document schema, Song V2 codec, service-plan attach destination, controller creation destination, access-tier rules, replication and conflict behavior, live presentation, overlay/auxiliary control, and dedicated display-render restrictions.

### Architectural decisions

- Responsive layout is selected from measured library width. `getPlatformCapabilities()` describes supported behavior. Existing access-tier and route/session checks continue to authorize mutations.
- One shared `FilteredItems` and `CreateItem` implementation serves the Song Library, controller, and service-plan picker. Context is explicit so search/creation behavior is shared while close and success destinations remain correct.
- Local recovery is a versioned `localStorage` record scoped by church, account/session, logical database, and workflow. The physical PouchDB name is used only to find a previous key; migration preserves conflicting versions for explicit resolution. Guest mode uses a reserved local identity. Records store the existing editable form fields, strip transient import results/errors, and add no song/API schema field.
- Saves and clears compare the current record with the last version read by the screen. Visibility, page, native lifecycle, owner transitions, and multi-tab storage events use the same conflict protection. Song creation saves a retry ID with the draft and reuses it until the operator changes song content.
- The picker seeds once per opening session, awaits service-plan attachment, blocks close during pending work, and checks that the target plan element is still the one where the picker opened.
- A database write and a local recovery copy are separate states. The UI reports a created song only after persistence resolves; it does not describe draft recovery as an offline database save or a successful sync.
- Manual artist/album input and imported metadata merge into the existing metadata shape. Reviewed title/artist/album values override their imported values; source, CCLI/license, and provider provenance stay intact.

### Files changed for Phase 1

- Library and discovery: `client/src/pages/Home.tsx`, `client/src/pages/AppEntry.tsx`, `client/src/pages/SongLibrary.tsx`, `client/src/containers/ItemLibrary/ItemLibrary.tsx`, `client/src/containers/Songs/Songs.tsx`.
- Search and details: `client/src/components/FilteredItems/FilteredItems.tsx`, `client/src/components/FilteredItems/ExternalLyricsResultItem.tsx`, `client/src/components/Input/SearchInput.tsx`, `client/src/components/PlatformCapabilityRouteGuard/PlatformCapabilityRouteGuard.tsx`.
- Drafts and creation: `client/src/containers/CreateItem/CreateItem.tsx`, `client/src/store/createItemSlice.ts`, `client/src/utils/createItemDraftPersistence.ts`, `client/src/pages/Services/ServicePlanLibraryPicker.tsx`, `client/src/pages/Services/ServicePlanContentPanel.tsx`.
- Startup wording: `client/src/context/controllerInfo.tsx`, `client/src/utils/startupMessages.ts`.
- Regression coverage: directly associated tests in the same feature areas and `client/e2e/song-library-responsive.mjs` with its synthetic fixture.
- Product references: [Song Library and song creation safety contract](features/song-library-ux.md), [Song TXT import contract](features/song-txt-import.md), [Feature Contracts registry](features/README.md), and the existing [dedicated Song Library release note](../release-notes/2026-12-03-dedicated-song-library.json).

### Required verification

Closeout results recorded December 5, 2026:

| Check | Result | Notes |
| --- | --- | --- |
| Focused draft, create, search, and service-plan tests | Passed | `npm.cmd test -- --runInBand --silent src/utils/createItemDraftPersistence.test.ts src/utils/itemUtil.test.ts src/store/createItemSlice.test.ts src/containers/CreateItem/CreateItem.test.tsx src/pages/Services/ServicePlanLibraryPicker.test.tsx src/pages/Services/ServicePlanContentPanel.test.tsx src/pages/SongLibrary.test.tsx src/components/FilteredItems/FilteredItems.test.tsx` — 8 suites, 253 tests passed. |
| Client lint and TypeScript | Passed | `npm.cmd run lint:check` and `npm.cmd run type-check` in `client/`. |
| Full repository checks | Incomplete (environment failure) | `npm.cmd run checks` reached the sequential server suite (129 files). `desktop/start returns handshake and desktop/status validates secret` failed after 634415.5144 ms: `Total timeout of API google.firestore.v1.Firestore exceeded 600000 milliseconds retrying error Error: 14 UNAVAILABLE: No connection established. Last error: Error: connect EACCES 192.178.219.95:443. Resolution note: before any response was received.` A prior attempt in this closeout log reported `ENETUNREACH`; this rerun returned `EACCES` as shown. The remaining server suite was stopped after the connection failure, so the aggregate did not reach its client steps; the requested client tests, lint, and TypeScript checks were run separately. No server files or infrastructure were changed. |
| Web, Capacitor, and Electron production builds | Passed in the Phase 1 implementation run; not repeated for this closeout | `npm.cmd run build`, `npm.cmd run build:capacitor`, and `npm.cmd run build:electron` in `client/`. Vite reported the existing `songV2Writer.ts` static/dynamic import warning and large-chunk warnings. |
| Browser responsive/interaction suite | Passed | `npm.cmd run test:e2e:song-library-responsive`; Chromium verified 320, 360, 390, 430, 768, 1024, and 1440 px, including search, details, read-only access, controller behavior, overflow, and a 44 px clear target. |
| Desktop and presentation output tests | Passed | `npm.cmd test -- --runInBand --silent src/components/DisplayWindow/__tests__ src/pages/__tests__/ProjectorFull.test.tsx src/pages/__tests__/Monitor.test.tsx src/containers/FullscreenPresentation.test.tsx src/containers/TransmitHandler/SurfacePresentationPreviews.test.tsx` — 32 suites, 385 tests passed. |
| Screenshot visual review | Passed | 320 px and 390 px compact rows wrap; 1024 px table reserves width for song names; no page-width overflow. |

### Device verification and manual follow-up

- `adb` is available, but `adb devices -l` listed no attached Android emulator/device; neither `ANDROID_HOME` nor `ANDROID_SDK_ROOT` is set. No Android device verification was possible. This Windows environment also cannot verify iOS behavior.
- Do not claim Android or iOS device verification unless the relevant device test is performed.
- Manual follow-up should verify mobile Safari, mobile Chrome, installed PWA behavior, native Android back and process recovery, and an Electron renderer at representative sizes. Confirm draft recovery after a force-close, account/church change, duplicate review, TXT import with edited metadata, and a successful create/open-details sequence.
- Verify native output-control workflows still work on an attached device and that dedicated projector/monitor/stream rendering remains unavailable in Capacitor with the updated explanation.
- These checks use synthetic browser data unless an authorized dedicated test church is explicitly configured. Do not use production data for destructive create/delete testing.

### Dependencies and release status

- The broader permissions initiative remains a dependency for any future fine-grained distinction among view, create, edit, delete, resource management, and service-plan attachment. Phase 1 reuses current `canEditSongContent` and route/session checks; it does not add a permission tier.
- Ongoing Song V2 work remains a compatibility boundary. Phase 1 adds no persisted song fields and does not modify the V2 writer, codec, or migration.
- No server API change or migration is required. A network-enabled full repository rerun remains outstanding because the Firestore-backed server test could not establish a connection. No Android device was attached, so Android device verification was not possible; iOS device verification was not available in this Windows environment. These are release verification blockers, not unresolved Phase 1 implementation findings.

### Phase 2 starting recommendations (historical)

1. Observe the Phase 1 flow on physical mobile browsers and Android/iOS before redesigning Home or navigation.
2. Research a single responsive shell that derives layout from space and destinations from existing permissions/capabilities.
3. Preserve all supported native controller, overlay, auxiliary-output, and remote-control workflows in navigation and onboarding.
4. Keep guest/sample-library messaging separate from a signed-in church library.
5. Use the validated accessibility, startup, and draft-safety patterns from this phase; avoid broad visual redesign until those interaction contracts are accepted.

## Phase 2 implementation record — December 6, 2026

### Product decisions

- The five primary destinations are **Home**, **Plans**, **Songs**, **Schedule**, and **More**. Plans opens Service Plans at `/teams-and-services/services` (the existing `/plans` alias continues to redirect); Schedule opens the signed-in user's My Schedule; Songs follows the existing Song Library route policy.
- Current Service Workspace (`/current-service`) and Current Service Viewer (`/current-service/view`) remain distinct. They appear in More when their existing capability and permission checks permit access.
- The bottom bar is shared across mobile web, installed PWA, and Capacitor layouts at widths below 1024 CSS pixels. Desktop keeps the current menus, headers, and sidebars. The responsive breakpoint, not native-platform detection, selects the layout.
- Plans is available to signed-in human sessions with service-plan view permission. Schedule is available to signed-in human sessions. Songs follows the current song-library capability and guest/workstation/human route rules. Home and More are available to guest, human, and operator workstation sessions; display sessions remain on their dedicated outputs.
- The primary bar is hidden for authentication routes, the focused Song Library creation route, modal dialogs, presentation controllers, current-service surfaces, dedicated displays, public viewers, and accountless schedule links.
- The existing Teams and Services and Church Administration mobile shortcut bars are replaced by shared primary navigation. Their nested route tabs, desktop sidebar links, URL mappings, pending-route behavior, and authorization checks remain.
- Shared navigation eligibility combines the existing session route rules, platform capabilities, permissions, and page-level visibility checks. It only controls discovery; route authorization remains authoritative.
- More uses the enabled controller and display registries for custom/auxiliary profiles and output links. It also exposes Current Service Workspace/Viewer, My Teams, Resources, Credits Editor, Board moderation, Church administration, and help links only where their current checks allow access. Display output copy actions are shared with Home.
- Home request state is owned by the current account, church, role, permissions, and database. It only displays the signed-in user's next assignment (`serving[].isMe`) and opens the exact upcoming service plan. Church time zone controls date/time display.
- Song Library primary navigation and its shell clearance follow the actual details drawer state. Create success and duplicate review can open details repeatedly; closing details or dismissing a protected-draft prompt restores navigation.

### Before and after

**Before:** Common mobile workflows were entered through Home or separate feature-specific bottom bars. Home presented the same broad feature directory at phone widths as at desktop widths, and the entry page placed a long product overview before useful actions.

**After:** Ordinary phone and tablet workflows have one persistent permission-aware navigation bar. Home leads with any authorized upcoming plan, the user's next assignment, a small set of role-relevant actions, and a saved-song-draft shortcut when available. Optional service and assignment lookups load independently and are omitted when empty or unavailable. More groups secondary presentation, service, church-management, and help destinations. The entry page presents branding, Sign in, and Explore the demo before its longer overview.

### Shared behavior and boundaries

- Responsive layout follows viewport width across browser, PWA, and native sessions. Shared shell clearance is reserved only where the fixed bar is visible. It does not change controller, display, synchronization, storage, or authorization architecture.
- The established WorshipSync colors, typography, component library, minimum 44-pixel navigation targets, focus rings, and safe-area insets remain in use. Bottom navigation is suppressed while modal dialogs are active and on dedicated or focused routes.
- Desktop Home keeps the existing feature directory and the desktop shell keeps its existing navigation. Controller, overlay, auxiliary, projector, monitor, stream, public-viewer, and accountless-schedule surfaces retain their specialized layouts.
- Optional Home data is requested only for signed-in human users who can view service plans or their own schedule. Neither query blocks the Home shell, and the assignment result remains self-scoped through the existing endpoint.
- The Phase 1 asynchronous service-plan attachment scope check remains covered by its targeted regression tests.

### Verification record

**Passing checks**

- Final focused Jest run: 13 suites and 174 tests passed across More, Home/dashboard ownership, output links/copy, Song Library drawer state, service-plan deep links, primary navigation eligibility, shells, account preferences, and LRCLIB.
- TypeScript (`npm run type-check`), ESLint (`npm run lint:check`), and the web production build (`npm run build`) passed. Vite reports the existing mixed static/dynamic `songV2Writer` import and chunks larger than 500 KB.
- Responsive browser suites passed for Home/More/onboarding, account navigation, Teams/Services/Forms/equipment, and Song Library. Covered 320px phones, short and landscape Home, tablets, and desktop widths through 1440px. Home E2E verified the exact upcoming-plan route state, enabled custom/aux profiles, current-service routes, My Teams, Resources, Credits Editor, Board moderation, Church administration, help links, and a successful browser-source copy.
- Rendered screenshots were visually inspected for Home at 320/390/1440px, More at the top and display-output section, and Song Library at 390/1024px. Screenshots use synthetic fixture data. Representative files: `client/node_modules/.cache/phase2-responsive-screenshots/home-320x844.png`, `home-390x844.png`, `home-1440x900.png`, `home-guest-390x844.png`, `home-volunteer-390x844.png`, `home-short-390x500.png`, `home-landscape-844x390.png`, `more-390x844.png`, `more-390x844-bottom.png`, `entry-390x844.png`, `sign-in-390x844.png`, `client/node_modules/.cache/song-library-responsive-screenshots/song-library-390.png`, and `song-library-1024.png`.

**Broader verification and remaining limits**

- A full client Jest scan and aggregate server/repository checks were not run for this closeout. The LRCLIB suite passed 14/14. The mobile PoC's own `npm test` command passed 16/16 under Node's test runner, and the root Jest config correctly excludes `client/mobile-poc`; Jest discovery does not treat its `node:test` files as Jest suites.
- No server code changed. The known Firestore connectivity check was not repeated for this client-only closeout.
- Web browser tests and Capacitor/Electron builds are not physical device tests. Android and iOS safe areas, keyboard behavior, native back, PWA standalone behavior, and lifecycle behavior still need device review.
- No before/after startup or interaction benchmark was available. Home's optional plan and assignment requests remain permission-scoped, self-scoped where applicable, and independent of the initial Home render.
- No Phase 2-specific release blocker was found in the targeted checks. Native device review and a passing full repository/server run remain release sign-off items.

## Phase 2 Home dashboard refinement - December 14, 2026

### Product behavior

- Compact Home keeps the shared AppToolbar and bottom navigation, and switches by available width below 1024 CSS pixels. The existing desktop Home directory is retained. Human users see their first name when available and the church name once; guests keep a demo greeting and workstations keep their shared-session greeting.
- The dashboard reads scheduled service definitions from the already initialized, authorized client state and uses the church time zone. Combined occurrences stay combined. The separately loaded service-plan summaries are matched with stable plan/service/date identities. A scheduled service without a plan has no Open plan action; an available plan opens its exact key. Current-service runtime snapshots must explicitly identify `manual` or `anchored` live state before Home labels a service in progress.
- Personal assignments remain sourced from `getMyTeamAssignments`, which is self-scoped. Declined primary slots are excluded, accepted and pending primary responses are shown when present, and shadow assignments remain visible as shadows. Multiple current-user positions are preserved. Occurrence identity and date determine whether assignment information joins the service card; a different next assignment remains separate. Assignment actions target the existing My Schedule occurrence workflow.
- Needs attention only appears for pending primary responses, an unfinished local song draft, or owner-scoped recoverable existing-song/autosave changes. Recovery discovery reads the existing dedicated local recovery stores and does not scan the church Song Library. Each action continues through the existing scheduling or song editing flow.
- Quick access is built from the shared navigation eligibility, page appearance, controller profile, and More catalog. Authenticated human defaults use this order, filtered to eligible destinations: Current Service Workspace, Current Service Viewer, Resources, Teams and Services, Administration, My Schedule. Unavailable entries are skipped without substituting other tools. Guest/demo defaults remain eligible sample workflows; workstation defaults remain enabled controllers in configured order. Users can select other eligible shortcuts.
- The customization dialog supports selecting, removing, keyboard/pointer reordering, restoring defaults, and saving up to eight destinations. Cancel does not write. An intentionally empty selection is stored distinctly from an uninitialized preference. Hidden destinations remain stored through ordinary edits during temporary permission or registry changes and are filtered by current eligibility; explicitly restoring recommended defaults replaces hidden destinations.
- Shortcut preferences are versioned local storage scoped to church plus account, workstation host, or separate demo owner. They remain on that browser/app installation and do not sync across devices. No broad preference synchronization system was added.

### Verification and evidence

- Focused Jest passed **11 suites and 169 tests** across Home, More, navigation eligibility, shortcut catalog/preferences, service occurrence and response selection, Song Library recovery routing, and My Schedule assignment routing. This includes scheduled services with/without plans, combined services, active runtime versus schedule-only snapshots, declined/pending/accepted/shadow positions, loading and offline states, pending task navigation, draft recovery, empty shortcuts, account ownership, and cancel/save behavior.
- `npm run type-check`, `npm run lint:check`, and `git diff --check` passed. `npm run test:e2e:home-launcher` passed responsive navigation and Home checks: primary navigation at 320, 360, 390, 430, and 768 CSS pixels; the preserved desktop directory at 1024 and 1440; the combined pending-assignment card and exact plan link; customization by keyboard reorder, adding eligible primary destinations, reload persistence, and restoring defaults; and guest/volunteer navigation access. At 390x500, an eight-shortcut Home scrolled its final row fully above the fixed navigation.
- Home and the customization dialog were visually inspected at 320, 360, 390, 430, and 768 CSS pixels; the preserved desktop directory was inspected at 1024 and 1440 pixels. Synthetic-fixture screenshots are in `client/node_modules/.cache/home-dashboard-responsive-screenshots/` (`home-320x844.png`, `home-360x844.png`, `home-390x844.png`, `home-430x844.png`, `home-768x844.png`, `home-customize-390x844.png`, `home-shortcut-overflow-390x500.png`, `home-1024x900.png`, and `home-1440x900.png`). Guest and volunteer Home captures are also available as `home-guest-390x844.png` and `home-volunteer-390x844.png`.
- Remaining implementation limitation: shortcut choices are local to the current device/browser because the existing account preference APIs do not support this narrowly scoped setting. Native physical-device rendering was not part of this browser verification.

## Phase 3 implementation record — December 6, 2026

### Product decisions

- Standalone mobile song rows prioritize the title and artist/version, wrap long titles, and expose key and arrangement count when present. The song-content button opens details; the independent trailing menu keeps its own actions. Desktop retains its sortable table, audit columns, bulk selection, and administrative actions.
- Standalone song details open on **Lyrics** and organize the current renderer into **Lyrics**, **Resources**, and **Details**. Existing arrangement rendering, resource playback/links, and edit permissions remain authoritative.
- Song-to-plan attachment is available from a song's row menu and details, gated by service-plan edit permission independently of song edit permission. The user chooses a saved service plan and section. The default **Service** section is created only when the user selected a plan that was initially empty; if the destination changes, the user must choose a current section. The song is added as a new item and nothing is sent live or inserted into a controller outline.
- Attachment reads the current plan and saves with its existing revision. One conflict retry rebases the addition on the latest plan, retaining unrelated edits. Stable section/item/reference/save-operation IDs and a narrowly scoped local recovery record let reload, closure, and uncertain response recovery check whether this same occurrence committed before retrying. The current plan-reference model records the song ID, name, and optional key, but no arrangement; the flow does not imply an arrangement was saved.
- Creation keeps the established reviewed form, TXT parser, draft recovery, duplicate review, and metadata persistence. **Enter or paste lyrics**, **Find lyrics online**, and **Import TXT file** are immediately visible at the top of the standalone create screen and converge on the reviewed form. The full mobile lyrics editor remains Phase 4 work.

### Before and after

**Before:** Standalone browsing shared more of the controller library's dense row treatment; a long title could compete with row actions, artist information was less prominent on compact rows, and song details presented resources, metadata, and lyrics together. Adding an existing song to a plan required leaving the standalone library for a different workflow.

**After:** The standalone library has compact, tappable song-content rows with readable secondary information, a clear action menu, and a focused details view with Lyrics, Resources, and Details. Authorized users can select a plan and section directly from the library, then receive confirmation with the destination and an option to open that plan. Search ranking and creation/import safety remain the existing shared behavior.

**Behavior intentionally unchanged:** Local search ranking and offline behavior, external lyrics provider and attribution, duplicate rules, song document schema, reviewed metadata/provenance, draft recovery, edit/resource permissions, existing service-plan API and authorization, live presentation, controller outline insertion, and desktop table/bulk-selection workflows. No server code or migration changed.

### Shared behavior and boundaries

- The standalone library composes the existing `Songs`, `ItemLibrary`, `FilteredItems`, `CreateItem`, details drawer, song/arrangement renderer, resource controls, and service-plan API. The add action is opt-in and only passed by the standalone library; controller-specific **Add to outline** remains independent.
- Responsive layout uses the shared shell and width behavior across browser and app builds. Details and the attachment dialog suppress primary navigation while focused and restore it after all focused surfaces close. Opening attachment from details keeps the details drawer beneath it; Escape closes the top surface first and restores focus to the originating details action. Desktop keeps its existing shell and table layout.
- Service-plan authorization remains enforced by the existing server endpoint. The client checks the current service permission and church/account/session, route, song, and operation scope before exposing or completing the operation; a scope transition suppresses stale UI results and obsolete reads cannot start a write. Plan references use existing fields only.
- Online results stay within the established lyrics review/import flow. Manual creation, duplicate decisions, and TXT review retain the existing create flow and scoped recovery semantics.

### December 6 closeout findings and corrections

- **Retry control did not retry.** The plan-list error action only reset loading/selection state. Initial load and retry now use the same guarded request path, show pending feedback, prevent duplicate list requests, and recover from offline and temporary failure states.
- **Empty-plan retry identity could change.** The dialog generated a Service section ID for an empty plan but compared it with the still-empty selected section, minting a new operation on retry. The destination is now represented as either a selected existing section or a knowingly selected initially empty plan, and the generated section ID is committed to the active intent.
- **Deleted sections could be recreated or redirected.** Attachment used the latest plan's emptiness as permission to create Service. It now checks the original destination kind and ID. Deleted sections require a current section selection; an initially empty plan that gained sections also requires selection. Revision conflict recovery retains unrelated concurrent plan edits.
- **Recovery did not survive dialog lifetime or a plan disappearing from the picker.** Intent state previously lived only in component memory, and recovery searched only currently listed plans. A minimal local record now stores stable IDs and owner/destination identity, not song content. It is scoped to church, account/session, plan, destination, and song; reopened workflows find the original plan key even when it is no longer listed, report that it is unavailable, and wait for a deliberate new selection. An explicit destination change is a new intent, and song-ID-only duplicate blocking is not introduced.
- **Pending callbacks had incomplete ownership.** Guards now include the originating dialog session, account/church/database/session and permission scope, selected song, route/location, and mounted lifecycle. Synchronous save locking prevents repeated activation. Submitted saves retain durable recovery if the view retires; stale callbacks cannot show another song's confirmation, alter a newer selection, or navigate.
- **Destination confirmation was incomplete.** Success names the service, date, and section and the open action retains the exact church and plan key. Staying in the library leaves its search and details state intact; the message still makes clear that nothing was sent live.
- **Creation methods were not immediately discoverable.** The standalone creator now presents three entry actions before the existing reviewed form, keeps typed work when switching methods, and retains preview, TXT review, duplicate review, and explicit replacement confirmation.
- **Nested overlay check found the navigation bar remained visually behind the modal.** Row-menu and details flows use the existing Radix overlay owners and portals. Song Library now hides primary navigation while plan selection is open while retaining its reserved bottom spacing. Browser verification confirms top-dialog Escape, focus restoration, a second Escape for the details drawer, and navigation restoration.

No Phase 4 work, song schema change, migration, general mutation subsystem, or unrelated service-plan feature was introduced. The existing controller **Add to outline** path and current plan payload contract remain intact. No closeout finding was left unreproduced in the targeted workflow; nested overlay stacking and focus restoration worked with the existing shared primitives.

### Verification record

**Passing checks**

- Closeout-focused client Jest command: `npm.cmd test --prefix client -- --runInBand --silent src/components/FilteredItems/FilteredItems.test.tsx src/components/SongSections/ViewSongSectionsDrawer.test.tsx src/containers/CreateItem/CreateItem.test.tsx src/pages/SongLibrary.test.tsx src/pages/Services/AddSongToServicePlanDialog.test.tsx src/pages/Services/servicePlanSongQuickAttach.test.ts` — 6 suites, 159 tests passed.
- Focused server integration check: `node --import tsx --test --test-name-pattern="service plan endpoints: create, read, update, delete, permission gating, and SSE" server/teamsApi.test.js` — 1 test passed. It exercised the existing authenticated plan endpoint and revision behavior. No server source changed.
- `npm.cmd run type-check --prefix client` and `npm.cmd run lint:check --prefix client` passed for the closeout. The earlier Phase 3 production, Capacitor, and Electron builds remain recorded above; they were not rerun for this closeout.
- Closeout browser command: `npm.cmd run test:e2e:song-library-responsive --prefix client` passed in headless Chromium. It uses the actual library, details drawer, creation form, and attachment dialog with fixture Redux/context state and mocked service-plan/LRCLIB requests. It covered 320, 360, 390, 430, 768, 1024, and 1440px, plus 844×390 landscape and a 390×500 creation viewport. It exercised retry after an HTTP list failure, section selection/save, attachment above the open details drawer, Escape/focus restoration/two-stage dismissal, primary-navigation suppression/restoration, creation entry actions, local/online search, TXT and duplicate review, draft restoration, read-only access, and controller-library behavior.
- A synthetic library with 2,008 songs rendered in about 480ms and searching the last synthetic title took about 447ms in this headless browser run. This is a fixture timing, not a device or production-data benchmark.
- Screenshots use synthetic data and are stored under `client/node_modules/.cache/song-library-responsive-screenshots/`. The final visual review inspected the populated mobile and desktop libraries, wrapped titles, title/artist and lyric search, empty/no-results states, bulk mode, details lyrics/resources/metadata and alternate arrangement, attachment selection, online lyrics preview, TXT review, duplicates, resumed draft, read-only mode, landscape, and reduced-height creation. Examples: `song-library-390.png`, `song-library-1440.png`, `song-library-title-search-390.png`, `song-library-artist-search-390.png`, `song-library-lyrics-search-390.png`, `song-library-empty-390.png`, `song-library-no-results-390.png`, `song-library-bulk-selection-390.png`, `song-library-details-lyrics-390.png`, `song-library-details-resources-390.png`, `song-library-details-metadata-390.png`, `song-library-details-acoustic-390.png`, `song-library-add-to-plan-390.png`, `song-library-create-online-results-390.png`, `song-library-create-online-preview-390.png`, `song-library-create-txt-review-390.png`, `song-library-create-duplicate-review-390.png`, `song-library-create-resumed-draft-390.png`, `song-library-read-only-390.png`, `song-library-landscape-844x390.png`, and `song-library-create-short-390x500.png`.
- Closeout visual review also inspected the creation entry actions and selected-plan modal at phone, tablet, and desktop widths, the failed list-retry state, and the modal layered above song details: `song-library-create-manual-390.png`, `song-library-create-manual-768.png`, `song-library-create-manual-1280.png`, `song-library-plan-retry-390.png`, `song-library-add-to-plan-390.png`, `song-library-add-to-plan-768.png`, `song-library-add-to-plan-1280.png`, `song-library-details-add-to-plan-390.png`, `song-library-details-add-to-plan-768.png`, and `song-library-details-add-to-plan-1280.png`.

**Stateful mutation review**

| Invariant | Adversarial sequence | Evidence | Result |
| --- | --- | --- | --- |
| Concurrent plan edits survive | Another editor adds a section after the initial read; the old revision conflicts; the new section remains after rebase and save. | `attachSongToServicePlan`; `servicePlanSongQuickAttach.test.ts` â€” “rebases once after a revision conflict...” | Pass |
| A lost response does not duplicate an item | The save commits and its response is lost; the latest plan contains the same reference ID, so retry resolves to that saved occurrence. | `attachSongToServicePlan`; `servicePlanSongQuickAttach.test.ts` â€” “recognizes the same occurrence after a lost save response” | Pass |
| A pre-commit retry keeps the intended occurrence | Save fails without a commit; retry submits the same item ID, reference ID, and operation ID. | `servicePlanSongQuickAttach.test.ts` â€” “reuses the same occurrence IDs...” | Pass |
| Repeated activation is blocked while pending | Hold the save open; a second click cannot issue another mutation; pending feedback remains visible. | `AddSongToServicePlanDialog.test.tsx` â€” “shows progress and blocks a second attachment...” | Pass |
| Church changes suppress stale results | Change church during plan load and during a pending save; old results are ignored and no prior-church success is shown. | `servicePlanSongQuickAttach.test.ts` â€” owner change before save; `AddSongToServicePlanDialog.test.tsx` â€” stale list and pending-save transitions | Pass |
| List retry covers failure and offline recovery | Fail the opening request or open offline; retry calls the service again, shows pending feedback, and returns eligible plans. | `AddSongToServicePlanDialog.test.tsx` — failed-list retry and offline retry cases | Pass |
| Empty-plan retry keeps operation identity | Commit then lose the response, or return a definite pre-commit error; the retried operation reuses its IDs and produces one reference after a committed save. | `AddSongToServicePlanDialog.test.tsx` and `servicePlanSongQuickAttach.test.ts` — stable occurrence IDs | Pass |
| Destination changes require a new choice | Remove the selected section with and without other sections; add sections to a previously empty plan; preserve unrelated changes and never recreate or redirect the old target. | `servicePlanSongQuickAttach.test.ts` — deleted target cases, initially empty destination, and revision rebase | Pass |
| Recovery survives interrupted workflows | Reload the selected plan, close/reopen the same account workflow, and reconcile an uncertain reference before another write; preserve a still-valid section selection. | `AddSongToServicePlanDialog.test.tsx` — reload, same-account reopen, and stable section cases | Pass |
| Missing original plan requires deliberate retargeting | Reopen an uncertain attachment whose original plan is no longer listed; check its original plan key, explain it is unavailable, and wait for an explicit replacement-plan selection. | `AddSongToServicePlanDialog.test.tsx` — original plan no longer listed | Pass |
| Retired workflows cannot start stale writes | Navigate away or change account, song, church, or service edit permission during pending reads; old responses cannot save or confirm. | `AddSongToServicePlanDialog.test.tsx` and utility owner-retirement test | Pass |
| Details and attachment compose as nested overlays | Open from the details drawer, verify top-surface focus, close with Escape, restore focus, close the drawer with another Escape, then restore navigation. | `test:e2e:song-library-responsive` and `song-library-details-add-to-plan-*.png` | Pass |
| Creation choices preserve the reviewed draft | Switch from manual entry to online search, keep the draft on cancel, and require confirmation before TXT/online replacement. | `CreateItem.test.tsx`; responsive screenshots | Pass |

**Unverified platform checks and release sign-off**

- The responsive suite is a browser simulation, not an installed PWA or native-device run. The Capacitor command generated production web assets and the Android build manifest; it did not install or launch an APK. The Electron command built main, preload, and renderer assets but did not launch the app runtime.
- `adb` is installed, but `adb devices -l` reported no attached emulator or device. `ANDROID_HOME` and `ANDROID_SDK_ROOT` are unset. This Windows environment cannot run iOS device verification. Android and iOS native safe areas, keyboard resizing, back navigation, process restoration, and installed-app behavior remain release sign-off checks. PWA standalone behavior and a launched Electron renderer also remain unverified.
- The complete client and server suites were not run; only the listed focused tests were run. The network-dependent Firestore suite was not needed for this client-only change and was not repeated.

### Changed files

- `client/src/components/FilteredItems/FilteredItem.tsx`, `FilteredItems.tsx`, `HighlightWords.tsx`, and the corresponding tests — responsive row content and a separate plan action.
- `client/src/components/SongSections/ViewSongSectionsDrawer.tsx` and its tests — standalone details tabs and a permission-independent plan action.
- `client/src/pages/SongLibrary.tsx` — standalone modal, owner-aware confirmation, and plan destination navigation.
- `client/src/pages/Services/AddSongToServicePlanDialog.tsx`, `servicePlanSongQuickAttach.ts`, and tests — plan selection, revision-safe attachment, retry, and confirmation.
- `client/src/containers/ItemLibrary/ItemLibrary.tsx`, `client/src/containers/Songs/Songs.tsx`, `client/src/containers/CreateItem/CreateItem.tsx`, `SongTxtImport.tsx`, and related tests — shared opt-in wiring and creation/import wording.
- `client/e2e/song-library-responsive-fixture.tsx` and `song-library-responsive.mjs` — browser coverage, timing, and screenshot artifacts.
- `docs/features/song-library-ux.md`, `docs/features/README.md`, `release-notes/2026-12-03-dedicated-song-library.json`, and this roadmap — product contract, release summary, and phase record.

- `client/src/pages/Services/servicePlanSongAttachmentRecovery.ts` — narrowly scoped persisted recovery identity for an interrupted attachment.
- Closeout also updated `client/src/pages/SongLibrary.tsx`, `client/src/containers/CreateItem/CreateItem.test.tsx`, responsive fixture/script coverage, the Song Library feature contract, this roadmap, and the existing Song Library release note.

### Phase 4 starting recommendations (historical)

1. Redesign the lyrics and arrangement editors for mobile while retaining their current persistence, recovery, conflict, and permission guarantees.
2. Make local-save and remote-sync status understandable without suggesting that a locally recovered draft is already saved to the church library.
3. Use the current device sign-off items as a validation baseline; keep favorites, recents, advanced organization, rehearsal mode, and advanced audio out of Phase 4 unless explicitly approved.

## Phase 4 implementation record - December 7, 2026

### Product decisions

- Phone and narrow-tablet editing uses three shared-state areas: **Lyrics**, **Order**, and **Preview**. At widths below 1024px the editor presents one focused area at a time; at 1024px and wider the existing multi-panel desktop workflow remains.
- The mobile header keeps song title, arrangement selection, save action, and current save state visible. Section formatting, section import, and arrangement management stay available through secondary actions. The existing section and slide-formatting components remain in use.
- An arrangement being edited is separate from the song's persisted default. The selected/default arrangement is saved through the existing `selectedArrangement` field; no new arrangement schema was added. Stable arrangement IDs are retained for rename, duplicate, delete, switch, and recovery.
- Song order contains individual occurrences. Repeating or removing one occurrence never deletes the underlying lyric section. Accessible Move up and Move down actions supplement drag-and-drop; touch scrolling remains available from the row surface.
- The preview renders the current edited section with the existing `DisplayWindow` renderer. It is labeled as preview-only, does not initialize the live presentation workflow, and strips slide background/media ownership from this preview surface.
- Existing-song edit recovery is a separate local IndexedDB record scoped to logical database, church, account, song, operation, and baseline revision. It stores the local editing snapshot and any acknowledged Song V2 write progress. Recovery is offered for explicit review; it is not silently applied over a changed saved version and is not reported as a saved library song.
- A completed existing-song mutation is reported as **Saved on this device** after the current local persistence callback returns its saved item. The editor does not claim per-song remote synchronization without an acknowledgement for that revision. It uses the existing workspace connection state for retrying/failed sync context and keeps the local-save label distinct.
- While a save is pending, the editor prevents another submission and freezes the form to the snapshot being saved. Failed saves retain the draft. Song V2 partial durable writes keep their acknowledged step list and retry through the existing writer; retry does not resubmit already acknowledged side effects.
- A 409 or Song V2 transition conflict keeps the local draft and offers explicit review of the saved song. Loading that saved version requires a confirmed local recovery copy first; the prior draft stays available under its own recovery identity.
- Controller editing still saves through its existing presentation-item flow. Library editing does not replace the active controller item, current slide, projector, monitor, stream, or auxiliary output. No service-plan or song document schema change was introduced.

### Before and after

**Before:** The phone experience compressed the desktop editor's lyrics grid, arrangements, and song order into one screen. Save feedback and protection for edits to an existing library song were limited, and drag-and-drop was the main way to reorder occurrences.

**After:** Mobile editors can focus on the actual lyrics, performance sequence, or preview while the title, arrangement, and save state remain discoverable. Section tools and arrangement management are secondary surfaces sized for phone widths. A local recovery copy is distinguished from a church-library save, and workspace sync reconnecting is shown separately from the current song's local-save result.

### Shared behavior and boundaries

- The same lazy `LyricsEditor` and `LyricsEditorPanel` serve the library, service-plan song details, and controller contexts. Responsive layout follows available width; it does not mount a second editor or a second save/sync engine.
- Editor dismissal, browser history, native back callbacks, page backgrounding, and reload protection retain meaningful edits. Local recovery writes use revision checks so another window's newer recovery cannot be silently replaced or cleared.
- Existing-song saves recheck the active database and content owner before accepting the saved item. A stale callback cannot acknowledge a different song or owner. The existing local persistence and Song V2 conflict rules remain authoritative.
- The browser fixture uses the real editing components and real `DisplayWindow` preview with local synthetic songs. It does not certify native keyboard, safe-area, process-restoration, Capacitor or Electron runtime behavior.

### Verification record

The Phase 3 targeted recovery checks were rerun: empty visible-plan lists still search the original recovery target and explain when it is no longer available; concurrent attachment recovery writes/deletes preserve other unresolved operation IDs and repeated attachments. Focused Phase 3 attachment Jest coverage passed alongside the Phase 4 editor and Song V2 suites.

The responsive browser suite covers 320, 360, 390, 430, 768, 1024, and 1440px; 844x390 landscape; and a 390x500 keyboard-reduced viewport. It drives the real mobile editor, repeated Chorus order, accessible reordering, occurrence-only removal, arrangement rename/default/create/switch/save (including an arrangement without existing slides), import surface, preview-only label, local recovery and restore, pending/successful saves, offline local save with workspace reconnecting, local persistence failure, and revision-conflict review. Representative editor artifacts are in `client/node_modules/.cache/song-library-responsive-screenshots/`: `song-editor-lyrics-390.png`, `song-editor-keyboard-visible-390x500.png`, `song-editor-order-repeated-chorus-390.png`, `song-editor-order-reordered-390.png`, `song-editor-arrangements-390.png`, `song-editor-arrangement-default-390.png`, `song-editor-preview-390.png`, `song-editor-import-sections-390.png`, `song-editor-unsaved-confirmation-390.png`, `song-editor-recovery-picker-390.png`, `song-editor-recovery-save-result-390.png`, `song-editor-saving-390.png`, `song-editor-saved-local-390.png`, `song-editor-offline-local-save-390.png`, `song-editor-save-failure-390.png`, and `song-editor-conflict-review-390.png`.

The browser fixture reports editor-open, keystroke-to-state, arrangement-switch, and preview-ready timings. These are headless Chromium fixture timings, not device benchmarks. The passing run reported editor open at 397ms, typing state at 46ms, arrangement switch at 302ms, and preview ready at 79ms. The synthetic 2,008-song library rendered in 354ms and searching the last title took 436ms. These results are for the local fixture, not device or production data.

### Final implementation verification - December 7, 2026

- The focused client Jest run passed **13 suites and 185 tests**, covering song formatting, edit recovery/save retries, Song V2 writes, the responsive editor, preview rendering, and the Phase 3 attachment recovery follow-up.
- `npm.cmd run type-check --prefix client` and `npm.cmd run lint:check --prefix client` passed with no diagnostics.
- `npm.cmd run test:e2e:song-library-responsive --prefix client` passed in headless Chromium. The fixture verifies modal stacking above the editor and saves a newly created arrangement whose slide layout starts empty.
- `npm.cmd run build --prefix client` passed and generated the production client and service worker. Vite reported dynamic-import and large-chunk warnings; no build errors occurred.
- Screenshot review covered mobile lyrics, order, preview, arrangement manager/default, import, saved and saving states, offline local save, failed local save, recovery picker, and conflict review, plus desktop and landscape layouts. Images use synthetic data and are stored under `client/node_modules/.cache/song-library-responsive-screenshots/`.
- These checks do not certify installed PWA behavior, iOS/Android keyboard and safe-area behavior, native back/process restoration, or a launched Electron runtime. Those platform checks remain open for Phase 5 sign-off.

### Phase 4 closeout hardening - December 7, 2026

This follow-up audited the existing editor, recovery, navigation, Song V2 retry, attachment checkpoint, shared-modal, and arrangement-fallback paths. It preserves the Phase 4 Lyrics, Order, and Preview UX and does not begin Phase 5.

| Finding | Root cause | Correction and evidence | Status |
| --- | --- | --- | --- |
| Same song ID could keep an editor mounted across account, church, or database replacement. | Editor identity followed the song ID while its captured owner could be replaced during the open session. | Capture the original owner for the editing session and recovery key. A retired editor becomes read-only, keeps the draft with its original owner, and cannot hydrate or save under the new owner. Tests cover account/church replacement with the same song ID in different databases and temporary unavailability. | Confirmed and corrected |
| Recovery writes could race explicit discard, successful save, or newer edits. | Per-session mutable revision state and background writes were not fenced against terminal actions or snapshot-specific acknowledgements. | Serialize writes, track revisions by recovery ID, fence terminal actions, drain before exact-revision cleanup, and ignore stale acknowledgements for the newer draft. Delayed-write tests cover discard, successful save, and a second edit while the first acknowledgement is pending; restart coverage reopens the persisted record under the same owner. | Confirmed and corrected |
| Back handlers could reach close confirmation during a submitted song save. | The shared close path did not synchronously reject every browser/native dismissal while a save or recovery action was in flight. | Add a synchronous save/action guard to close routes, block duplicate Save activation, retain pending-save feedback, and dismiss nested overlays first. Tests dispatch browser history and native Android back while a save is pending. | Confirmed and corrected |
| A Song V2 partial-write record could outlive the edit intent that created it. | Retry progress identified the write sequence but did not bind it to the exact owner, baseline, and edited snapshot. | Persist and check the baseline and intent signatures, bind the in-memory retry to database and owner, and route a mismatch into conflict review. Existing acknowledged writer steps remain the only steps retried. No song schema changed. | Confirmed and corrected |
| Attachment ownership could retire while `beforeSave` awaited recovery persistence. | Owner validation occurred before the awaited checkpoint, leaving a gap before `saveServicePlan`. | Recheck the originating operation immediately after the checkpoint and before every save, including the checkpoint after conflict rebase. Tests retire account, church, permission, route, and dialog sessions during the wait. | Confirmed and corrected |
| App dialogs could appear above unrelated floating windows. | The default app Modal layer was higher than the floating-window dock, even when the dialog did not belong to that window. | Put ordinary app dialogs below floating windows and route editor/floating-window dialogs through their owning portal host. Shared Modal tests cover page versus floating-window ordering and nested behavior; responsive browser verification covers editor stacking and focus return. | Confirmed and corrected |
| No existing slide layout could leave a new arrangement without generated slides. | A newly created arrangement had no source slide template. | Retain the existing valid-layout path and generate the established title/body/blank fallback only when no template exists. `overflow.test.ts` and responsive browser verification cover the fallback. Existing `DisplayWindow` rendering paths are covered by `DisplayWindow.corePaths.test.tsx`; no presentation output is mutated. | Verified |

The audit did not find a new issue in IndexedDB's transactional recovery revision comparison, explicit conflict review, local-save versus workspace-sync messaging, or existing arrangement formatting. Focused tests exercise these paths; no network-dependent Firestore suite was repeated.

#### Historical Phase 4 cross-platform attachment lock dependency

Service-plan attachment recovery uses `navigator.locks` and fails closed if Web Locks are unavailable. The API also requires a secure context. Current browser releases support it, but the minimum runtimes allowed by the project do not guarantee it everywhere: Capacitor 8 supports iOS 15 and later while Web Locks support begins at Safari/iOS 15.4; the Capacitor Android guide allows a system WebView based on Chrome 60 while Web Locks begins at Chrome 69. Electron 41 bundles Chromium 146, but Electron 41 reached end of support on August 24, 2026. Sources: [Web Locks API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API), [MDN browser compatibility data](https://github.com/mdn/browser-compat-data/blob/main/api/LockManager.json), [Capacitor 8 support policy](https://capacitorjs.com/docs/v8/main/reference/support-policy), [Capacitor Android support](https://capacitorjs.com/docs/v8/android), and [Electron release schedule](https://releases.electronjs.org/schedule).

At the Phase 4 closeout, no installed PWA, native WebView, or launched Electron runtime was available for capability probing. Phase 5 resolves this dependency by moving attachment recovery coordination to transaction-safe IndexedDB and migrating the existing localStorage formats. This historical section records the reason for the change; the Phase 5 section below is the current contract. There is no localStorage lock fallback.

#### Final closeout verification

The final closeout verification on `in-progress-2` completed as follows:

- The focused client Jest run passed **16 suites and 297 tests**. It covers LyricsEditor ownership and lifecycle transitions, parent-driven dismissal with and without pending saves, recovery restart and delayed terminal writes, Song V2 recovery, service-plan attachment checkpoint retirement, ServicePlanSongDetailsPanel, ViewSongSectionsDrawer, shared Modal/FloatingWindow/Select behavior, overflow fallback, and DisplayWindow preview/core paths.
- A separate focused `controllerInfo.test.tsx` case passed for stable content-owner identity when the same account/church database is closed and reopened.
- `npm.cmd run type-check --prefix client` passed with no diagnostics.
- `npm.cmd run build:strict --prefix client` passed. This runs `lint:check` with zero warnings before creating the production web and service-worker assets.
- `npm.cmd run test:e2e:song-library-responsive --prefix client` passed in headless Chromium at 320, 360, 390, 430, 768, 1024, and 1440px, plus landscape and keyboard-reduced viewports. The browser assertion now checks the editor-owned overlay host's stacking context rather than comparing a nested dialog's child z-index to the editor surface. The suite covers close-confirmation stacking, recovery save/restore, save results, arrangement fallback, and responsive presentation. Its final fixture timings were editor open 379ms, typing state 40ms, arrangement switch 329ms, preview ready 97ms; the synthetic 2,008-song library rendered in 554ms and its last-title search took 462ms. These are fixture timings, not device benchmarks.
- `npm.cmd run build:capacitor --prefix client` passed and wrote `dist-capacitor/android-build-manifest.json`.
- `npm.cmd run build:electron --prefix client` passed for main, preload, and renderer assets.
- Screenshot review inspected `client/node_modules/.cache/song-library-responsive-screenshots/song-editor-unsaved-confirmation-390.png`; the editor-owned confirmation visibly covers the editor. The browser suite also saved the remaining mobile, desktop, landscape, recovery, and save-state artifacts in that directory.
- The production builds report the existing Song V2 static/dynamic import warning and large-chunk warnings. They completed without build errors.
- No separate Song V2 development-branch dependency was identified in the repository's local or remote refs. `songV2Writer.ts` and its tests are present on `in-progress-2`; persisted retry data is bound to the exact owner, baseline, and edit intent without changing song documents.
- The existing unreleased dedicated Song Library release note was not changed: this closeout hardens reliability in the same product story and does not add or expand user-facing scope.

At the Phase 4 closeout, `adb devices -l` reported no attached device/emulator and the Android SDK was not found through the usual environment variables. A later Phase 5 discovery found the per-user Android SDK, API 37 emulator image, and AVD; the native run and current verification limits are recorded below. This dated Phase 4 statement remains historical and is not a Phase 5 runtime result.

### Changed files

- `client/src/containers/ItemEditor/LyricsEditor.tsx`, `LyricsEditorPanel.tsx`, `LyricsEditorLoadingSkeleton.tsx`, `LyrcisBox.tsx`, `LyricSectionTools.tsx`, `Arrangement.tsx`, `SongSection.tsx`, `SongSections.tsx`, and `SectionPreview.tsx` - shared mobile editing, order, preview, arrangement, and pending-save UI.
- `client/src/utils/songLibraryEditRecovery.ts`, `songLibraryEditSave.ts`, `songV2Writer.ts`, and `overflow.ts` - scoped edit recovery, exact partial Song V2 retry progress, and slide-template fallback for a newly created arrangement.
- `client/src/components/Modal/Modal.tsx` - keeps modal panels and backdrops above the editor when Radix portals them alongside the editor surface.
- `client/src/containers/ItemEditor/__tests__/LyricsEditor.test.tsx` and `LyricsEditor.v2Hydration.test.tsx` - owner transitions, queued recovery races, stale acknowledgements, save dismissal, and parent-controlled dismissal coverage.
- `client/src/pages/Services/ServicePlanSongDetailsPanel.tsx`, `servicePlanSongQuickAttach.ts`, and their focused tests - current-owner save checks and post-checkpoint attachment retirement.
- `client/src/components/Modal/Modal.test.tsx`, `client/e2e/song-library-responsive.mjs`, and focused Select/FloatingWindow/DisplayWindow/overflow tests - overlay ownership and presentation regression coverage.
- `docs/features/song-library-ux.md` and this roadmap - Phase 4 closeout requirements, results, and platform dependency.
- `client/src/components/SongSections/ViewSongSectionsDrawer.tsx` and `client/src/pages/Services/ServicePlanSongDetailsPanel.tsx` - library editor save ownership and current database checks.
- `client/src/pages/Services/servicePlanSongAttachmentRecovery.ts`, `servicePlanSongQuickAttach.ts`, `AddSongToServicePlanDialog.tsx`, and focused tests - Phase 3 recovery checks.
- `client/e2e/song-library-responsive-fixture.tsx`, `song-library-responsive.mjs`, focused Jest tests, the Song Library contract, and this roadmap.

## Phase 5: native integration, runtime compatibility, and platform polish

### Implementation record - December 7, 2026

#### Attachment recovery compatibility

The service-plan attachment recovery store now uses IndexedDB read/write transactions and per-operation storage revisions for cross-window compare-and-swap. It does not use `navigator.locks`. The reader recognizes the exact localStorage v1 and v2 key formats, copies each validated raw value into IndexedDB in one transaction, and removes only the same source key/value after that transaction commits. Existing operation IDs remain stable. Conflicting operations, invalid records, and values changed by an older open window remain intact for review; an unavailable IndexedDB store fails closed before mutating the service plan.

#### Native provider authentication

Capacitor Login starts the existing server-side one-time desktop-auth broker with a Capacitor client type. It saves the broker secret to native secure storage, opens the hosted Firebase web sign-in in Capacitor's native browser surface, and receives an opaque broker ID through `worshipsync://auth/callback`. Firebase owns OAuth redirect state and nonce; the native URI contains no Firebase token, OAuth token, broker secret, or session credential. The app validates the callback against its secure pending operation, handles cold and warm returns, polls on foreground, and finishes with the existing one-time exchange. Email verification remains available, with resend secrets kept in secure storage. The Web, PWA, and Electron provider paths remain unchanged.

Firebase setup requirements, OAuth handler URI format, the app-owned callback URI, and the separation between the OAuth redirect and native callback are documented in [Capacitor authentication setup](mobile-capacitor.md#google-and-microsoft-browser-handoff). No production client IDs or secrets are committed.

#### Navigation, lifecycle, and external resources

The Lyrics Editor, service-plan library picker, and item creation flow use Capacitor's back event at their existing ownership boundaries. Back dispatches a bubbling Escape event so the top Radix dialog or nested overlay gets first chance to close. The shared Modal marks Escape as consumed even when its close is blocked by a pending action, preventing a second back handler from closing a parent route. With no nested editor overlay, the editor retains its synchronous unsaved-change guard; item creation continues through its existing draft and history behavior. No global navigation manager was added.

Native foreground and online recovery continue through the app lifecycle listeners and visibility/network fallbacks. The secure pending OAuth operation is restored on cold start and checked when the app returns to the foreground. Lifecycle and back behavior have unit coverage, but process-kill recovery and native keyboard resizing were not exercised on a device.

External resource URLs opened through the shared URL helper use `@capacitor/browser` on native and retain browser/Electron behavior on their existing paths. A live external-link handoff and document-picker round trip were not exercised in the available runtime. Existing mobile bottom bars and dialog footers consume the bottom safe-area inset; the Lyrics Editor also applies top and bottom insets. The app does not globally opt into `viewport-fit=cover`, and iOS top-edge behavior still needs device review. Android system status and gesture bars remained visible in the emulator smoke run.

#### Runtime verification matrix

This matrix distinguishes generated assets, a launched runtime, and a completed user journey. The available Android emulator run was a startup smoke check only; it did not verify an authenticated workflow.

| Environment | Implementation/build | Runtime launched | Journey exercised | Result and evidence |
| --- | --- | --- | --- | --- |
| Android emulator | Production Capacitor assets synced and `assembleDebug` APK build passed. Runtime APK was debug `2.41.2` / version code `2041002`; Android 17, API 37, `sdk_gphone64_x86_64`; WebView `157.0.8103.50` | Yes, the existing debug APK was installed and launched on AVD `Medium_Phone_API_37.0`; the newly built production-assets APK was not installed | Startup and saved-session reconnect screen only; no authenticated workflow | App rendered without a crash and system bars remained visible. The reconnect screen then reported that it could not verify the device because the API/Firestore network was unavailable. Logcat showed WebView/network warnings, no app crash. Deep-link resolution selected `net.worshipsync.app/.MainActivity`. Screenshot: `client/node_modules/.cache/phase5-runtime/android-api37-reconnect.png`. `cap build android` reached Gradle but stopped at its release-signing step because no keystore credentials are configured. |
| Physical Android phone | Android debug build available | No handset attached | No | No physical phone was available. |
| Low-memory Android tablet | Android debug build available | No tablet attached | No | Low-memory lifecycle, keyboard, and memory behavior remain unverified. |
| iOS simulator | `npx cap sync ios` completed on Windows; App, Browser, and Secure Storage plugins synchronized | No; macOS/Xcode unavailable | No | Project sync passed. Capacitor warned that the `cordova-sqlite-storage` `-w` compiler flag is unsupported by SPM and ignored; an iOS compile is still required. |
| Physical iPhone or iPad | iOS project synchronized | No device available | No | Not available on this Windows host. |
| Mobile Chrome | Responsive fixture uses headless Chromium | No installed mobile browser session | Synthetic responsive UI only | The responsive suite passed at 320, 360, 390, 430, 768, 1024, and 1440 px. This is not an installed Android Chrome test. |
| Mobile Safari | Web/PWA assets generated | No iOS device available | No | Not available on this Windows host. |
| Installed Android PWA | Production web build contains the service worker and manifest | No | No | PWA install, standalone display, offline launch, and user-approved update were not exercised. |
| Installed iOS PWA | Production web/PWA assets generated | No iOS device available | No | Not available on this Windows host. |
| Desktop browser | Production web build; headless Chromium responsive fixture | Yes, in the automated fixture | Search, details, read-only mode, controller behavior, and viewport layouts | Passed the responsive suite. The synthetic 2,008-song library rendered in 415 ms and last-song search took 393 ms; these are browser-fixture timings, not device benchmarks. |
| Electron | Electron `41.2.0`; main, preload, and renderer bundles built | Launch attempted; no usable window | No | Launch stopped before renderer verification: Chromium GPU process repeatedly exited with `-1073741191` and reported `GPU process isn't usable`. `--disable-gpu` did not resolve the host failure. Packaged app startup and owner-window/display behavior remain unverified. |

The Android emulator's one idle/reconnect sample reported approximately 96,512 KB total PSS and 253,272 KB RSS. This is a single emulator snapshot, not a performance or memory benchmark. The synthetic browser results above are separate measurements.

#### Automated verification

The following checks passed:

- Focused Phase 5 client run: **5 suites, 36 tests** across shared Modal/native back handling, the service-plan picker, native Login including cold-launch restoration and callback mismatch, native back event dispatch, and Capacitor external-link routing.
- The earlier Phase 5 focused client set: **9 suites, 156 tests**, covering attachment recovery/migration, native callback parsing, secure auth storage, platform capability, hosted handoff, Login, InviteAccept, and related service-plan behavior.
- Android auth broker: **5/5** tests. Android development network safety: **5/5** tests. Capacitor Android network/security/lifecycle and build configuration: **19/19** tests. Android release tooling: **28/28** tests.
- `npm run type-check` and `npm run lint:check` passed. `npm run build:strict`, `npm run build:capacitor`, and `npm run build:electron` passed. Capacitor production assets and Android build manifest were generated; Electron main, preload, and renderer bundles were generated. `npx cap sync ios` also completed.
- The production Android assets synchronized successfully and `android/gradlew.bat assembleDebug` completed with `BUILD SUCCESSFUL`. The release-oriented `cap build android` step cannot package a signed APK until a release keystore path, password, alias, and key password are configured. No signing credentials were created or supplied.
- The Android production asset audit passed for 375 files, and the maintained native SQLite PouchDB patch check passed. The production build-config preflight stopped because `VITE_COUCHDB_AUTH_MODE` is not explicitly configured for the selected backend; the release preflight also requires live backend-mode verification.
- `npm run test:e2e:song-library-responsive` passed for 320, 360, 390, 430, 768, 1024, and 1440 px. It covered search, details, read-only access, and controller behavior using a synthetic 2,008-song library.
- `git diff --check` passed.

The default full client Jest command did not pass: it includes `mobile-poc` Jest files that fail collection (`nativePouch.test.ts` contains no Jest tests) and a `setImmediate is not defined` error in `poc.test.ts`. A second `client/src`-only Jest sweep exited nonzero without a final Jest summary; the focused suites above provide the available application-level result. A local server start could not reach Firestore from this environment (`UNAVAILABLE` / network `EACCES`), so real Firebase provider exchange and network-dependent server integration suites were not verified.

#### Remaining verification

Phase 5 implementation is in place, but platform release sign-off remains open. Verify native Google/Microsoft sign-in and email verification against the configured Firebase project; keyboard and viewport resizing; iOS safe areas; nested-overlay back, router history, and unsaved edits; process kill/restart and offline recovery; file selection and external resource handoff; installed-PWA offline/update behavior; Electron startup, external links, owner windows, tray, display output, and packaging; and real performance/memory with long multilingual songs and multiple arrangements. Repeat startup and reconnect with a reachable backend. Keep fixture timings separate from physical-device measurements.

### Phase 5A reliability closeout - December 7, 2026

#### Confirmed findings and corrections

- Jest had two `testPathIgnorePatterns` declarations, so the later one dropped the mobile proof-of-concept exclusion. The config now has one list. The application Jest discovery returns 878 paths: no `mobile-poc` or `e2e/critical` tests; the one RTDB emulator suite remains separate and skips unless its emulator is configured. The proof-of-concept's own Node test command remains independent.
- Desktop broker exchange had a read/validate/session/create/complete sequence that allowed two server instances to accept the same code before either marked it used. Exchange and browser-completion ownership now use Firestore transactions. Exchange codes are consumed when one server claims them; a short claim lease makes abandoned claims terminal, and terminal status remains queryable without keeping exchange credentials reusable.
- Completed broker status now identifies the Firebase user that completed the request. A restored local session counts as success only when its user ID matches; secure pending-request restoration also finishes before the Login route may redirect. A stale callback or completed request cannot clear a replacement request.
- Attachment migration no longer treats a timestamp as proof that two legacy records are equivalent. It compares operation intent, prior reference IDs, status, and attempted-write evidence. IndexedDB commits before cleanup, and localStorage cleanup removes only the exact captured value. A changed older-window value is retained and blocks the next mutation for review. This is not an atomic transaction across IndexedDB and localStorage.
- Follow-up regression coverage found that successfully copied historical snapshots remained in IndexedDB and could conflict after their operation advanced. Legacy entries now carry migration provenance: verified migration copies become acknowledged historical evidence, while newly discovered legacy values remain unacknowledged and conflicting writes from older windows still block mutation for review. The original Phase 5A entries are recognized as historical only when that exact raw source is no longer present. Operation revisions, unresolved reference IDs, and attempted-write evidence remain authoritative.
- Native secure-storage read and write errors are visible and actionable. Email resend reads its saved native broker secret inside its error boundary. An attachment checkpoint failure tells the user the plan was not changed.
- One Capacitor Android back event can invoke multiple screen listeners. The app now dispatches one synthetic Escape per JavaScript event turn and leaves overlay ownership with the existing modal stack. The native entry screen also hides the combined workstation/display pairing chooser on Capacitor because display pairing is unsupported there.

The API 37 AVD is available on the development host, but `https://local.worshipsync.net:5000/api/version` was unreachable during this closeout. Live Firebase provider exchange, email resend, authenticated Song Library edits, and the complete Phase 5B journey therefore remain unverified until a reachable approved development or staging backend is available. Follow the reproducible checks in [the Phase 5B runtime runbook](mobile-capacitor.md#phase-5b-runtime-verification).

#### Automated verification

- Jest discovery found 878 test paths, with zero `mobile-poc` and zero `e2e/critical` paths. Four shards completed with **877 suites passed, 1 RTDB emulator suite skipped, 10,542 tests passed, and 2 emulator-only tests skipped**. The independent mobile POC command passed **16/16** tests.
- The focused desktop-auth broker run passed **12/12** adversarial tests, including concurrent requests across two service instances sharing a transaction-capable Firestore fixture, code replay, account-identity races, claim expiry, trusted-device revocation, and credential compensation after persistence failures. This is a deterministic persistence integration fixture, not a live Firestore emulator run.
- TypeScript, strict ESLint, and `build:strict` passed. Production Capacitor assets and Electron bundles built successfully. Credential scans passed for web, Capacitor, and Electron assets; the Android production asset audit passed for 375 files; and the maintained SQLite/PouchDB patch check passed. Vite emitted large-chunk and mixed static/dynamic `songV2Writer` warnings; the builds completed. The production Android build-config preflight still stops because `VITE_COUCHDB_AUTH_MODE` is not explicitly set to match the selected backend. No production configuration was changed.
- The Android development asset build and Capacitor sync completed and verified the development manifest. `cap:run:android` could not assemble/install a fresh APK: the Gradle wrapper download was denied by the host network, and running the cached Gradle 8.14.3 binary directly then failed to resolve Android Gradle Plugin `8.13.0` and Google Services `4.4.4` from Google Maven/Maven Central (`Permission denied: getsockopt`). No new APK was installed or launched. The API 37 AVD is present; the local development `/api/version` endpoint was also unreachable.

The attachment migration correction was verified separately without repeating the four full-suite shards: the focused recovery, attachment-dialog, quick-attach mutation, and attachment-utility suites passed **4 suites and 54 tests**. The migration tests cover a second read/update and confirmed cleanup, Phase 5A IndexedDB snapshot backfill, actual dialog retries after both a pre-commit failure and a lost response, newly conflicting legacy writes including an exact reappearance with an older timestamp, interrupted migration, and concurrent exact-revision cleanup. TypeScript, strict ESLint, and `git diff --check` passed for the correction.

### Phase 6 recommendations (not started)

1. Complete the device and desktop sign-off above before expanding native product scope.
2. Capture repeatable performance and memory baselines on a representative Android phone, low-memory tablet, iPhone/iPad, and Electron host, then use the measurements to choose optimizations.
3. Decide whether Phase 6 should add favorites, recents, or collections to the Song Library after the Phase 5 sign-in, recovery, and cross-platform workflows are validated.
