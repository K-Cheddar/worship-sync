# Feature Contract: Manual item-library search

**Contract status:** Confirmed product intent

**Approval source:** User request to unify and improve item search and accepted implementation plan, October 24-25, 2026. Follow-up decisions retain partial hits and title-based import suggestions.

**Last reviewed:** 2026-12-08

## Purpose and operator workflow

Let operators find library items by title, remembered lyrics, artist, or custom slide text, including imperfect spelling and word order. Operators retain explicit control over viewing, selecting, adding, attaching, and creating items.

## Expected behavior

- All manual library searches share matching and relevance rules. Category filters change eligible types, not their scores.
- Exact titles rank first. Complete/prefix titles have strong relevance, but an exact multiword lyric phrase can outrank a weak title fragment.
- Distinct query-term coverage, concentrated passages, and word order improve relevance. Repeated words, sections, and arrangements do not add occurrence-based score.
- Common words carry less weight, but remain useful in phrases. Keep useful partial hits below stronger results; exclude common-word-only results when the query has meaningful words.
- Conservative typo matching supports missing, extra, substituted, and adjacent transposed characters in titles and lyrics. Short/common words are not fuzzy matched; comparable exact evidence beats fuzzy evidence.
- Search every arrangement and combine keyword coverage across lyric sections. Do not construct phrase evidence across separate passages or arrangements.
- Use the best matching passage for the excerpt. Highlight with the same normalization and token rules as retrieval, using the query that produced the visible results. Preserve lyric-preview expansion controls.
- Resolve documents by stable ID and type. Duplicate custom-item names never transfer slide content between items.
- Indexed titles remain searchable before document hydration; unavailable documents contribute no artist or lyric evidence.
- Empty searches retain alphabetical ordering. The compact song-reference picker keeps its hidden empty-query list and eight-result limit.
- In Songs, Custom, Timers, and All Items, show an icon-only Type column, then Name, Updated, and Updated by. Use the cached document's audit values; show a dash for missing, invalid, or explicitly unknown values, format valid dates in the operator's local timezone, and never infer historical dates or actors. Creation dates remain stored for compatibility but are not displayed.
- Library results default to relevance for searches and name for empty searches. Operators sort the visible Name, Updated, and Updated by columns by clicking their headings; a second click reverses direction and a third restores the default ordering. Unknown audit values remain last; ties use name and stable item ID.
- In All Items, edit-mode operators with delete permission can select individual rows or all matching library results, including rows outside the virtualized viewport. Eligible checkboxes are visible immediately; no separate Select step is required. External lyrics and the generated upcoming-service timer are not selectable. Search or type-filter changes clear selection, and removed results leave selection.
- Confirmed deletion is permanent, removes matching occurrences from the open outline, and clears its undo history; other saved outlines remain independent. Mixed-type deletion reports per-item failures and keeps failed items available for retry. V2 song deletion retains its existing restriction.

## Behavioral boundaries

Search remains local and offline compatible. Typing does not read the database, call a server, persist a search index, or change presentation or synchronization state. Preserve debounce, virtualization/incremental loading, filters, external search, create actions, permissions, selection, and attach behavior.

## Phase 5B: application shell and standalone Song Library

The December 3, 2026 request confirms two explicit library contexts. The standalone Song Library is available on desktop and mobile browsers, installed PWAs, Electron, and native Capacitor apps when the existing route and library-access checks allow it. It always shows songs, ignores the controller's shared type filter, and does not offer Add to outline. Existing song view, create, edit, delete, external-lyrics import, and selection behavior remains governed by the current access tier and church/session identity safeguards; controller edit mode does not grant or remove standalone library access.

The controller Item Library keeps its All Items, Songs, Custom, and Timers filters and its immediate Add to outline action. Service-plan and other attachment pickers keep their caller-defined selection and attachment actions; selection context does not inherit standalone editing or deletion affordances. Usage context is explicit in the shared components rather than inferred from device type.

