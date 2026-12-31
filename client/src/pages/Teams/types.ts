import type {
  TeamRecord,
  TeamIntakeForm,
  TeamIntakeRecipient,
  TeamIntakeSubmission,
  SmsDeliveryAttempt,
  SmsMemberEligibility,
  TeamPosition,
  TeamQualificationArea,
  TeamQualificationLevel,
  TeamRole,
  TeamRosterCandidate,
  TeamRosterMember,
  TeamSchedule,
  TeamScheduleShadowKind,
  TeamScheduleSummary,
  TeamService,
} from "../../api/authTypes";
import type { TeamSchedulePayload } from "../../api/auth";

export type TeamsData = {
  members: TeamRosterMember[];
  /** Minimal identity directory for scoped Team editors. */
  teamRosterCandidateDirectory: TeamRosterCandidate[];
  /** Completeness of the canonical member collection, separate from other caps. */
  rosterMembersComplete: boolean;
  positions: TeamPosition[];
  teams: TeamRecord[];
  teamRoles: TeamRole[];
  qualificationAreas: TeamQualificationArea[];
  qualificationLevels: TeamQualificationLevel[];
  services: TeamService[];
  /**
   * Mixed hydration: schedules near today (and the one currently open) carry
   * their assignment maps; the rest are summaries. Narrow with
   * `isHydratedSchedule` before reading assignments — see `TeamScheduleSummary`.
   */
  schedules: (TeamSchedule | TeamScheduleSummary)[];
  intakeForms: TeamIntakeForm[];
  intakeSubmissions: TeamIntakeSubmission[];
  intakeRecipients: TeamIntakeRecipient[];
  smsEligibilityByMemberId?: Record<string, SmsMemberEligibility>;
  smsDeliveryAttempts?: SmsDeliveryAttempt[];
  /** True when a capped bootstrap makes authoritative membership counts incomplete. */
  truncated?: boolean;
};

export type TeamsScheduleDrafts = Record<string, TeamSchedulePayload>;

export type TeamsDataKey = Exclude<keyof TeamsData, "services" | "smsEligibilityByMemberId" | "truncated" | "rosterMembersComplete">;

export type TeamsTab =
  | "schedule"
  | "members"
  | "positions"
  | "teams"
  | "services"
  | "intake";

export type PendingCellAssignment = {
  /** Schedule identity captured when the operator opened the confirmation. */
  scheduleId?: string;
  serviceId: string;
  /** Target slot storage key (makeSlotKey(positionId, slot)). */
  cellKey: string;
  /** Base position id used for eligibility checks. */
  basePositionId: string;
  memberId: string;
  sourceServiceId?: string;
  /** Source slot storage key when moving an existing assignment. */
  sourcePositionSlotKey?: string;
};

export type { TeamScheduleShadowKind };
