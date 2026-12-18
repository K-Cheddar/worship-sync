import { useEffect, useState } from "react";
import { listTeamLeadershipDirectory } from "../../../api/auth";
import type { TeamLeadershipDirectoryAssignment } from "../../../api/authTypes";
import { useTeamsPage } from "../TeamsPageContext";

type IndexState = {
  churchId: string;
  assignments: TeamLeadershipDirectoryAssignment[] | null;
};

export const useTeamLeadershipAssignmentIndex = () => {
  const { churchId, canManageTeamLeadership } = useTeamsPage();
  const [state, setState] = useState<IndexState>({ churchId: "", assignments: null });

  useEffect(() => {
    if (!churchId || !canManageTeamLeadership) {
      setState({ churchId, assignments: null });
      return;
    }

    let current = true;
    setState({ churchId, assignments: null });
    listTeamLeadershipDirectory(churchId)
      .then((directory) => {
        if (current) setState({ churchId, assignments: directory.assignments });
      })
      .catch(() => {
        if (current) setState({ churchId, assignments: null });
      });

    return () => { current = false; };
  }, [canManageTeamLeadership, churchId]);

  return state.churchId === churchId ? state.assignments : null;
};