The shared result list switches between a dense table and a compact list from the measured result-container width, including when a desktop controller panel is narrow. Standalone and controller song rows share the same compact title and metadata layout. On compact rows, the title wraps at word boundaries and opens details; artist and useful key/arrangement information may remain, while Updated and Updated by are omitted. Controller Add to outline becomes a named plus action with Added feedback. Secondary actions stay in a compact overflow menu without repeating title details or Add to outline. At narrow row widths, actions move beneath the title rather than squeezing its content. Selection checkboxes appear immediately when the usage context, access tier, and controller mode permit them; the title keeps priority when the checkbox is present. The wide table reserves the most space for names and keeps audit columns. Both layouts retain search relevance, sortable audit fields, stable item IDs, virtualized rendering, and variable-height measurement for wrapped titles, artist text, and expanded lyrics. Responsive behavior is driven by the actual library container rather than viewport width. These layout changes do not alter search scoring, document hydration, deletion recovery, or saved service-plan attachments.

Automatic identification and imported-plan Closest matches remain on conservative title similarity, confidence, and ambiguity rules. Manual lyric/fuzzy evidence must never authorize an automatic link. The popover's Search library action uses the improved manual search. See [service-plan import](service-plan-import.md) and [controller content viewing](controller-content-viewing.md).

## Product decisions

- **Partial queries:** Retain useful partial hits, ranked below better coverage. Rejecting every incomplete query would hide songs when remembered wording is imperfect. Approved in the planning response, October 24, 2026.
- **Import suggestions:** Preserve title-based Closest matches; use improved retrieval in the explicit Search library action. This preserves the identity-resolution workflow. Approved in the planning response, October 24, 2026.
- **Stable identity and hydration:** Use cached document titles and saved IDs for custom slides. The October 26 storage request supersedes index-only title retrieval. Explicitly authorized by this task and the controller-content-viewing contract.
- **Audit, sorting, selection, and deletion:** Display available item-document update fields in Type, Name, Updated, Updated by order, with a dash for unavailable history; offer clickable local sorting and permission-gated bulk deletion with explicit open-outline cleanup. Clear selection on search or type-filter changes and keep saved outlines independent. Authorized by the current request and follow-up direction, November 18, 2026.
- **Controller mobile Item Library:** Reuse the standalone compact song row, prioritize a naturally wrapping, tappable title, replace Add to outline text with a named plus action and Added feedback, omit mobile update audit fields, and move actions below the title when the real library container is narrow. Show selection controls immediately when access, context, and controller mode allow selection. Preserve desktop table actions and metadata. Authorized by the December 8, 2026 UX refinement request.
- **Deletion recovery lifetime:** Once confirmed, deletion progress and retry actions belong to the shared Activity provider, so they survive item-library route changes in the current renderer. Each retry stays bound to the originating database, church, user, session, and outline; unresolved work warns before leaving the renderer. Progress is in memory, so a full renderer restart does not promise recovery. No durable deletion-job schema is introduced. Authorized by the code-review fix request, November 18, 2026.

## Important scenarios and regression evidence

