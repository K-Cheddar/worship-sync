import type { TeamRosterCandidate } from "../../api/authTypes";
import { memberName, sortTeamRosterMembersAlphabetically } from "./teamsUtils";

type SelectTeamRosterCandidatesOptions = {
  members: readonly TeamRosterCandidate[];
  teamMemberIds?: readonly string[];
  draftMemberIds?: readonly string[];
  query?: string;
};

/** Derive the active, unique, alphabetized roster candidates from bootstrap data. */
export const selectTeamRosterCandidates = ({
  members,
  teamMemberIds = [],
  draftMemberIds = [],
  query = "",
}: SelectTeamRosterCandidatesOptions): TeamRosterCandidate[] => {
  const excludedIds = new Set([...teamMemberIds, ...draftMemberIds]);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const uniqueMembers = new Map<string, TeamRosterCandidate>();

  for (const member of members) {
    const memberId = typeof member?.memberId === "string" ? member.memberId.trim() : "";
    if (!memberId || member.archivedAt || excludedIds.has(memberId) || uniqueMembers.has(memberId)) {
      continue;
    }
    const candidate = { ...member, memberId };
    if (
      normalizedQuery &&
      !memberName(candidate).toLocaleLowerCase().includes(normalizedQuery)
    ) {
      continue;
    }
    uniqueMembers.set(memberId, candidate);
  }

  return sortTeamRosterMembersAlphabetically([...uniqueMembers.values()]);
};
