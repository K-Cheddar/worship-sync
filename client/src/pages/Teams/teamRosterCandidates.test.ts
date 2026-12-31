import { selectTeamRosterCandidates } from "./teamRosterCandidates";

const roster = [
  { memberId: "zara", firstName: "Zara", lastName: "Young" },
  { memberId: "avery", firstName: "Avery", lastName: "Singer" },
  { memberId: "duplicate", firstName: "Jordan", lastName: "Lee" },
  { memberId: "duplicate", firstName: "Jordan", lastName: "Wrong" },
  { memberId: "archived", firstName: "Archived", lastName: "Person", archivedAt: "2025-01-01" },
];

it("returns all unique active candidates in alphabetical order when the query is empty", () => {
  expect(selectTeamRosterCandidates({ members: roster }).map(({ memberId }) => memberId)).toEqual([
    "avery",
    "duplicate",
    "zara",
  ]);
});

it("filters names locally and excludes canonical and draft membership", () => {
  expect(selectTeamRosterCandidates({
    members: roster,
    teamMemberIds: ["avery"],
    draftMemberIds: ["zara"],
    query: "jOrDaN",
  })).toEqual([{ memberId: "duplicate", firstName: "Jordan", lastName: "Lee" }]);
});
