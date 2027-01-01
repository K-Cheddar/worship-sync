# Feature Contract: Church default Bible version

**Contract status:** Confirmed by the current user request

**Approval source:** Current user requests, 2026-12-29 and 2027-01-01

**Last reviewed:** 2027-01-01

## Operator workflow

Church administrators set the Bible version used for new Scripture selections from the Bible controller or the service plan Scripture picker. The setting is stored as `defaultBibleVersion` on the existing Firestore church document. Existing and missing values resolve to `nkjv`; supported values come from the shared Bible version catalog.

## Expected behavior

- Church administrators, Controller Music and Controller Full editors, and Services editors can save the default. Eligible paired workstations receive the same access through their Controller role or Services workspace grant. Saving uses the authenticated church API, its existing CSRF checks, and current church-scoped permissions. Reads expose only this setting to an authenticated member or supported display/workstation session for the same church.
- A fresh Bible controller session initializes to the church default. A deliberate version choice in that controller remains active for that church and authenticated session, even if the saved church default changes while it is open.
- Each new service plan Scripture selection starts at the current church default. Editing an existing attachment keeps its saved translation.
- A translation stated in a Bible search, URL, or imported Scripture reference overrides the default. Bulk Bible import continues to use the selected Bible controller translation unless the import text names a version.
- Service Planning imports, previews, and plan-to-outline pushes use the church default when a reference has no translation. Each multi-item operation captures one default for consistent parsing, names, metadata, caching keys, and fetched text. Saved Scripture translations remain authoritative.
- Changing a church default does not rewrite existing items or references and does not change a controller's ordinary browsing selection.
- The client scopes and deduplicates reads by church and authenticated session, adopts a successful save immediately, refreshes on workflow entry and reconnection, and ignores responses from an old church or session. It does not hold a permanent event stream or poll.
- Offline reads use the loaded value for the current session when available; otherwise they use NKJV. Failed writes leave the saved/default state unchanged and surface the existing error toast.

## Product decision

- **Question/problem:** New Scripture selections could use different implicit translations depending on where they were created, while changing a church-wide default could also disrupt an operator's active Bible browsing.
- **Approved behavior:** Keep the church default separate from the current Bible browser selection. Use the default for new selections and unversioned service planning imports, while retaining explicit and previously saved versions.
- **Why:** Churches can standardize new Scripture without changing existing service content or interrupting an operator's current work.
- **Material alternative rejected:** Store the default as a personal/controller preference or overwrite existing Scripture references when the setting changes.
- **Approval source/date:** Current user request, 2026-12-29; expanded by the current user request, 2027-01-01, to include Controller Music, Controller Full, Services editors, and eligible paired workstations.

## Implementation references

- Shared version catalog: `shared/bibleVersions.ts`
- Church API and authorization: `server/teamsAuthHandlers.js`, `server.js`, `client/src/api/auth.ts`
- Shared client state and settings dialog: `client/src/context/churchBibleVersion.tsx`, `client/src/components/Bible/DefaultBibleVersionDialog.tsx`
- Bible controller and Scripture picker: `client/src/containers/Bible/Bible.tsx`, `client/src/pages/Services/ServicePlanScripturePopover.tsx`
- Service Planning and outline import: `client/src/pages/Services/ServicePlanEditor.tsx`, `client/src/pages/Services/servicePlanOutlineBridge.ts`, `client/src/hooks/useServicePlanningImport.ts`
- Regression coverage: `server/teamsApi.test.js`, `client/src/context/churchBibleVersion.test.tsx`, `client/src/pages/Services/ServicePlanScripturePopover.test.tsx`
