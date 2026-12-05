# Mobile and Song Library UX roadmap

- **Branch:** `in-progress-2`
- **Phase 1 review date:** December 4, 2026
**Scope:** Correctness, data safety, shared access, responsive behavior, and capability messaging. Phase 2 and later work is proposed only; do not begin it until Phase 1 has been reviewed.

## Roadmap

1. **UX correctness, safety, and shared experience foundation** — protect unfinished work, persist reviewed metadata, correct access and capability messaging, improve search/library states, and verify responsive interactions. This is the current phase.
2. **Shared responsive mobile navigation, Home, onboarding, and application shell** — organize entry points and onboarding around available space, session, permission, and capability while retaining one shared application shell.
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

### Findings already handled by existing code

- The shared local search already covered title, artist, and lyric evidence, relevance ranking, conservative typo retrieval, and lyric excerpts. Phase 1 preserved these rules and added current-result/action guards and clearer result counts.
- TXT import already parses locally, presents an explicit review/apply step, flags ambiguous content, and asks before replacing an existing draft. Phase 1 changed how final reviewed fields are persisted, not the parser or its schema.
- Song creation already writes through the existing PouchDB path, and service-plan attachment already waits for the saved item. Those durability and attachment contracts remain in place.
- Controller startup already distinguishes local database readiness from initial/background replication and retries server failures. Existing cached-content and authentication recovery paths were preserved; this phase corrected platform-specific local-database error copy only.

### Findings not reproduced

- No defect was found in the local relevance scorer, typo handling, or lyric excerpt matching while exercising the existing search contract and tests.
- No premature success was reproduced in the service-plan create-and-attach path: the existing create utility resolves after the database write, and the picker attaches the returned saved item.
- No evidence required a Song V2 schema change. The patch keeps the current song document shape and does not alter the codec or migrations.
- Temporary server unavailability was not treated as definitive authorization revocation in the examined startup path. Existing retries and local-cache readiness tests remain authoritative. Song mutations now consistently use the existing access-tier rule; authentication and tenant-isolation boundaries were not changed.

### Behavior before and after

**Before:** A meaningful embedded draft could be abandoned without a choice. Manually entered song credits could be omitted from saved metadata. Standalone creation returned to search without opening the new song, and duplicate review could not open an existing song in that context. The library had ambiguous status states, and some native startup messages referenced browser storage.

**After:** Meaningful drafts recover locally within their church, account/session, database, and create context; back/cancel offers explicit save/discard choices. Final metadata edits win while provenance remains. Standalone success opens details, duplicates remain actionable, search and library states are explicit, read-only users can browse and attach existing songs but cannot mutate song content, and platform messaging follows real capabilities.

**Behavior intentionally unchanged:** Existing local search ranking, TXT classification/review, song document schema, Song V2 codec, service-plan attach destination, controller creation destination, access-tier rules, replication and conflict behavior, live presentation, overlay/auxiliary control, and dedicated display-render restrictions.

### Architectural decisions

- Responsive layout is selected from measured library width. `getPlatformCapabilities()` describes supported behavior. Existing access-tier and route/session checks continue to authorize mutations.
- One shared `FilteredItems` and `CreateItem` implementation serves the Song Library, controller, and service-plan picker. Context is explicit so search/creation behavior is shared while close and success destinations remain correct.
- Local recovery is a versioned `localStorage` record scoped by church, account/session, database, and workflow. It stores the existing editable form fields, strips transient import results/errors, and adds no song/API schema field.
- A database write and a local recovery copy are separate states. The UI reports a created song only after persistence resolves; it does not describe draft recovery as an offline database save or a successful sync.
- Manual artist/album input and imported metadata merge into the existing metadata shape. Reviewed title/artist/album values override their imported values; source, CCLI/license, and provider provenance stay intact.

### Files changed for Phase 1

- Library and discovery: `client/src/pages/Home.tsx`, `client/src/pages/AppEntry.tsx`, `client/src/pages/SongLibrary.tsx`, `client/src/containers/ItemLibrary/ItemLibrary.tsx`, `client/src/containers/Songs/Songs.tsx`.
- Search and details: `client/src/components/FilteredItems/FilteredItems.tsx`, `client/src/components/FilteredItems/ExternalLyricsResultItem.tsx`, `client/src/components/Input/SearchInput.tsx`, `client/src/components/PlatformCapabilityRouteGuard/PlatformCapabilityRouteGuard.tsx`.
- Drafts and creation: `client/src/containers/CreateItem/CreateItem.tsx`, `client/src/store/createItemSlice.ts`, `client/src/utils/createItemDraftPersistence.ts`, `client/src/pages/Services/ServicePlanLibraryPicker.tsx`.
- Startup wording: `client/src/context/controllerInfo.tsx`, `client/src/utils/startupMessages.ts`.
- Regression coverage: directly associated tests in the same feature areas and `client/e2e/song-library-responsive.mjs` with its synthetic fixture.
- Product references: [Song Library and song creation safety contract](features/song-library-ux.md), [Song TXT import contract](features/song-txt-import.md), [Feature Contracts registry](features/README.md), and the existing [dedicated Song Library release note](../release-notes/2026-12-03-dedicated-song-library.json).

