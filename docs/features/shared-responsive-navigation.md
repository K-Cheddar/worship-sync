# Shared responsive application navigation

**Status:** Confirmed product intent. **Source:** Mobile & Song Library UX Improvements, Phase 2 request, December 6, 2026.

## Purpose

Provide one predictable set of destinations for ordinary WorshipSync workflows on mobile web, installed PWAs, Capacitor apps, and tablets. The responsive shell, active route, current session, capabilities, and existing permissions determine what appears. The bar does not grant access; route guards and page authorization remain authoritative.

## Primary destinations

Home is fixed first and More is fixed last. Users can select, remove, and reorder up to three destinations between them. The recommended middle destinations remain Services (`/teams-and-services/services`), Songs (`/song-library`), and My Schedule (`/my-schedule`), filtered through the current session, platform capabilities, and existing route permissions. Users can choose other eligible workflows from the shared Home shortcut catalog, including configured controllers. The bar never grants route access.

The selected primary destination follows the current pathname and nested routes when that destination is selected. Legacy `/teams-and-services/plans` routes remain associated with Services. A destination removed from the bar remains discoverable from More and desktop All tools. Song creation, physical display-launch commands, and other transient actions are not eligible persistent tabs. Controller routes retain their specialized workspace behavior and do not gain ordinary chrome.

## Responsive shell

- The shared bar is fixed to the bottom of the viewport below the 1024 CSS-pixel desktop breakpoint. The same CSS-width rules apply to browser, PWA, and Capacitor surfaces; native-platform detection does not select the layout.
- The bar uses readable labels, icons, selected-state styling and semantics, visible keyboard focus, at least 44px touch height, and left/right/bottom safe-area insets. Labels may wrap to a second line at narrow widths; the bar does not grow to fit one long label. Phone and tablet widths use the same destinations.
- At desktop widths, existing toolbar menus, workspace headers, and sidebars remain in place. Home uses the same personalized dashboard at every width. Desktop All tools and mobile More open the same organized directory at `/more`; no full directory is rendered below the desktop Home dashboard and no additional desktop navigation rail is introduced.
- Shared page shells reserve navigation clearance once and preserve page scroll ownership. Existing route tabs remain secondary navigation inside Teams and Church Administration. Plan-editor action bars remain above the shared bar.
- Shared shell clearance is zero at desktop widths and includes the fixed bar plus the bottom safe area below the desktop breakpoint. Modal dialogs and the actual Song Library details drawer suppress the bar while active; closing either restores it. Navigation is also absent from authentication, public/accountless routes, song creation, presentation controllers, dedicated output pages, and Current Service Workspace/Viewer surfaces.
- Browser history, deep links, native route handling, dirty-edit confirmation, and Phase 1 song draft persistence remain active.

## Contextual workspace navigation

Teams and Services replaces the global destinations with Home and each non-empty authorized group: Services, Scheduling, and Teams. Each group opens its first available section, and its selected state follows every available section route, including nested routes and pending lazy-route navigation. Existing secondary tabs still navigate within the selected group. Home leaves the workspace and restores global navigation; other app destinations remain in the guarded application menu.

Church Administration replaces the global destinations with Home, Access, Service Tools, and Settings. The existing Account group definition supplies each group's platform-supported sections and default destination. Existing route tabs and the desktop sidebar remain in place.

Both modes use the same fixed bar, icon and selected-state treatment, touch targets, safe-area handling, modal suppression, and shared shell clearance. Only one bottom bar is rendered. Contextual destinations do not grant route access. Teams and Services selections, including Home and application-menu links, pass through its existing unsaved-change and save-in-progress guard. Account retains its existing pending-route behavior and route authorization.

## More

More is the shared All tools directory for desktop and mobile. It groups eligible destinations from the shared catalog into Management, Personal and service tools, Controllers, Display outputs, and Help and support. It includes configured controller identities, output-opening actions, browser-source links, and copy actions. Account preferences and device/integration settings remain reachable from the existing account menu and Church administration route. The two Current Service surfaces remain separate because workspace editing and following a live plan serve different tasks. Former default destinations stay available here even when users remove them from primary navigation.

## Responsive Home

Home is one dashboard shared by mobile web, installed PWA, Capacitor, and desktop widths. It keeps the shared application toolbar; compact layouts also show bottom navigation. The hierarchy is a short personal greeting and church name, Quick access, What's happening, then Needs attention. At desktop widths, All tools sits beside Customize in the Quick access heading and opens `/more`; mobile users reach the same directory through More in bottom navigation.

