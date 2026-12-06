# Mobile and Song Library UX roadmap

- **Branch:** `in-progress-2`
- **Phase 1 closeout review date:** December 5, 2026
**Current phase:** Phase 2 UX closeout on `in-progress-2`. Phase 1 remains complete; Phases 3–6 remain proposed.
**Scope:** Shared responsive navigation, Home, onboarding, and application-shell improvements, while preserving Phase 1 correctness and existing permissions.

## Roadmap

1. **UX correctness, safety, and shared experience foundation** — protect unfinished work, persist reviewed metadata, correct access and capability messaging, improve search/library states, and verify responsive interactions. **Complete; see Phase 1 closeout below.**
2. **Shared responsive mobile navigation, Home, onboarding, and application shell** — organize entry points and onboarding around available space, session, permission, and capability while retaining one shared application shell. **Complete; see Phase 2 closeout below.**
3. **Song Library browsing, song details, creation, and service-plan integration redesign** — improve the full library and details experience and make the create/import/attach journey easier to use on phones and tablets.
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

### Phase 3 handoff

1. Continue with the Song Library browsing, song details, creation, and plan-integration redesign using the shared responsive shell.
2. Keep the full mobile lyrics editor and creation-method selection outside Phase 2.
3. Revisit native lifecycle, Android back, PWA standalone, and iOS safe-area behavior on physical devices when available.
