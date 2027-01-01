import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import TeamManager from "./TeamManager";
import { ToastProvider } from "../../../context/toastContext";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { TeamsNavigationGuardProvider } from "../TeamsNavigationGuardContext";
import { createTeam, updateTeam } from "../../../api/auth";
import type { TeamRecord } from "../../../api/authTypes";
import type { TeamsData } from "../types";
import { TEAMS_SECTION_PATHS } from "../teamsReturnNavigation";

jest.mock("../../../api/auth", () => ({
  archiveTeam: jest.fn(), createTeam: jest.fn(), deleteTeam: jest.fn(), updateTeam: jest.fn(),
}));
jest.mock("../../../utils/apiErrorToast", () => ({ showApiErrorToast: jest.fn() }));

const worship: TeamRecord = {
  churchId: "church-1", teamId: "team-worship", name: "Worship", memberIds: ["member-1"],
};
const data: TeamsData = {
  members: [], teamRosterCandidateDirectory: [], rosterMembersComplete: true,
  positions: [], teams: [worship], teamRoles: [], qualificationAreas: [],
  qualificationLevels: [], services: [], schedules: [], intakeForms: [],
  intakeSubmissions: [], intakeRecipients: [],
};

const LocationProbe = () => {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
};

const renderManager = ({
  canEditTeams = false,
  canEditTeam = (teamId: string) => teamId === worship.teamId,
  teams = [worship],
}: {
  canEditTeams?: boolean;
  canEditTeam?: (teamId: string) => boolean;
  teams?: TeamRecord[];
} = {}) => render(
  <MemoryRouter initialEntries={[TEAMS_SECTION_PATHS.groups]}>
    <GlobalInfoContext.Provider value={{ churchId: "church-1", churchBranding: { colors: [] } } as never}>
      <ToastProvider><TeamsNavigationGuardProvider>
        <Routes>
          <Route path={TEAMS_SECTION_PATHS.groups} element={<TeamManager
            teams={teams} positions={[]} roles={[]} qualificationAreas={[]} data={{ ...data, teams }}
            canEditTeams={canEditTeams} canEditTeam={canEditTeam}
            onSaved={jest.fn()} onArchived={jest.fn()} onRemoved={jest.fn()}
          />} />
          <Route path={TEAMS_SECTION_PATHS.members} element={<p>Members page</p>} />
        </Routes>
        <LocationProbe />
      </TeamsNavigationGuardProvider></ToastProvider>
    </GlobalInfoContext.Provider>
  </MemoryRouter>,
);

beforeEach(() => {
  jest.mocked(createTeam).mockReset();
  jest.mocked(updateTeam).mockReset();
});

it("shows the current count and a guarded Manage members link for an editable team", async () => {
  const user = userEvent.setup();
  renderManager();
  await user.click(screen.getByRole("button", { name: "Edit Worship" }));
  expect(screen.getByText("1 member", { exact: false })).toBeInTheDocument();
  const link = screen.getByRole("link", { name: /Manage members/ });
  expect(link).toHaveAttribute("href", `${TEAMS_SECTION_PATHS.members}?filterTeamId=${worship.teamId}`);
  await user.type(screen.getByLabelText(/^Description/i), "Unsaved team settings");
  await user.click(link);
  expect(screen.getByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Stay" }));
  expect(screen.getByLabelText(/^Description/i)).toHaveValue("Unsaved team settings");
  expect(screen.getByTestId("location")).toHaveTextContent(TEAMS_SECTION_PATHS.groups);
});

it("saves settings without membership fields and makes the persisted new team manageable", async () => {
  const user = userEvent.setup();
  const created: TeamRecord = { churchId: "church-1", teamId: "new-team", name: "New team", memberIds: [] };
  jest.mocked(createTeam).mockResolvedValue({ success: true, team: created } as never);
  renderManager({ canEditTeams: true, canEditTeam: () => true, teams: [] });
  await user.click(screen.getAllByRole("button", { name: "Create team" })[0]);
  await user.type(screen.getByLabelText(/^Name:?$/), "New team");
  await user.click(screen.getAllByRole("button", { name: "Create team" })[1]);
  await waitFor(() => expect(createTeam).toHaveBeenCalledTimes(1));
  expect(createTeam).toHaveBeenCalledWith("church-1", expect.objectContaining({ memberIds: [] }));
  await user.click(screen.getByRole("link", { name: /Manage members/ }));
  expect(screen.getByText("Members page")).toBeInTheDocument();
  expect(screen.getByTestId("location")).toHaveTextContent(`filterTeamId=${created.teamId}`);
});

it("does not offer roster navigation for read-only teams", async () => {
  renderManager({ canEditTeam: () => false });
  expect(screen.queryByRole("link", { name: /Manage members/ })).not.toBeInTheDocument();
});
