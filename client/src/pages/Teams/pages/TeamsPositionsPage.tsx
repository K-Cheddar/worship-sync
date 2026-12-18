import PositionManager from "../managers/PositionManager";
import { useTeamsPage } from "../TeamsPageContext";
import { useTeamLeadershipAssignmentIndex } from "../hooks/useTeamLeadershipAssignmentIndex";

const TeamsPositionsPage = () => {
  const { pageData, upsertData, removeData, reorderPositions, refresh, canEditTeam } =
    useTeamsPage();
  const leadershipAssignments = useTeamLeadershipAssignmentIndex();

  return (
    <PositionManager
      positions={pageData.positions}
      teams={pageData.teams}
      data={pageData}
      canEditTeam={canEditTeam}
      leadershipAssignments={leadershipAssignments}
      onSaved={(position, replaceId) =>
        upsertData("positions", "positionId", position, replaceId)
      }
      onArchived={() => void refresh()}
      onImported={() => refresh()}
      onRemoved={(positionId) =>
        removeData("positions", "positionId", positionId)
      }
      onReordered={(teamId, orderedPositionIds) =>
        void reorderPositions(teamId, orderedPositionIds)
      }
    />
  );
};

export default TeamsPositionsPage;
