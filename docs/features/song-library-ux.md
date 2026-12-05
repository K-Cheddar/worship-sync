# Song Library and song creation safety

**Contract status:** Confirmed product intent

**Approval source:** The Phase 1 Mobile & Song Library UX Improvements request, December 4, 2026. This contract covers Phase 1 behavior only; it does not authorize the later redesign phases.

**Last reviewed:** 2026-12-04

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
- Drafts are removed after successful creation or explicit discard. Failed persistence is reported without claiming that a recovery copy was saved. Local form recovery does not claim that a song was written to the church database or synchronized.
- Imported title, artist, and album values remain editable. Final reviewed form values are written to the existing `songMetadata` shape while source, licensing, and provider provenance fields are retained. Manually entered artist or album values are persisted using the existing manual metadata source.
- Duplicate review identifies available artist, album, CCLI, and arrangement information. Users can inspect or select an existing song and return to the preserved draft, or explicitly create a separate song. Alternate versions are not prohibited.
- Standalone song creation clears the previous search, reports success only after the song persistence operation resolves, and opens the new song's details. Controller creation continues to open the created item in its controller flow. Service-plan creation continues to attach the saved song and close back to the plan.
- Presentation control, overlays, auxiliary controllers, and remote output control remain available where the platform supports them. Dedicated display-page rendering remains limited to supported surfaces, with a clear route explanation.

## Behavioral boundaries

- No song document schema or API response shape changes are introduced.
- Existing local search scoring, title-based automatic song identification, arrangement behavior, conflict resolution, offline replication, presentation synchronization, and access-tier rules remain authoritative.
- Local recovery storage contains only the in-progress form fields needed to restore the draft. It is scoped to the current church/account/database/context and is not an offline database write.
- Draft conflict resolution must be explicit. One draft may not silently replace another saved draft.
- Read-only users do not receive create, edit, delete, or import controls. Viewing and searching remain available wherever their existing session can open the library.

## Product decisions

- **Unfinished creation:** A meaningful draft is saved/recoverable across supported interruptions and requires an explicit discard choice. Empty forms do not prompt. Scope recovery by church, account/session, database, and context. This protects operator work without allowing a global or cross-church draft. Approval: Phase 1 request, December 4, 2026.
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
| Local search and online search race | Local rows stay first; a stale response cannot appear or be acted upon | `FilteredItems.test.tsx`; responsive browser suite |
| Read-only library | Songs and details remain available without edit, delete, or create actions | Home, FilteredItems, and responsive browser tests |
| Read-only service-plan picker | Existing songs can be attached; song creation and import remain unavailable | `ServicePlanLibraryPicker.test.tsx`; `CreateItem.test.tsx` |
| Responsive library | Wrapped rows and touch targets work without horizontal overflow | `test:e2e:song-library-responsive` at required viewport widths |

## Implementation references

- `client/src/pages/SongLibrary.tsx`
- `client/src/containers/CreateItem/CreateItem.tsx`
- `client/src/utils/createItemDraftPersistence.ts`
- `client/src/components/FilteredItems/FilteredItems.tsx`
- `client/src/containers/ItemLibrary/ItemLibrary.tsx`
- `client/src/pages/Services/ServicePlanLibraryPicker.tsx`
- [Manual item-library search](item-library-search.md)
- [Song TXT import](song-txt-import.md)