Quick access stays in the same position while service, assignment, live-state, recovery, or controller-registry requests load. Optional requests never block Home. A controller shortcut selected in a saved preference keeps its slot while the current controller registry loads; shortcut identities and order remain intact when entries become eligible again. The grid keeps equal-height tiles within each row, with two columns on compact widths and three or more at wider widths. Home recommends four to six shortcuts where the current session has enough eligible destinations, up to the existing maximum of eight. At desktop widths, What's happening and a non-empty Needs attention section sit side by side when their shared container has enough room.

### Service and personal schedule

- Upcoming service selection uses authorized service definitions from the current church's initialized client state and the church's authoritative time zone. Combined services remain one occurrence. The saved service-plan list is loaded independently and matched by stable plan, service/occurrence, and date identity, never by display name.
- A known service occurrence appears as soon as its schedule and church time zone are ready, without waiting for optional plan or assignment requests. The What's happening heading groups the service in progress, upcoming service, and a personal upcoming assignment when it is for a different occurrence. Matching service and assignment details stay in one card.
- A scheduled service without a saved plan is shown as upcoming and has no Open plan or generic Current Service Workspace action. A saved-plan action carries the exact church and plan key. The Current Service Workspace action is offered from a live-service card only when its automatic occurrence matches that card. Generic Current Service shortcuts remain in Quick access. Service plan failures, time-zone failures, loading, and genuinely absent upcoming services have distinct UI states; unavailable plan data is never shown as a confirmed missing plan.
- Service in progress appears only when the exact current occurrence's authorized runtime snapshot marks it live (`manual` or `anchored`). Passing the scheduled start time alone is not enough. Workspace and Viewer actions follow the existing route permissions.
- Assignments come from the existing self-scoped `getMyTeamAssignments` endpoint. Only rows with `serving[].isMe` are displayed. Declined primary positions are not upcoming commitments; shadow positions remain labeled as shadows. Pending/accepted primary status is shown only from the current user's returned data. Multiple positions are retained.
- Service and assignment data are combined only when their date and stable occurrence/service identities match. A distinct next assignment is shown separately. Assignment links open that occurrence through the existing My Schedule workflow.

### Needs attention

This section is absent when there is no useful action. It supports the current user's pending primary assignments, an unfinished song creation draft, and recoverable existing-song or autosave edits found in the existing owner-scoped local recovery stores. Recovery discovery does not scan the church library. Save/recovery task actions use the existing Song Library editor. No notification or general task system is added.

Outstanding actions appear as compact full-row links with a count. Assignment rows retain the exact occurrence ID, recovery rows retain the song ID, and the draft action retains its existing create route. Long lists start with the first three tasks and expose an accessible View all control. Existing service or assignment details are not expanded a second time inside the task list.

### Quick access and preferences

For authenticated human users, recommended defaults follow this order and are filtered by current route eligibility and platform support: Resources, Administration, Teams and Services, Current Service Workspace, Current Service Viewer, My Schedule. Any unavailable destination is skipped; no substitute is silently added. Guest/demo sessions keep eligible sample-workflow defaults, and workstations keep enabled controllers in configured order. Users may explicitly add other eligible destinations, including the remaining primary-navigation routes.

The shared shortcut catalog reuses page appearances, controller profiles and identities, More destinations, platform capabilities, and navigation eligibility. The Home Customize dialog has independent Quick access and Bottom navigation selections. Both support add/remove, sortable keyboard and pointer reordering, restore defaults, and Save/Cancel; Quick access allows eight items and bottom navigation allows three. Home and More stay fixed in the bottom-navigation preview. Cancel leaves both saved selections untouched, and an empty saved list is distinct from an uninitialized preference. Permission- or registry-hidden IDs remain saved through ordinary edits and become visible again when eligible; explicitly restoring recommended defaults replaces hidden IDs for that selection. Invalid IDs never bypass current authorization.

Preferences use a versioned, narrowly scoped `localStorage` record keyed by church plus authenticated user, workstation host, or separate demo owner. Quick access records from version 1 migrate in place and remain unchanged when bottom-navigation preferences are initialized. The two ordered selections are stored independently in the same record. Preferences are local to the current browser/app installation and do not synchronize across devices. Switching account, church, host, or session owner selects a separate record.

Plan, assignment, and recovery requests remain independent of initial shell/navigation rendering and are canceled or ignored after account, church, role, permission, or database ownership changes. Controller shortcuts wait for the current church's configured registry. Existing authorization remains authoritative.

Home and shared mobile navigation links show immediate busy feedback on the activated control, retain their dimensions and readable labels, and prevent a repeated ordinary activation. Modified clicks retain native browser behavior. Quick access, plan, assignment, song, workspace, viewer, and task links preserve their existing route state. Busy state clears on history navigation, redirects, failures, and route completion. Existing route chunk loading and chunk recovery remains in place; display-rendering routes never receive navigation indicators.

## Entry and loading

