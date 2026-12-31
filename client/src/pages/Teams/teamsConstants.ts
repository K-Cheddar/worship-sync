import type { TeamsData, TeamsDataKey } from "./types";

export const teamsDataKeys: TeamsDataKey[] = [
  "members",
  "teamRosterCandidateDirectory",
  "positions",
  "teams",
  "teamRoles",
  "qualificationAreas",
  "qualificationLevels",
  "schedules",
  "intakeForms",
  "intakeSubmissions",
  "intakeRecipients",
];

export const emptyDuplicateFirstNames = new Set<string>();

export const emptyData: TeamsData = {
  members: [],
  teamRosterCandidateDirectory: [],
  rosterMembersComplete: false,
  positions: [],
  teams: [],
  teamRoles: [],
  qualificationAreas: [],
  qualificationLevels: [],
  services: [],
  schedules: [],
  intakeForms: [],
  intakeSubmissions: [],
  intakeRecipients: [],
  smsEligibilityByMemberId: {},
  smsDeliveryAttempts: [],
};
