import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TeamLeadershipDirectoryResponse } from "../../../api/authTypes";
import TeamsLeadershipPage from "./TeamsLeadershipPage";

const mockTeamsPage = {
  churchId: "church-1",
  loading: false,
  canManageTeamLeadership: true,
  refresh: jest.fn(),
  pageData: {
    teams: [{ teamId: "team-1", churchId: "church-1", name: "Northside", memberIds: [] }],
    teamCategories: [{ categoryId: "category-1", churchId: "church-1", teamId: "team-1", name: "Camera", order: 1, status: "active", revision: 1 }],
    positions: [{ positionId: "position-1", churchId: "church-1", teamId: "team-1", categoryId: "category-1", name: "Camera 1", order: 1 }],
    truncated: false,
  },
};

const mockListDirectory = jest.fn();
const mockListChurchMembers = jest.fn();
const mockGetAssignments = jest.fn();
const mockMutateAssignment = jest.fn();
const mockShowToast = jest.fn();

jest.mock("../../../api/auth", () => ({
  AuthApiError: class MockAuthApiError extends Error {
    status: number;

    constructor(message: string, options: { status: number }) {
      super(message);
      this.status = options.status;
    }
  },
  listTeamLeadershipDirectory: (...args: unknown[]) => mockListDirectory(...args),
  listChurchMembers: (...args: unknown[]) => mockListChurchMembers(...args),
  getTeamLeadershipAssignments: (...args: unknown[]) => mockGetAssignments(...args),
  mutateTeamLeadershipAssignment: (...args: unknown[]) => mockMutateAssignment(...args),
}));

jest.mock("../TeamsPageContext", () => ({
  useTeamsPage: () => mockTeamsPage,
}));

