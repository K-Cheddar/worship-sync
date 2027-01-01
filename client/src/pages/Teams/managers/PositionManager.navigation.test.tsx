import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import PositionManager from "./PositionManager";
import { ToastProvider } from "../../../context/toastContext";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { TeamsNavigationGuardProvider } from "../TeamsNavigationGuardContext";
import {
  createTeamPosition,
  getServiceEquipment,
  getServicePlanMicrophones,
  updateTeamPosition,
} from "../../../api/auth";
import type { TeamPosition, TeamQualificationArea, TeamRecord } from "../../../api/authTypes";
import type { TeamsData } from "../types";
import { buildGroupsReturnTo, TEAMS_POSITION_EDIT_SEARCH_PARAM, TEAMS_RETURN_STORAGE_KEY, TEAMS_SECTION_PATHS } from "../teamsReturnNavigation";

jest.mock("../../../api/auth", () => ({
  AuthApiError: class AuthApiError extends Error {},
  archiveTeamPosition: jest.fn(),
  createTeamPosition: jest.fn(),
  deleteTeamPosition: jest.fn(),
  getServicePlanMicrophones: jest.fn().mockResolvedValue({ microphones: [] }),
  getServiceEquipment: jest.fn().mockResolvedValue({ equipment: [] }),
  updateTeamPosition: jest.fn(),
}));

const team: TeamRecord = {
  churchId: "church-1",
  teamId: "team-worship",
  name: "Worship",
  memberIds: [],
};
const position: TeamPosition = {
  churchId: "church-1",
  teamId: team.teamId,
  positionId: "position-vocal",
  name: "Vocal",
  description: "Lead singing",
};
const data: TeamsData = {
  members: [], teamRosterCandidateDirectory: [], rosterMembersComplete: true,
  positions: [position], teams: [team], teamRoles: [],
  qualificationAreas: [], qualificationLevels: [], services: [], schedules: [],
  intakeForms: [], intakeSubmissions: [], intakeRecipients: [],
};
const returnTo = buildGroupsReturnTo(team.teamId);
const avTeam: TeamRecord = {
  churchId: "church-1", teamId: "team-av", name: "AV", memberIds: [],
};
const avPosition: TeamPosition = {
  churchId: "church-1", teamId: avTeam.teamId,
  positionId: "position-camera", name: "Camera",
};
const worshipSecondPosition: TeamPosition = {
  ...position, positionId: "position-vocal-2", name: "Keys",
};

const renderScopedManager = (
  positions: TeamPosition[],
  teams: TeamRecord[],
  initialEntry: string = TEAMS_SECTION_PATHS.positions,
  editableTeamIds: string[] = [team.teamId],
  qualificationAreas: TeamQualificationArea[] = [],
) => render(
  <MemoryRouter initialEntries={[initialEntry]}>
    <GlobalInfoContext.Provider value={{ churchId: "church-1" } as never}>
      <ToastProvider>
        <TeamsNavigationGuardProvider>
          <PositionManager
            positions={positions} teams={teams} data={{ ...data, positions, teams, qualificationAreas }}
            canEditTeam={(teamId) => editableTeamIds.includes(teamId)}
            onSaved={jest.fn()} onArchived={jest.fn()} onRemoved={jest.fn()} onReordered={jest.fn()}
          />
        </TeamsNavigationGuardProvider>
      </ToastProvider>
    </GlobalInfoContext.Provider>
  </MemoryRouter>,
);

const LocationProbe = () => {
  const location = useLocation();
  return <output data-testid="location">{JSON.stringify({ pathname: location.pathname, state: location.state })}</output>;
};

const renderManager = () => render(
  <MemoryRouter initialEntries={[{ pathname: TEAMS_SECTION_PATHS.positions, state: { teamsReturnTo: returnTo } }]}>
    <GlobalInfoContext.Provider value={{ churchId: "church-1" } as never}>
      <ToastProvider>
        <TeamsNavigationGuardProvider>
          <PositionManager
            positions={[position]} teams={[team]} data={data} canEditTeam={() => true}
            onSaved={jest.fn()} onArchived={jest.fn()} onRemoved={jest.fn()} onReordered={jest.fn()}
          />
          <LocationProbe />
        </TeamsNavigationGuardProvider>
      </ToastProvider>
    </GlobalInfoContext.Provider>
  </MemoryRouter>,
);