On phones, App Entry identifies WorshipSync, places Sign in first, and offers Explore the demo as a clear secondary action. Church creation, pairing, support, privacy, terms, existing redirect state, and auth recovery remain supported. Long product highlights stay available at larger widths but do not precede the phone actions. Guest sample content remains visibly distinct from church content.

Startup continues using the existing WorshipSync bootstrap presentation and real auth/bootstrap states. This phase does not add fabricated progress or rewrite synchronization startup.

## Boundaries

This contract covers responsive navigation and ordinary-app entry surfaces. It does not change access tiers, route authorization, Home shortcut persistence or synchronization, service planning, presentation rendering, dedicated display output, native OAuth, or Phase 3 Song Library/editor workflows. Home shortcut preferences use the separate local-only setting described above; feature-hint acknowledgements are account-level profile metadata.

## Product decisions

- **2026-12-14 - Restore contextual mobile workspace navigation.** Teams and Services uses Home plus its authorized Services, Scheduling, and Teams groups; Church Administration uses Home plus its existing Access, Service Tools, and Settings groups. Both reuse the shared bar, preserve their route tabs and guards, and return to global navigation through Home. **Approval source:** WorshipSync - Restore Contextual Mobile Workspace Navigation request.

- **2026-12-06 — Use Home, Plans, Songs, Schedule, and More.** Plans maps to `/teams-and-services/services`; Schedule maps to the self-scoped My Schedule; More is curated from available tools and current permissions. **Approval source:** Mobile & Song Library UX Improvements, Phase 2 request.
- **2026-12-06 — Replace feature-specific mobile shortcut bars.** Teams and Services and Church Administration keep their nested route tabs and desktop navigation, but their fixed mobile bottom group shortcuts are replaced by the shared bar. **Approval source:** Mobile & Song Library UX Improvements, Phase 2 request.
- **2026-12-06 — Select layout by available width.** Use the same responsive breakpoints for mobile web, PWA, and native Capacitor layouts. Preserve existing desktop navigation and immersive output layouts. **Approval source:** Mobile & Song Library UX Improvements, Phase 2 request.

**2026-12-14 - Personalize responsive Home.** Lead with relevant service responsibilities and actionable tasks, then customizable permission-aware Quick access, preserving desktop Home and the established navigation shell. Shortcut preferences remain local and scoped to church plus account, workstation, or demo owner. **Approval source:** WorshipSync Personalized Home Dashboard request.

**2026-12-15 - Unify responsive Home and personalize ordinary navigation.** Use one compact Home dashboard at every width and one organized All tools / More directory at `/more`. Desktop exposes All tools beside Customize; mobile keeps More in bottom navigation. Users can customize up to three ordinary bottom-navigation destinations between fixed Home and More. Recommended destinations remain Services, Songs, and My Schedule; unavailable selections stay saved, and the shared directory keeps removed destinations accessible. **Approval source:** WorshipSync — Home Dashboard and Unified Tool Directory Refinement request, refining the Unified Home Dashboard and Customizable Navigation request.

**2026-12-24 - Discover Home customization without interrupting work.** Show eligible users a compact hint on the existing Customize button until they acknowledge it, use that button, or explicitly customize Home. Store the versioned acknowledgement on the existing user profile so it follows human accounts across devices and churches; use a local owner-scoped fallback while offline. Preserve recommended defaults. **Approval source:** Implement a discreet, first-visit feature discovery experience for the new WorshipSync home screen request.

## Verification references

`client/src/utils/navigationEligibility.test.ts`, `client/src/utils/primaryNavigation.test.ts`, `client/src/components/PrimaryNavigation/PrimaryNavigation.test.tsx`, `client/src/pages/More.test.ts`, `client/src/pages/home/homeDashboard.test.ts`, `client/src/pages/home/homeShortcutCatalog.test.ts`, `client/src/pages/home/homeShortcutPreference.test.ts`, `client/src/pages/home/DisplayOutputDirectory.test.tsx`, `client/src/pages/__tests__/Home.test.tsx`, `client/src/pages/__tests__/MySchedule.test.tsx`, `client/src/utils/songLibraryEditRecovery.test.ts`, `client/src/pages/SongLibrary.test.tsx`, `client/src/pages/AppEntry.test.tsx`, `client/src/utils/sessionRouteAccess.test.ts`, `client/e2e/home-launcher.mjs`, `client/e2e/account-responsive-navigation.mjs`, and `client/e2e/my-schedule-service-cards.mjs` cover shared eligibility, shortcut defaults and ownership, service/assignment states, recovery actions, selected states, guest and role differences, More link access, account navigation, Home entry, signed-in My Schedule navigation, and responsive browser rendering. Song Library drawer visibility and dismissal behavior also remains covered by `client/src/components/FilteredItems/FilteredItems.test.tsx`.
