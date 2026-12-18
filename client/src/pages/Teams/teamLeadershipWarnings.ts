import type { TeamLeadershipDirectoryAssignment, TeamLeadershipScope } from "../../api/authTypes";

export const countLeadershipAssignmentsForScopes = (
  assignments: TeamLeadershipDirectoryAssignment[] | null | undefined,
  scopes: TeamLeadershipScope[],
) => {
  if (!assignments) return null;
  const scopeKeys = new Set(scopes.map((scope) => `${scope.type}:${scope.id}`));
  return assignments.filter(({ scope }) => scopeKeys.has(`${scope.type}:${scope.id}`)).length;
};

export const leadershipResourceChangeWarning = (
  action: "archived" | "deleted",
  resourceName: string,
  assignmentCount: number | null,
) => {
  if (assignmentCount === 0) return null;
  if (assignmentCount === null) {
    return `Any leadership assignments tied to this ${resourceName} will stop granting access when it is ${action}. Review the Leadership page if leaders have been assigned here.`;
  }
  return `${assignmentCount} active leadership ${assignmentCount === 1 ? "assignment" : "assignments"} will stop granting access when this ${resourceName} is ${action}. Review the Leadership page after continuing.`;
};