beforeEach(() => {
  jest.mocked(createTeamPosition).mockReset();
  jest.mocked(updateTeamPosition).mockReset();
  jest.mocked(getServicePlanMicrophones).mockResolvedValue({ microphones: [] } as never);
});

afterEach(() => sessionStorage.removeItem(TEAMS_RETURN_STORAGE_KEY));

describe("PositionManager return navigation", () => {
  it("closes an individual position editor and stays on the selected team's Positions page", async () => {
    const user = userEvent.setup();
    renderManager();

    await user.click(screen.getByText("Vocal"));
    await user.click(screen.getAllByRole("button", { name: "Close" }).at(-1)!);

    expect(screen.getByRole("heading", { name: "Positions" })).toBeInTheDocument();
    expect(screen.getByText("Vocal")).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent(TEAMS_SECTION_PATHS.positions);
    expect(screen.getAllByRole("button", { name: "Back to teams" })).not.toHaveLength(0);
  });

  it("keeps a direct Positions visit on the page when the editor closes", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={[TEAMS_SECTION_PATHS.positions]}>
        <GlobalInfoContext.Provider value={{ churchId: "church-1" } as never}>
          <ToastProvider>
            <TeamsNavigationGuardProvider>
              <PositionManager
                positions={[position]} teams={[team]} data={data} canEditTeam={() => true}
                onSaved={jest.fn()} onArchived={jest.fn()} onRemoved={jest.fn()} onReordered={jest.fn()}
              />
              <LocationProbe />
            </TeamsNavigationGuardProvider>
          </ToastProvider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await user.click(screen.getByText("Vocal"));
    await user.click(screen.getAllByRole("button", { name: "Close" }).at(-1)!);

    expect(screen.getByRole("heading", { name: "Positions" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent(TEAMS_SECTION_PATHS.positions);
    expect(screen.queryByRole("button", { name: "Back to teams" })).not.toBeInTheDocument();
  });

  it("prompts before discarding a dirty position when its editor closes", async () => {
    const user = userEvent.setup();
    renderManager();

    await user.click(screen.getByText("Vocal"));
    await user.clear(screen.getByLabelText(/^Name:?$/));
    await user.type(screen.getByLabelText(/^Name:?$/), "Unsaved Vocal");
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent(TEAMS_SECTION_PATHS.positions);
    await user.click(screen.getByRole("button", { name: "Stay" }));
    expect(screen.getByLabelText(/^Name:?$/)).toHaveValue("Unsaved Vocal");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Discard changes" }));

    expect(screen.getByRole("heading", { name: "Positions" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent(TEAMS_SECTION_PATHS.positions);
  });

  it("keeps an edited position open and returns with restore state only on Back", async () => {
    const user = userEvent.setup();
    jest.mocked(updateTeamPosition).mockResolvedValue({ success: true, position: { ...position, name: "Lead Vocal" } } as never);
    renderManager();

    await user.click(screen.getByText("Vocal"));
    await user.clear(screen.getByLabelText(/^Name:?$/));
    await user.type(screen.getByLabelText(/^Name:?$/), "Lead Vocal");
    await user.click(screen.getByRole("button", { name: "Save position" }));

    await waitFor(() => expect(updateTeamPosition).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("heading", { name: "Edit position" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Back to teams" })).not.toHaveLength(0);
    expect(screen.getByTestId("location")).toHaveTextContent(TEAMS_SECTION_PATHS.positions);
    await user.click(screen.getAllByRole("button", { name: "Back to teams" }).at(-1)!);

    expect(screen.getByTestId("location")).toHaveTextContent(JSON.stringify({
      pathname: TEAMS_SECTION_PATHS.groups,
      state: { teamsRestore: returnTo.restore },
    }));
  });

  it("uses the persisted identity after create so another Save updates", async () => {
    const user = userEvent.setup();
    const created = { ...position, positionId: "position-created", name: "New Position", description: "" };
    jest.mocked(createTeamPosition).mockResolvedValue({ success: true, position: created } as never);
    jest.mocked(updateTeamPosition).mockResolvedValue({ success: true, position: { ...created, name: "Renamed" } } as never);
    renderManager();

    await user.click(screen.getAllByRole("button", { name: "Create position" })[0]);
    await user.type(screen.getByLabelText(/^Name:?$/), "New Position");
    await user.click(screen.getAllByRole("button", { name: "Create position" })[1]);
    await waitFor(() => expect(createTeamPosition).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("heading", { name: "Edit position" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Team:" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Team:" })).toHaveTextContent("Worship");
    expect(screen.getByRole("button", { name: "Saved" })).toBeDisabled();

    await user.clear(screen.getByLabelText(/^Name:?$/));
    await user.type(screen.getByLabelText(/^Name:?$/), "Renamed");
    expect(screen.getByRole("button", { name: "Save position" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save position" }));
    await waitFor(() => expect(updateTeamPosition).toHaveBeenCalledWith("church-1", created.positionId, expect.anything()));
    expect(createTeamPosition).toHaveBeenCalledTimes(1);

    await user.type(screen.getByLabelText(/^Description:?$/), "Updated after saving");
    await user.click(screen.getAllByRole("button", { name: "Back to teams" }).at(-1)!);
    expect(screen.getByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
  }, 20_000);

  it("rebases a normalized position name from the server and stays clean", async () => {
    const user = userEvent.setup();
    jest.mocked(updateTeamPosition).mockResolvedValue({
      success: true,
      position: { ...position, name: "Lead Vocal" },
    } as never);
    renderManager();

    await user.click(screen.getByText("Vocal"));
    await user.clear(screen.getByLabelText(/^Name:?$/));
    await user.type(screen.getByLabelText(/^Name:?$/), " Lead Vocal ");
    await user.click(screen.getByRole("button", { name: "Save position" }));

    await waitFor(() => expect(updateTeamPosition).toHaveBeenCalledWith(
      "church-1", position.positionId, expect.objectContaining({ name: "Lead Vocal" }),
    ));
    expect(screen.getByLabelText(/^Name:?$/)).toHaveValue("Lead Vocal");
    await user.click(screen.getAllByRole("button", { name: "Back to teams" }).at(-1)!);
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).not.toBeInTheDocument();
  });

  it("keeps AV visible and read-only while create defaults to Worship", async () => {
    const user = userEvent.setup();
    const created = { ...position, positionId: "new-worship-position", name: "New keys" };
    jest.mocked(createTeamPosition).mockResolvedValue({ success: true, position: created } as never);
    renderScopedManager([avPosition, position], [avTeam, team]);

    expect(screen.getByRole("button", { name: "Edit Vocal" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit Camera" })).not.toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Create position" })[0]);
    expect(screen.getAllByText("Worship", { exact: true })).not.toHaveLength(0);
    await user.type(screen.getByLabelText(/^Name:?$/), "New keys");
    await user.click(screen.getAllByRole("button", { name: "Create position" }).at(-1)!);

    await waitFor(() => expect(createTeamPosition).toHaveBeenCalledWith("church-1", expect.objectContaining({ teamId: team.teamId })));
  });

  it("requires a team choice when multiple teams are manageable without context", async () => {
    const user = userEvent.setup();
    renderScopedManager([position, avPosition], [team, avTeam], TEAMS_SECTION_PATHS.positions, [team.teamId, avTeam.teamId]);

    await user.click(screen.getAllByRole("button", { name: "Create position" })[0]);

    expect(screen.getByRole("combobox", { name: "Team:" })).toHaveTextContent("Select a team");
    expect(screen.getAllByRole("button", { name: "Create position" }).at(-1)).toBeDisabled();
  });

  it("uses an explicitly scoped team and submits the selected team ID", async () => {
    const user = userEvent.setup();
    jest.mocked(createTeamPosition).mockResolvedValue({
      success: true,
      position: { ...avPosition, positionId: "position-new-av", name: "Camera Op" },
    } as never);
    renderScopedManager(
      [position, avPosition],
      [team, avTeam],
      `${TEAMS_SECTION_PATHS.positions}?teamId=${avTeam.teamId}`,
      [team.teamId, avTeam.teamId],
    );

    await user.click(screen.getAllByRole("button", { name: "Create position" })[0]);
    expect(screen.getByRole("combobox", { name: "Team:" })).toHaveTextContent("AV");
    await user.type(screen.getByLabelText(/^Name:?$/), "Camera Op");
    await user.click(screen.getAllByRole("button", { name: "Create position" }).at(-1)!);

    await waitFor(() => expect(createTeamPosition).toHaveBeenCalledWith(
      "church-1",
      expect.objectContaining({ teamId: avTeam.teamId, name: "Camera Op" }),
    ));
  });

  it("uses the only team selected in the Positions list filter", async () => {
    const user = userEvent.setup();
    renderScopedManager([position, avPosition], [team, avTeam], TEAMS_SECTION_PATHS.positions, [team.teamId, avTeam.teamId]);

    await user.click(screen.getByRole("button", { name: "Filter positions" }));
    await user.click(screen.getByRole("checkbox", { name: "AV" }));
    await user.click(screen.getAllByRole("button", { name: "Create position" })[0]);

    expect(screen.getByRole("combobox", { name: "Team:" })).toHaveTextContent("AV");
  });

  it("requires a choice when the list filter has multiple teams selected", async () => {
    const user = userEvent.setup();
    renderScopedManager([position, avPosition], [team, avTeam], TEAMS_SECTION_PATHS.positions, [team.teamId, avTeam.teamId]);

    await user.click(screen.getByRole("button", { name: "Filter positions" }));
    await user.click(screen.getByRole("checkbox", { name: "Worship" }));
    await user.click(screen.getByRole("checkbox", { name: "AV" }));
    await user.click(screen.getAllByRole("button", { name: "Create position" })[0]);

    expect(screen.getByRole("combobox", { name: "Team:" })).toHaveTextContent("Select a team");
  });

  it("keeps list filters unchanged and explains when a created position is filtered out", async () => {
    const user = userEvent.setup();
    jest.mocked(createTeamPosition).mockResolvedValue({
      success: true,
      position: { ...avPosition, positionId: "position-hidden", name: "Camera Op" },
    } as never);
    renderScopedManager([position, avPosition], [team, avTeam], TEAMS_SECTION_PATHS.positions, [team.teamId, avTeam.teamId]);

    await user.click(screen.getByRole("button", { name: "Filter positions" }));
    await user.click(screen.getByRole("checkbox", { name: "Worship" }));
    await user.click(screen.getAllByRole("button", { name: "Create position" })[0]);
    await user.type(screen.getByLabelText(/^Name:?$/), "Camera Op");
    await user.click(screen.getByRole("combobox", { name: "Team:" }));
    await user.click(screen.getByRole("option", { name: "AV" }));
    await user.click(screen.getAllByRole("button", { name: "Create position" }).at(-1)!);

    expect(await screen.findByText("Position created, but hidden by the current filters.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filter positions, 1 selected" })).toBeInTheDocument();
  });

  it("preserves draft text and changes the creation team through the selector", async () => {
    const user = userEvent.setup();
    jest.mocked(createTeamPosition).mockResolvedValue({
      success: true,
      position: { ...avPosition, positionId: "position-new-av", name: "Camera Op" },
    } as never);
    renderScopedManager([position, avPosition], [team, avTeam], TEAMS_SECTION_PATHS.positions, [team.teamId, avTeam.teamId]);

    await user.click(screen.getAllByRole("button", { name: "Create position" })[0]);
    await user.type(screen.getByLabelText(/^Name:?$/), "Camera Op");
    await user.click(screen.getByRole("combobox", { name: "Team:" }));
    await user.click(screen.getByRole("option", { name: "AV" }));
    expect(screen.getByLabelText(/^Name:?$/)).toHaveValue("Camera Op");
    await user.click(screen.getAllByRole("button", { name: "Create position" }).at(-1)!);

    await waitFor(() => expect(createTeamPosition).toHaveBeenCalledWith(
      "church-1",
      expect.objectContaining({ teamId: avTeam.teamId, name: "Camera Op" }),
    ));
  });

  it("keeps the selected team and draft after a failed save so the user can retry", async () => {
    const user = userEvent.setup();
    jest.mocked(createTeamPosition)
      .mockRejectedValueOnce(new Error("Temporary failure"))
      .mockResolvedValueOnce({
        success: true,
        position: { ...avPosition, positionId: "position-retry", name: "Camera Op" },
      } as never);
    renderScopedManager([position, avPosition], [team, avTeam], TEAMS_SECTION_PATHS.positions, [team.teamId, avTeam.teamId]);

    await user.click(screen.getAllByRole("button", { name: "Create position" })[0]);
    await user.type(screen.getByLabelText(/^Name:?$/), "Camera Op");
    await user.click(screen.getByRole("combobox", { name: "Team:" }));
    await user.click(screen.getByRole("option", { name: "AV" }));
    await user.click(screen.getAllByRole("button", { name: "Create position" }).at(-1)!);

    await waitFor(() => expect(screen.getByRole("combobox", { name: "Team:" })).toHaveTextContent("AV"));
    expect(screen.getByLabelText(/^Name:?$/)).toHaveValue("Camera Op");
    await user.click(screen.getAllByRole("button", { name: "Create position" }).at(-1)!);

    await waitFor(() => expect(createTeamPosition).toHaveBeenCalledTimes(2));
    expect(createTeamPosition).toHaveBeenLastCalledWith(
      "church-1",
      expect.objectContaining({ teamId: avTeam.teamId, name: "Camera Op" }),
    );
  });

  it("clears team-specific qualification and equipment defaults while preserving other draft fields", async () => {
    const user = userEvent.setup();
    const worshipWithEquipment = {
      ...team,
      usesMicrophoneAssignments: true,
      usesIemAssignments: true,
    };
    const vocalArea: TeamQualificationArea = {
      churchId: "church-1", teamId: team.teamId, areaId: "area-vocal", name: "Lead vocal",
    };
    jest.mocked(getServicePlanMicrophones).mockResolvedValue({
      microphones: [{ id: "mic-1", name: "Orange", type: "handheld", color: "#ff8800" }],
    } as never);
    jest.mocked(getServiceEquipment).mockResolvedValue({
      equipment: [{ id: "iem-1", category: "iem", name: "Worship IEM" }],
    } as never);
    jest.mocked(createTeamPosition).mockResolvedValue({
      success: true,
      position: { ...avPosition, positionId: "position-switched", name: "Camera Op" },
    } as never);
    renderScopedManager(
      [position, avPosition],
      [worshipWithEquipment, avTeam],
      TEAMS_SECTION_PATHS.positions,
      [team.teamId, avTeam.teamId],
      [vocalArea],
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await user.click(screen.getAllByRole("button", { name: "Create position" })[0]);
    await user.type(screen.getByLabelText(/^Name:?$/), "Camera Op");
    await user.type(screen.getByLabelText(/^Description:?$/), "Keeps the stage cues tidy");
    await user.click(screen.getByRole("combobox", { name: "Team:" }));
    await user.click(screen.getByRole("option", { name: "Worship" }));
    await user.click(screen.getByRole("combobox", { name: "Qualification area (optional):" }));
    await user.click(screen.getByRole("option", { name: "Lead vocal" }));
    await user.click(screen.getByRole("combobox", { name: /Default microphone/ }));
    await user.click(await screen.findByRole("option", { name: "Orange" }));
    await user.click(screen.getByRole("combobox", { name: "Default IEM" }));
    await user.click(await screen.findByRole("option", { name: /Worship IEM/ }));

    await user.click(screen.getByRole("combobox", { name: "Team:" }));
    await user.click(screen.getByRole("option", { name: "AV" }));

    expect(screen.getByLabelText(/^Name:?$/)).toHaveValue("Camera Op");
    expect(screen.getByLabelText(/^Description:?$/)).toHaveValue("Keeps the stage cues tidy");
    expect(screen.queryByRole("combobox", { name: /Default microphone/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Default IEM" })).not.toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Create position" }).at(-1)!);

    await waitFor(() => expect(createTeamPosition).toHaveBeenCalledWith(
      "church-1",
      expect.objectContaining({ teamId: avTeam.teamId, name: "Camera Op" }),
    ));
    expect(createTeamPosition).toHaveBeenLastCalledWith("church-1", expect.not.objectContaining({
      qualificationAreaId: vocalArea.areaId,
      defaultMicrophoneId: "mic-1",
      defaultIemId: "iem-1",
    }));
  });

  it("does not open a read-only AV position from an edit deep link", async () => {
    renderScopedManager(
      [position, avPosition],
      [team, avTeam],
      `${TEAMS_SECTION_PATHS.positions}?${TEAMS_POSITION_EDIT_SEARCH_PARAM}=${avPosition.positionId}`,
    );

    expect(await screen.findByRole("heading", { name: "Positions" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Name:?$/)).toHaveValue("");
    expect(screen.queryByRole("heading", { name: "Edit position" })).not.toBeInTheDocument();
  });

  it("hides create and edit controls for a roster-only reader", () => {
    render(
      <MemoryRouter initialEntries={[TEAMS_SECTION_PATHS.positions]}>
        <GlobalInfoContext.Provider value={{ churchId: "church-1" } as never}>
          <ToastProvider><TeamsNavigationGuardProvider>
            <PositionManager
              positions={[position, avPosition]} teams={[team, avTeam]}
              data={{ ...data, positions: [position, avPosition], teams: [team, avTeam] }}
              canEditTeam={() => false} onSaved={jest.fn()} onArchived={jest.fn()}
              onRemoved={jest.fn()} onReordered={jest.fn()}
            />
          </TeamsNavigationGuardProvider></ToastProvider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    const list = within(screen.getByTestId("teams-create-panel-list"));
    expect(list.queryByRole("button", { name: "Create position" })).not.toBeInTheDocument();
    expect(list.queryByRole("button", { name: "Edit Vocal" })).not.toBeInTheDocument();
    expect(list.queryByRole("button", { name: "Edit Camera" })).not.toBeInTheDocument();
    expect(list.getByText("Vocal")).toBeInTheDocument();
    expect(list.getByText("Camera")).toBeInTheDocument();
  });

  it("shows reorder handles only for the selected editable team", async () => {
    const user = userEvent.setup();
    const { unmount } = renderScopedManager([position, worshipSecondPosition, avPosition], [avTeam, team]);
    await user.click(screen.getByRole("button", { name: "Filter positions" }));
    await user.click(screen.getByRole("checkbox", { name: "Worship" }));
    await user.click(screen.getAllByRole("button", { name: "Close" }).at(-1)!);
    expect(screen.getByRole("button", { name: "Drag to reorder Vocal" })).toBeInTheDocument();
    unmount();

    renderScopedManager([position, worshipSecondPosition, avPosition], [avTeam, team]);
    await user.click(screen.getByRole("button", { name: "Filter positions" }));
    await user.click(screen.getByRole("checkbox", { name: "AV" }));
    await user.click(screen.getAllByRole("button", { name: "Close" }).at(-1)!);
    expect(screen.queryByRole("button", { name: "Drag to reorder Camera" })).not.toBeInTheDocument();
  });
});