| Scenario | Expected outcome | Tests |
| --- | --- | --- |
| how sweet the sound | Amazing Grace lyric phrase beats weak sound title | songSearchUtils; FilteredItems; ServicePlanLibraryPicker; SongReferencePicker; AddSongSectionsDrawer |
| amzing grace, how graet thou art, sheperd, halleluja, holy spirt, greta are you lord | Intended title/lyric hits retrieved with conservative token highlighting | songSearchUtils; HighlightWords |
| Different sections/arrangements | Combined coverage; best real passage; no invented cross-section phrase | songSearchUtils |
| Duplicate custom names / document-only library | Correct saved ID's content and current document title | songSearchUtils; FilteredItems; SongReferencePicker |
| Rapid typing / library replacement / drawer close | Results and highlights share their query; latest document content; existing reset behavior | FilteredItems; SongReferencePicker; AddSongSectionsDrawer |
| Sorted library row action / large result set | Row actions use the original source index by item identity; constructing rows does not scan the result array once per item | itemLibraryPresentation; FilteredItems |
| Deletion cleanup fails / route change / identity change | Activity retains retry metadata through navigation, retries only unfinished steps, and pauses writes when the captured owner changes | itemLibraryDeletion; FilteredItems; TransferProvider |
| Standalone library on any surface | Songs only, no outline action, permission-aware details/edit/delete, and controller-independent library entry | Home; App; ItemLibrary; FilteredItems |
| Standalone and actual controller library at 320/360/375/390/430px | Shared compact row, measured 240–320px controller content, readable wrapping title, compact primary/overflow actions, eligible selection, panel toggles, custom items, timers, and virtual scrolling | `test:e2e:song-library-responsive`; FilteredItems; FilteredItem; filteredItemsVirtualRowHeight |
| Standalone external-lyrics creation | Selected candidate opens the standalone song creator with its imported draft intact | FilteredItems; SongLibrary; CreateItem |
| Manual lyric hit during import | Manual result does not become automatic identity evidence | findServicePlanningSongMatch |

## Implementation references and audit observations

- Shared implementation: `client/src/utils/songSearchUtils.ts`. Song adapters preserve original selected documents; generic item results carry transient score/excerpt fields. No persisted/API types change.
- Controller and library routes use ItemLibrary -> FilteredItems. Services Add Song and Custom Document modals also use FilteredItems. Add Song Sections uses useSongSearchPagedList. SongReferencePicker uses the canonical document-backed song selector; it currently has no production callers, but its exported behavior and tests remain supported.
- External provider retrieval, automatic title matching, duplicate-song detection, and unrelated Bible/media/resource/member/plan filters are intentionally excluded.
- Previously, compareItemSearchRanks forced every positive title match above every lyrics-only match. General string matching favored words earlier in a lyric section, did not retrieve fuzzy words, and highlighting independently used Levenshtein rules. FilteredItems duplicated content scoring and used custom names in category mode; indexed songs without documents had zero score. SongReferencePicker used title substring filtering.

## Technical design notes (not product guarantees)

Scores are bounded evidence, not occurrence counts:

- Token quality: exact 1, final-term prefix 0.85, embedded final-term partial 0.4, fuzzy 0.65. Common query terms weigh 0.2; others weigh 1.
- Overall coverage uses the best evidence per distinct query term across fields/passages. It contributes up to 100 points.
- Field bonuses: up to 60 for contiguous ordered phrase coverage, 20 for concentration, and 10 for ordered proximity. Title coverage contributes up to 25, title prefix and complete reordered title add 30 each. Artist coverage contributes up to 12.
- Use the strongest field bonus, not a sum over lyric occurrences. A normalized exact title adds 1000 and always wins. Ties use name, artist, type, then stable ID.
- One edit is allowed for query words of lengths 4-7; two from length 8, with a maximum 25% length ratio. Candidate words must also have at least four characters. Adjacent transposition costs one. Fuzzy-only results require quality-weighted coverage of at least half the meaningful terms.
- Immutable-document WeakMaps cache normalized passages and vocabulary. Snapshot WeakMaps cache union vocabulary. Per-query comparison/field caches are discarded afterward. Matching considers candidate vocabulary once per query, prunes by length, and bounds edit-distance work. Per-document token interning reduces retained strings.
- Existing snapshot memo boundaries prepare content before typing. Updates invalidate only changed documents; retired document/snapshot keys can be collected. A large initial preparation is synchronous; see the benchmark results and limits in the implementation handoff.

Benchmark: from `client/`, run `node --expose-gc --import tsx scripts/benchmark-item-search.ts`. The deterministic fixtures include 1,000/5,000 songs, three arrangements, six lyric sections per arrangement, unique section text, and common vocabulary. It reports cold preparation/search, warm median/p95, vocabulary size, result count, and approximate retained heap. Timing is informational, not a CI assertion.
