import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AddTeamMembersDialog from "./AddTeamMembersDialog";
import { addTeamRosterMemberToTeam } from "../../../api/auth";
import type { TeamRosterCandidate, TeamRecord } from "../../../api/authTypes";

jest.mock("../../../api/auth", () => ({
  addTeamRosterMemberToTeam: jest.fn(),
}));

const team: TeamRecord = {
  churchId: "church-1", teamId: "team-1", name: "Worship", memberIds: [],
};
const candidateA: TeamRosterCandidate = { memberId: "member-a", firstName: "Avery", lastName: "Singer" };
const candidateB: TeamRosterCandidate = { memberId: "member-b", firstName: "Jordan", lastName: "Lee" };
const complete = true;

beforeEach(() => {
  jest.mocked(addTeamRosterMemberToTeam).mockReset();
});

it("shows all candidates immediately and filters locally without a result limit", async () => {
  const user = userEvent.setup();
  const members = Array.from({ length: 25 }, (_, index) => ({
    memberId: "member-" + String(index).padStart(2, "0"),
    firstName: "Member " + String(index).padStart(2, "0"),
    lastName: "Volunteer",
  }));
  render(<AddTeamMembersDialog
    open
    churchId={team.churchId}
    team={team}
    members={members}
    rosterMembersComplete={complete}
    rosterScopeKey="scope-1"
    onClose={jest.fn()}
    onAdded={jest.fn()}
    onCreateNew={jest.fn()}
  />);

  const list = screen.getByRole("list", { name: "Members available to add" });
  expect(within(list).getAllByRole("checkbox")).toHaveLength(25);
  expect(within(list).getByRole("checkbox", { name: /Member 24 Volunteer/ })).toBeInTheDocument();
  expect(within(list).getByText("Member 24 Volunteer")).toHaveStyle({ lineHeight: "1.25rem" });

  const search = screen.getByRole("textbox", { name: "Search active members" });
  expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
  await user.type(search, "mEmBeR 2");
  expect(within(list).getAllByRole("checkbox")).toHaveLength(5);
  await user.click(screen.getByRole("button", { name: "Clear search" }));
  expect(search).toHaveValue("");
  expect(within(list).getAllByRole("checkbox")).toHaveLength(25);
  expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
  expect(addTeamRosterMemberToTeam).not.toHaveBeenCalled();
});

it("preserves selection while searching and keeps failed additions selected for retry", async () => {
  const user = userEvent.setup();
  const onAdded = jest.fn();
  const onBatchAdded = jest.fn();
  const candidates = [candidateA, candidateB];
  jest.mocked(addTeamRosterMemberToTeam)
    .mockResolvedValueOnce({ team: { ...team, memberIds: [candidateA.memberId] }, member: { ...candidateA, churchId: team.churchId } } as never)
    .mockRejectedValueOnce(new Error("temporary failure"))
    .mockResolvedValueOnce({ team: { ...team, memberIds: [candidateA.memberId, candidateB.memberId] }, member: { ...candidateB, churchId: team.churchId } } as never);

  render(<AddTeamMembersDialog
    open
    churchId={team.churchId}
    team={team}
    members={candidates}
    rosterMembersComplete={complete}
    rosterScopeKey="scope-1"
    onClose={jest.fn()}
    onAdded={onAdded}
    onBatchAdded={onBatchAdded}
    onCreateNew={jest.fn()}
  />);
  const search = screen.getByRole("textbox", { name: "Search active members" });
  await user.click(screen.getByRole("checkbox", { name: /Avery Singer/ }));
  await user.type(search, "jordan");
  await user.click(screen.getByRole("checkbox", { name: /Jordan Lee/ }));
  expect(screen.getByText("2 selected")).toBeInTheDocument();
  await user.clear(search);
  await user.click(screen.getByRole("button", { name: "Add 2" }));
  expect(await screen.findByRole("status")).toHaveTextContent("1 added. 1 could not be added");
  expect(onAdded).toHaveBeenCalledTimes(1);
  expect(onBatchAdded).toHaveBeenNthCalledWith(1, ["member-a"]);
  expect(screen.getByRole("checkbox", { name: /Jordan Lee/ })).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Add 1" }));
  expect(await screen.findByText("1 member added to Worship.")).toBeInTheDocument();
  expect(addTeamRosterMemberToTeam).toHaveBeenCalledTimes(3);
  expect(onAdded).toHaveBeenCalledTimes(2);
  expect(onBatchAdded).toHaveBeenNthCalledWith(2, ["member-b"]);
});

