# Feature Contract: Team roster and member management

**Contract status:** Confirmed for Members-centered roster management

**Approval source:** Current request dated 2026-12-30

**Last reviewed:** 2026-12-30

## Purpose and workflow

Members is the single destination for member profiles and team roster changes. The team settings editor shows a compact current member count and a guarded **Manage members** link. That link opens Members with a removable filter for the selected team and a return path to the originating team editor.

With exactly one active editable team selected, the Members primary action is **Add members**. The dialog immediately lists active members who are not already on the team, filters the loaded roster locally, supports selecting several, and adds each through the existing authorized endpoint. Failed additions stay selected for retry. **Create new member** opens the existing member form with the team preselected. Import and export remain available. With no team or multiple teams selected, the general Create member workflow remains available.

The existing member actions menu provides **Remove from [team]** when the open member belongs to the selected editable team. Confirmation explains that the member record remains, team-specific positions, desired positions, roles, and qualifications are removed where applicable, schedule assignments remain, and other-team memberships and assignments are unaffected.

## Navigation and filter state

- `filterTeamId` is the Members list filter. `teamId` remains the individual member editor's selected-team context.
- A deep link is validated against the current church and the team projection authorized for the current user. A missing, archived, cross-church, or unauthorized team does not grant access; the filter is removed when it cannot be resolved.
- Team-filter navigation clears stale search text. The filter is presentation state, not an authorization boundary.
- Refresh and browser history restore the list filter. Opening, saving, closing, or canceling a member editor preserves it while independently updating `editMember` and `teamId`. **Create new member** from the filtered Add Members dialog preselects that team and returns to the filtered list after a successful save when the submitted draft is still current, or after cancel, preserving unrelated URL parameters. If the operator edits the draft or selects a profile image while creation is pending, the new member is opened in the editor and those newer changes remain available to save.
- The removable team chip updates the URL. Explicit Back returns to the originating team editor; closing an editor stays on Members and preserves list scroll position.
- Existing unsaved-change protections guard navigation from dirty team and member editors, including Create new member.

## Persistence and permissions

- Global Teams editors use the existing `pageData.members` array for candidate browsing. Scoped team editors receive a separate minimal active identity directory in the Teams bootstrap; it includes member IDs, names, titles, and profile image URLs only. The directory is absent for read-only users and is never added to the existing scoped `pageData.members` projection.
- Candidate searching and exclusion are local to the loaded bootstrap. No candidate-search endpoint or per-query request is used. Roster mutation still uses the existing authorized add/remove endpoints, with no bulk membership API.
- The bootstrap reports whether the canonical roster hit the 5,000-record cap. The picker labels partial results, and new-member creation in the schedule quick-add form stays blocked until a complete roster is available.
- Team settings save independently and omit membership fields. New teams expose Manage members after settings creation returns a persisted team ID. Existing server membership-delta handling remains for API compatibility.
- Server authorization, tenant isolation, CSRF protection, safe projections, transactional membership synchronization, projection reconciliation, editability and readiness invalidation, concurrency safeguards, and security event logging remain in force.
- Safe roster mutation responses are merged into the existing authoritative member projection; partial response data must not clear full profile fields.
- Global editors continue to use the full member editor. Scoped managers receive only editable team projections and the restricted team profile editor. They cannot gain church-wide archive, deletion, account-linking, or other lifecycle permissions.
- Read-only users cannot access the candidate directory or mutate membership. Archived teams and members retain existing restrictions. Direct URL parameters do not grant permissions. Candidate data is hidden until the bootstrap reconciles a church, account, or permission scope change.
- Removing a roster member removes applicable team-owned positions, desired positions, roles, and qualifications. Historical schedule assignments are preserved. The member is not deleted, and other teams are unaffected.

## Member profile behavior retained

- Scoped managers see `Your teams` and `Other members` groups with alphabetical sorting inside each group. Search and filters apply to both without exposing hidden team details.
- Scoped team profiles use only the selected team's positions, role, and qualifications. The client can use a complete validated bootstrap profile; incomplete or malformed projections use the restricted profile read. Saves use the restricted team-profile endpoint and compare baselines within the server mutation boundary.
- Availability mutations retain their own revision and do not replace unrelated profile state. List assignment summaries only claim `No team assigned` when all active roster projections are known complete.
- Existing member grouping, alphabetical sorting, avatars, assignment summaries, member lifecycle controls for global editors, and team setup sections remain unchanged.

## Important scenarios

| Scenario | Expected behavior | Evidence |
| --- | --- | --- |
| Teams to Members | Guarded Manage members applies one team filter and keeps an explicit return to the originating team editor. | `TeamManager.permissions.test.tsx`, `TeamManager.navigation.test.tsx` |
| Open and close a filtered member | The list filter remains while individual editor context is added and removed. | `MemberManager.test.tsx` |
| Add existing members | All eligible candidates appear immediately, local search makes no read request, membership changes remove candidates, and partial failures can be retried. | `AddTeamMembersDialog.test.tsx`, `teamRosterCandidates.test.ts`, browser `schedule-quick-member.mjs`, `server/teamsApi.test.js` |
| Scoped candidate privacy | Only editable-team managers receive minimal active identities; view-only users do not receive the directory; capped rosters expose an incomplete signal. | `teamsBootstrapProjection.test.js`, `server/teamsApi.test.js` |
| Schedule quick-add duplicate checks | Candidate name checks use the same bootstrap directory locally; an explicit roster check remains available after uncertain creation. | `ScheduleAssignmentPicker.test.tsx`, `TeamsAndServices.test.tsx` |
| Remove a member from one team | The member remains; schedule history and other teams remain unchanged. | `MemberManager.test.tsx`, `server/teamsApi.test.js` |
| Concurrent settings and roster changes | Team settings omit membership and cannot replace a newer roster. | `TeamManager.navigation.test.tsx`, `server/teamsApi.test.js` |

## Implementation references

- Entry points: `client/src/pages/Teams/pages/TeamsGroupsPage.tsx`, `client/src/pages/Teams/pages/TeamsMembersPage.tsx`
- UI and state: `client/src/pages/Teams/managers/TeamManager.tsx`, `client/src/pages/Teams/managers/MemberManager.tsx`, `client/src/pages/Teams/components/AddTeamMembersDialog.tsx`, `client/src/pages/Teams/teamRosterCandidates.ts`, `client/src/pages/Teams/components/MemberListFilters.tsx`, `client/src/pages/Teams/teamsReturnNavigation.ts`
- API and authorization: `client/src/api/auth.ts`, `server/teamsAuthHandlers.js`, `server/teamsBootstrapProjection.js`
- Tests: `client/src/pages/Teams/components/AddTeamMembersDialog.test.tsx`, `client/src/pages/Teams/managers/TeamManager.permissions.test.tsx`, `client/src/pages/Teams/managers/TeamManager.navigation.test.tsx`, `client/src/pages/Teams/managers/MemberManager.test.tsx`, `server/teamsApi.test.js`