jest.mock("../../../context/toastContext", () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

const member = {
  membershipId: "church-1_maya",
  churchId: "church-1",
  userId: "maya-user",
  status: "active",
  user: { uid: "maya-user", email: "maya@example.test", displayName: "Maya Chen" },
};

const assignment = {
  membershipId: member.membershipId,
  permissionsRevision: 3,
  assignmentId: "camera-lead-1",
  presetId: "category-leader",
  presetVersion: 2,
  scope: { type: "category" as const, id: "category-1" },
  assignmentFingerprint: "a".repeat(64),
  grantCount: 14,
};

const emptyDirectory: TeamLeadershipDirectoryResponse = {
  churchId: "church-1",
  eligibleMemberships: [{ membershipId: member.membershipId, permissionsRevision: 2 }],
  assignments: [],
};

const teamAssignment = {
  ...assignment,
  assignmentId: "team-lead-1",
  presetId: "team-leader" as const,
  scope: { type: "team" as const, id: "team-1" },
  grantCount: 17,
};

const memberDetail = {
  membershipId: member.membershipId,
  permissionsRevision: 3,
  assignments: [{
    assignmentId: assignment.assignmentId,
    presetId: assignment.presetId,
    presetVersion: 2,
    scope: assignment.scope,
    active: true,
    grants: [{ capability: "teams.qualifications.manage", scope: assignment.scope }],
    assignmentFingerprint: assignment.assignmentFingerprint,
    grantCount: 14,
    effectiveGrantCount: 14,
  }],
  effectiveAccess: [{
    capability: "teams.qualifications.manage",
    scope: assignment.scope,
    grantCount: 1,
    leadershipAssignmentIds: [assignment.assignmentId],
    directGrantIds: [],
  }],
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

const setupApi = (directories: TeamLeadershipDirectoryResponse[] = [emptyDirectory]) => {
  mockListDirectory.mockReset();
  mockListDirectory.mockImplementation(() => Promise.resolve(directories.shift() || emptyDirectory));
  mockListChurchMembers.mockReset().mockResolvedValue({ success: true, members: [member] });
  mockGetAssignments.mockReset().mockResolvedValue(memberDetail);
  mockMutateAssignment.mockReset().mockImplementation(async (_churchId, _membershipId, body) => ({
    success: true,
    status: "committed",
    assignmentId: body.assignmentId,
    action: body.action,
    presetId: body.presetId || null,
    scope: body.scope || null,
    grantCount: body.action === "assign" ? 14 : 0,
    permissionsRevision: body.expectedPermissionRevision + 1,
    assignmentFingerprint: assignment.assignmentFingerprint,
    eventId: "outbox-1",
    auditEventId: "audit-1",
  }));
  mockShowToast.mockReset();
  mockTeamsPage.churchId = "church-1";
  mockTeamsPage.canManageTeamLeadership = true;
  mockTeamsPage.refresh.mockReset();
  mockTeamsPage.pageData.teams = [{ teamId: "team-1", churchId: "church-1", name: "Northside", memberIds: [] }];
};

describe("TeamsLeadershipPage", () => {
  beforeEach(() => setupApi());

  it("loads the shared scope index and fetches access for the selected leader", async () => {
    setupApi([{
      ...emptyDirectory,
      assignments: [teamAssignment],
    }]);
    const user = userEvent.setup();
    render(<TeamsLeadershipPage />);

    expect(await screen.findByRole("button", { name: /Maya Chen Team Leader/ })).toBeInTheDocument();
    expect(await screen.findByText("Capabilities by scope")).toBeInTheDocument();
    expect(mockListDirectory).toHaveBeenCalledTimes(1);
    expect(mockListChurchMembers).toHaveBeenCalledTimes(1);
    expect(mockGetAssignments).toHaveBeenCalledTimes(1);
    expect(mockGetAssignments).toHaveBeenCalledWith("church-1", member.membershipId);
    await user.click(screen.getByRole("button", { name: /Maya Chen Team Leader/ }));
    expect(mockGetAssignments).toHaveBeenCalledTimes(1);
  });

  it("does not reuse a prior church's access response when membership IDs match", async () => {
    const oldChurchDetail = deferred<typeof memberDetail>();
    const newChurchDetail = {
      ...memberDetail,
      effectiveAccess: [{
        capability: "teams.schedule.publish",
        scope: { type: "team" as const, id: "team-1" },
        grantCount: 1,
        leadershipAssignmentIds: ["team-lead-1"],
        directGrantIds: [],
      }],
    };
    setupApi([{
      ...emptyDirectory,
      assignments: [assignment],
    }]);
    mockGetAssignments
      .mockReset()
      .mockReturnValueOnce(oldChurchDetail.promise)
      .mockResolvedValueOnce(newChurchDetail);
    const { rerender } = render(<TeamsLeadershipPage />);

    await waitFor(() => expect(mockGetAssignments).toHaveBeenCalledWith("church-1", member.membershipId));
    mockTeamsPage.churchId = "church-2";
    mockListDirectory.mockResolvedValueOnce({
      ...emptyDirectory,
      churchId: "church-2",
      assignments: [assignment],
    });
    rerender(<TeamsLeadershipPage />);

    expect(await screen.findByText("Publish schedules")).toBeInTheDocument();
    await act(async () => {
      oldChurchDetail.resolve(memberDetail);
      await oldChurchDetail.promise;
    });
    expect(screen.getByText("Publish schedules")).toBeInTheDocument();
    expect(mockGetAssignments).toHaveBeenLastCalledWith("church-2", member.membershipId);
  });

  it("warns that archived leadership assignments no longer grant active scope", async () => {
    setupApi([{
      ...emptyDirectory,
      assignments: [teamAssignment],
    }]);
    Object.assign(mockTeamsPage.pageData.teams[0], { archivedAt: "2026-12-10T00:00:00.000Z" });
    const user = userEvent.setup();
    render(<TeamsLeadershipPage />);

    await user.click(await screen.findByRole("button", { name: "Show archived" }));
    expect(await screen.findByText(
      "This scope is archived or moved. Its leadership grants no longer match an active resource. Remove old assignments here.",
    )).toBeInTheDocument();
  });

  it("saves multiple scopes sequentially with the latest permission revision", async () => {
    setupApi([emptyDirectory, {
      ...emptyDirectory,
      eligibleMemberships: [{ membershipId: member.membershipId, permissionsRevision: 4 }],
      assignments: [
        { ...assignment, assignmentId: "team-lead-1", presetId: "team-leader", scope: { type: "team", id: "team-1" } },
        assignment,
      ],
    }]);
    const user = userEvent.setup();
    render(<TeamsLeadershipPage />);

    await user.click(await screen.findByRole("button", { name: "Assign leader" }));
    await user.click(screen.getByRole("button", { name: /Maya Chen/ }));
    const scopeCheckboxes = await screen.findAllByRole("checkbox");
    expect(scopeCheckboxes).toHaveLength(3);
    await user.click(scopeCheckboxes[1]);
    expect(screen.getByRole("button", { name: "Assign 2 scopes" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Assign 2 scopes" }));

    await waitFor(() => expect(mockMutateAssignment).toHaveBeenCalledTimes(2));
    expect(mockMutateAssignment).toHaveBeenNthCalledWith(1, "church-1", member.membershipId, expect.objectContaining({
      action: "assign",
      presetId: "team-leader",
      scope: { type: "team", id: "team-1" },
      expectedPermissionRevision: 2,
    }));
    expect(mockMutateAssignment).toHaveBeenNthCalledWith(2, "church-1", member.membershipId, expect.objectContaining({
      action: "assign",
      presetId: "category-leader",
      scope: { type: "category", id: "category-1" },
      expectedPermissionRevision: 3,
    }));
    expect(mockListDirectory).toHaveBeenCalledTimes(2);
  });

  it("reports partial saves and retries only the failed and unattempted scopes", async () => {
    setupApi([emptyDirectory]);
    mockMutateAssignment
      .mockResolvedValueOnce({
        success: true,
        status: "committed",
        assignmentId: "saved-team",
        action: "assign",
        presetId: "team-leader",
        scope: { type: "team", id: "team-1" },
        grantCount: 17,
        permissionsRevision: 3,
        assignmentFingerprint: "b".repeat(64),
        eventId: "outbox-team",
        auditEventId: "audit-team",
      })
      .mockRejectedValueOnce(Object.assign(new Error("Request timed out."), { status: 503 }))
      .mockResolvedValueOnce({
        success: true,
        status: "already-applied",
        assignmentId: "saved-category",
        action: "assign",
        presetId: "category-leader",
        scope: { type: "category", id: "category-1" },
        grantCount: 14,
        permissionsRevision: 3,
        assignmentFingerprint: "c".repeat(64),
        eventId: "outbox-category",
        auditEventId: "audit-category",
      });
    const user = userEvent.setup();
    render(<TeamsLeadershipPage />);

    await user.click(await screen.findByRole("button", { name: "Assign leader" }));
    await user.click(screen.getByRole("button", { name: /Maya Chen/ }));
    const scopeCheckboxes = await screen.findAllByRole("checkbox");
    await user.click(scopeCheckboxes[1]);
    await user.click(scopeCheckboxes[2]);
    await user.click(screen.getByRole("button", { name: "Assign 3 scopes" }));

    const feedback = await screen.findByRole("alert");
    expect(feedback).toHaveTextContent("Saved: Northside.");
    expect(feedback).toHaveTextContent("Failed or needs confirmation: Camera");
    expect(feedback).toHaveTextContent("Not attempted: Camera 1.");
    expect(mockMutateAssignment).toHaveBeenCalledTimes(2);

    const failedOperationId = mockMutateAssignment.mock.calls[1][2].operationId;
    await user.click(screen.getByRole("button", { name: "Assign 2 scopes" }));
    await waitFor(() => expect(mockMutateAssignment).toHaveBeenCalledTimes(4));

    expect(mockMutateAssignment.mock.calls[2][2].scope).toEqual({ type: "category", id: "category-1" });
    expect(mockMutateAssignment.mock.calls[2][2].operationId).toBe(failedOperationId);
    expect(mockMutateAssignment.mock.calls[3][2].scope).toEqual({ type: "position", id: "position-1" });
    expect(mockMutateAssignment.mock.calls[3][2].operationId).not.toBe(failedOperationId);
  });

  it("stops a multi-scope save when the church changes during a request", async () => {
    const firstMutation = deferred<{
      success: boolean;
      status: string;
      assignmentId: string;
      action: string;
      presetId: string;
      scope: { type: "team"; id: string };
      grantCount: number;
      permissionsRevision: number;
      assignmentFingerprint: string;
      eventId: string;
      auditEventId: string;
    }>();
    setupApi([emptyDirectory]);
    mockMutateAssignment.mockReturnValueOnce(firstMutation.promise);
    const user = userEvent.setup();
    const { rerender } = render(<TeamsLeadershipPage />);

    await user.click(await screen.findByRole("button", { name: "Assign leader" }));
    await user.click(screen.getByRole("button", { name: /Maya Chen/ }));
    const scopeCheckboxes = await screen.findAllByRole("checkbox");
    await user.click(scopeCheckboxes[1]);
    await user.click(screen.getByRole("button", { name: "Assign 2 scopes" }));
    await waitFor(() => expect(mockMutateAssignment).toHaveBeenCalledTimes(1));

    mockTeamsPage.churchId = "church-2";
    rerender(<TeamsLeadershipPage />);
    await act(async () => {
      firstMutation.resolve({
        success: true,
        status: "committed",
        assignmentId: "lead-ui-1",
        action: "assign",
        presetId: "team-leader",
        scope: { type: "team", id: "team-1" },
        grantCount: 14,
        permissionsRevision: 3,
        assignmentFingerprint: assignment.assignmentFingerprint,
        eventId: "outbox-2",
        auditEventId: "audit-2",
      });
      await firstMutation.promise;
    });

    expect(mockMutateAssignment).toHaveBeenCalledTimes(1);
    expect(mockMutateAssignment).toHaveBeenCalledWith("church-1", member.membershipId, expect.any(Object));
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it("removes one assignment and keeps the other permissions covered by the confirmation", async () => {
    setupApi([{
      ...emptyDirectory,
      eligibleMemberships: [{ membershipId: member.membershipId, permissionsRevision: 3 }],
      assignments: [teamAssignment, assignment],
    }, emptyDirectory]);
    const user = userEvent.setup();
    render(<TeamsLeadershipPage />);

    await user.click(await screen.findByRole("button", { name: /Remove Maya Chen as Team Leader from Northside/ }));
    expect(await screen.findByRole("heading", { name: "Remove leadership assignment" })).toBeInTheDocument();
    expect(screen.getByText("Other leadership assignments for this person remain active.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove assignment" }));

    await waitFor(() => expect(mockMutateAssignment).toHaveBeenCalledTimes(1));
    expect(mockMutateAssignment).toHaveBeenCalledWith("church-1", member.membershipId, expect.objectContaining({
      action: "remove",
      assignmentId: teamAssignment.assignmentId,
      expectedPermissionRevision: 3,
      expectedAssignmentFingerprint: teamAssignment.assignmentFingerprint,
    }));
  });

  it("reuses the same removal operation ID when retrying an uncertain failure", async () => {
    setupApi([{
      ...emptyDirectory,
      eligibleMemberships: [{ membershipId: member.membershipId, permissionsRevision: 3 }],
      assignments: [teamAssignment],
    }]);
    mockMutateAssignment.mockRejectedValueOnce(Object.assign(new Error("Request timed out."), { status: 503 }));
    const user = userEvent.setup();
    render(<TeamsLeadershipPage />);

    await user.click(await screen.findByRole("button", { name: /Remove Maya Chen as Team Leader from Northside/ }));
    await user.click(screen.getByRole("button", { name: "Remove assignment" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Request timed out.");
    await user.click(screen.getByRole("button", { name: "Remove assignment" }));

    await waitFor(() => expect(mockMutateAssignment).toHaveBeenCalledTimes(2));
    const firstOperationId = mockMutateAssignment.mock.calls[0][2].operationId;
    const retryOperationId = mockMutateAssignment.mock.calls[1][2].operationId;
    expect(firstOperationId).toBeTruthy();
    expect(retryOperationId).toBe(firstOperationId);
  });

  it("does not request leadership data for a non-admin session", () => {
    mockTeamsPage.canManageTeamLeadership = false;
    render(<TeamsLeadershipPage />);

    expect(screen.getByText("Only church administrators can manage team leadership.")).toBeInTheDocument();
    expect(mockListDirectory).not.toHaveBeenCalled();
    expect(mockListChurchMembers).not.toHaveBeenCalled();
  });
});
