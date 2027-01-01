import MemberManager from "../managers/MemberManager";
import { useTeamsPage } from "../TeamsPageContext";

const TeamsMembersPage = () => {
  const {
    pageData,
    upsertData,
    removeData,
    refresh,
    reconcileTeamsProjection,
    invalidateMemberEditability,
    teamProfileReadyMemberIds,
    invalidateTeamProfileReadiness,
    refreshMemberSmsEligibility,
    loading,
    serviceTimeZone,
    serviceTimeZoneStatus,
    canEditTeams,
    canEditTeam,
    candidateRosterDataReady,
    candidateRosterScopeKey,
  } =
    useTeamsPage();
  const editableTeamIds = new Set(
    pageData.teams
      .filter((team) => !team.archivedAt && canEditTeam(team.teamId))
      .map((team) => team.teamId),
  );
  const managedMemberIds = new Set(
    pageData.teams
      .filter((team) => editableTeamIds.has(team.teamId))
      .flatMap((team) => team.memberIds || []),
  );
  const canEditScopedMembers = canEditTeams || editableTeamIds.size > 0;
  const managerData = canEditTeams
    ? pageData
    : {
      ...pageData,
      teams: pageData.teams.filter((team) => editableTeamIds.has(team.teamId)),
      positions: pageData.positions.filter((position) =>
        editableTeamIds.has(position.teamId),
      ),
      teamRoles: pageData.teamRoles.filter((role) =>
        editableTeamIds.has(role.teamId),
      ),
      qualificationAreas: pageData.qualificationAreas.filter((area) =>
        editableTeamIds.has(area.teamId),
      ),
      qualificationLevels: pageData.qualificationLevels.filter((level) => {
        const area = pageData.qualificationAreas.find(
          (item) => item.areaId === level.areaId,
        );
        return area ? editableTeamIds.has(area.teamId) : false;
      }),
      members: pageData.members,
    };

  return (
    <MemberManager
      members={pageData.members}
      isLoading={loading}
      positions={canEditScopedMembers ? managerData.positions : pageData.positions}
      data={canEditScopedMembers ? managerData : pageData}
      canEdit={canEditScopedMembers}
      canEditAllTeams={canEditTeams}
      serviceTimeZone={serviceTimeZone}
      serviceTimeZoneStatus={serviceTimeZoneStatus}
      teamProfileReadyMemberIds={teamProfileReadyMemberIds}
      canManageMemberLifecycle={canEditTeams}
      candidateRosterDataReady={candidateRosterDataReady}
      candidateRosterScopeKey={candidateRosterScopeKey}
      canEditMember={(member) =>
        canEditTeams || (!member.archivedAt && managedMemberIds.has(member.memberId))
      }
      onScopedProfileSaved={(memberId) => {
        invalidateMemberEditability(memberId);
        invalidateTeamProfileReadiness(memberId);
        return reconcileTeamsProjection();
      }}
      onRosterMutationReconcile={(memberIds) => {
        memberIds.forEach((memberId) => {
          invalidateMemberEditability(memberId);
          invalidateTeamProfileReadiness(memberId);
        });
        return reconcileTeamsProjection();
      }}
      onSaved={(member, replaceId) => {
        upsertData("members", "memberId", member, replaceId);
        if (canEditTeams) return;
        if (member.archivedAt) {
          removeData("teamRosterCandidateDirectory", "memberId", member.memberId);
          return;
        }
        upsertData("teamRosterCandidateDirectory", "memberId", {
          memberId: member.memberId,
          title: member.title,
          firstName: member.firstName,
          lastName: member.lastName,
          profileImageUrl: member.profileImageUrl,
        }, replaceId);
      }}
      onIdentityChanged={() => void reconcileTeamsProjection()}
      onSmsEligibilityRefresh={refreshMemberSmsEligibility}
      onTeamSaved={(team) => upsertData("teams", "teamId", team)}
      onArchived={() => void refresh()}
      onImported={() => refresh()}
      onRemoved={(memberId) => {
        removeData("members", "memberId", memberId);
        removeData("teamRosterCandidateDirectory", "memberId", memberId);
      }}
      onSmsConsentRecorded={() => refresh()}
    />
  );
};

export default TeamsMembersPage;