it("ignores a pending add result after the roster authorization scope changes", async () => {
  const user = userEvent.setup();
  const onAdded = jest.fn();
  const onBatchAdded = jest.fn();
  let resolveAdd!: (value: unknown) => void;
  jest.mocked(addTeamRosterMemberToTeam).mockImplementationOnce(
    () => new Promise((resolve) => { resolveAdd = resolve; }) as never,
  );
  const props = {
    open: true,
    churchId: team.churchId,
    team,
    members: [candidateA],
    rosterMembersComplete: complete,
    onClose: jest.fn(),
    onAdded,
    onBatchAdded,
    onCreateNew: jest.fn(),
  };
  const view = render(<AddTeamMembersDialog {...props} rosterScopeKey="scope-1" />);
  await user.click(screen.getByRole("checkbox", { name: /Avery Singer/ }));
  await user.click(screen.getByRole("button", { name: "Add 1" }));
  expect(addTeamRosterMemberToTeam).toHaveBeenCalledTimes(1);

  view.rerender(<AddTeamMembersDialog {...props} rosterScopeKey="scope-2" />);
  await act(async () => {
    resolveAdd({
      team: { ...team, memberIds: [candidateA.memberId] },
      member: { ...candidateA, churchId: team.churchId },
    });
  });

  expect(onAdded).not.toHaveBeenCalled();
  expect(onBatchAdded).not.toHaveBeenCalled();
});

it("ignores a pending add result after the dialog unmounts", async () => {
  const user = userEvent.setup();
  const onAdded = jest.fn();
  const onBatchAdded = jest.fn();
  let resolveAdd!: (value: unknown) => void;
  jest.mocked(addTeamRosterMemberToTeam).mockImplementationOnce(
    () => new Promise((resolve) => { resolveAdd = resolve; }) as never,
  );
  const view = render(<AddTeamMembersDialog
    open
    churchId={team.churchId}
    team={team}
    members={[candidateA]}
    rosterMembersComplete={complete}
    rosterScopeKey="scope-1"
    onClose={jest.fn()}
    onAdded={onAdded}
    onBatchAdded={onBatchAdded}
    onCreateNew={jest.fn()}
  />);
  await user.click(screen.getByRole("checkbox", { name: /Avery Singer/ }));
  await user.click(screen.getByRole("button", { name: "Add 1" }));

  view.unmount();
  await act(async () => {
    resolveAdd({
      team: { ...team, memberIds: [candidateA.memberId] },
      member: { ...candidateA, churchId: team.churchId },
    });
  });

  expect(onAdded).not.toHaveBeenCalled();
  expect(onBatchAdded).not.toHaveBeenCalled();
});

it("excludes new members added through an updated canonical team record", async () => {
  const props = {
    open: true,
    churchId: team.churchId,
    members: [candidateA],
    rosterMembersComplete: complete,
    rosterScopeKey: "scope-1",
    onClose: jest.fn(),
    onAdded: jest.fn(),
    onCreateNew: jest.fn(),
  };
  const view = render(<AddTeamMembersDialog {...props} team={team} />);
  expect(screen.getByRole("checkbox", { name: /Avery Singer/ })).toBeInTheDocument();
  view.rerender(<AddTeamMembersDialog {...props} team={{ ...team, memberIds: [candidateA.memberId] }} />);
  expect(screen.queryByRole("checkbox", { name: /Avery Singer/ })).not.toBeInTheDocument();
  expect(screen.getByText("No active members are available to add.")).toBeInTheDocument();
});

it("offers the existing preselected member creation flow", async () => {
  const user = userEvent.setup();
  const onCreateNew = jest.fn();
  render(<AddTeamMembersDialog
    open
    churchId={team.churchId}
    team={team}
    members={[]}
    rosterMembersComplete={complete}
    rosterScopeKey="scope-1"
    onClose={jest.fn()}
    onAdded={jest.fn()}
    onCreateNew={onCreateNew}
  />);
  await user.type(screen.getByRole("textbox", { name: "Search active members" }), "Tommy Garcia");
  await user.click(screen.getByRole("button", { name: "Create new member" }));
  expect(onCreateNew).toHaveBeenCalledWith("Tommy Garcia");
  expect(screen.queryByRole("button", { name: /^Close$/ })).not.toBeInTheDocument();
});

it("discloses a truncated roster and keeps the partial list visible", () => {
  render(<AddTeamMembersDialog
    open
    churchId={team.churchId}
    team={team}
    members={[candidateA]}
    rosterMembersComplete={false}
    rosterScopeKey="scope-1"
    onClose={jest.fn()}
    onAdded={jest.fn()}
    onCreateNew={jest.fn()}
  />);
  expect(screen.getByRole("status")).toHaveTextContent("5,000-member load limit");
  expect(screen.getByRole("checkbox", { name: /Avery Singer/ })).toBeInTheDocument();
});