### Required verification

Final command results before Phase 1 review:

| Check | Result | Notes |
| --- | --- | --- |
| Focused draft, create, search, service-plan, Home, onboarding, and startup tests | Passed | `npm.cmd test -- --runInBand --silent src/components/FilteredItems/FilteredItems.test.tsx src/containers/ItemLibrary/ItemLibrary.test.tsx src/containers/CreateItem/CreateItem.test.tsx src/pages/Services/ServicePlanLibraryPicker.test.tsx src/pages/SongLibrary.test.tsx src/pages/__tests__/Home.test.tsx src/pages/AppEntry.test.tsx src/context/controllerInfo.test.tsx src/utils/startupMessages.test.ts` — 9 suites, 202 tests passed. |
| Client lint and TypeScript | Passed | `npm.cmd run lint:check` and `npm.cmd run type-check` in `client/`. |
| Full repository checks | Incomplete (environment failure) | `npm.cmd run checks` started the server suite (129 files, sequential). `desktop/start returns handshake and desktop/status validates secret` failed after 642 seconds because Firestore could not connect (`ENETUNREACH`). The remaining server suite was stopped; the aggregate did not reach its client steps. No server files were changed. |
| Web, Capacitor, and Electron production builds | Passed | `npm.cmd run build`, `npm.cmd run build:capacitor`, and `npm.cmd run build:electron` in `client/`. Vite reported the existing `songV2Writer.ts` static/dynamic import warning and large-chunk warnings. |
| Browser responsive/interaction suite | Passed | `npm run test:e2e:song-library-responsive`; Chromium verified 320, 360, 390, 430, 768, 1024, and 1440 px; search, details, read-only access, controller behavior, overflow, and 44 px clear target. Screenshots are in `client/node_modules/.cache/song-library-responsive-screenshots/`. |
| Screenshot visual review | Passed | 320 px and 390 px compact rows wrap; 1024 px table reserves width for song names; no page-width overflow. |

### Device verification and manual follow-up

- ADB is not installed or discoverable in this environment, and neither `ANDROID_HOME` nor `ANDROID_SDK_ROOT` is set. No Android emulator/device verification was possible. This Windows environment also cannot verify iOS behavior.
- Do not claim Android or iOS device verification unless the relevant device test is performed.
- Manual follow-up should verify mobile Safari, mobile Chrome, installed PWA behavior, native Android back and process recovery, and an Electron renderer at representative sizes. Confirm draft recovery after a force-close, account/church change, duplicate review, TXT import with edited metadata, and a successful create/open-details sequence.
- Verify native output-control workflows still work on an attached device and that dedicated projector/monitor/stream rendering remains unavailable in Capacitor with the updated explanation.
- These checks use synthetic browser data unless an authorized dedicated test church is explicitly configured. Do not use production data for destructive create/delete testing.

### Dependencies and release status

- The broader permissions initiative remains a dependency for any future fine-grained distinction among view, create, edit, delete, resource management, and service-plan attachment. Phase 1 reuses current `canEditSongContent` and route/session checks; it does not add a permission tier.
- Ongoing Song V2 work remains a compatibility boundary. Phase 1 adds no persisted song fields and does not modify the V2 writer, codec, or migration.
- No server API change or migration is required. The full repository check still needs a network-enabled rerun because its sequential server suite could not reach Firestore. Mobile-browser and native device checks also remain outstanding where those environments are unavailable; native behavior must not be described as device-tested until that work is performed.

### Phase 2 recommendations

1. Observe the Phase 1 flow on physical mobile browsers and Android/iOS before redesigning Home or navigation.
2. Research a single responsive shell that derives layout from space and destinations from existing permissions/capabilities.
3. Preserve all supported native controller, overlay, auxiliary-output, and remote-control workflows in navigation and onboarding.
4. Keep guest/sample-library messaging separate from a signed-in church library.
5. Use the validated accessibility, startup, and draft-safety patterns from this phase; avoid broad visual redesign until those interaction contracts are accepted.
