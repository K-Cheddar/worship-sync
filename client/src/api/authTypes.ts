import type { PositionRequirement, ServiceTime } from "../types";
import type { TeamScheduleResponses } from "../pages/Teams/schedule/scheduleResponseState";

export type { PositionRequirement };

export type BirthDate = {
  month: number;
  day: number;
  year?: number;
};

/**
 * Shared auth API types (client). Server: authService.js.
 * Hash fields are never returned; lists are sanitized server-side.
 *
 * controllerAccess is the normalized human Controller axis. appAccess remains
 * a legacy membership alias during the rolling client compatibility window.
 */

export type SessionKind = "human" | "workstation" | "display" | null;
export type ControllerAccess = "none" | "view" | "music" | "full";
export type ChurchStatus = "active" | "needs-admin";
export type ChurchStorageQuota = {
  used: number;
  limit: number;
  unit: "bytes" | "minutes";
};

export type ChurchStorageQuotaUsage = {
  r2: ChurchStorageQuota;
  cloudinary: ChurchStorageQuota;
  mux: ChurchStorageQuota;
};

export type DesktopAuthProvider = "google" | "microsoft";
export type DesktopAuthStatus =
  | "pending"
  | "awaiting_exchange"
  | "exchanging"
  | "requires_email_code"
  | "completed"
  | "expired"
  | "failed";

export type ChurchLogoAsset = {
  url: string;
  publicId: string;
  width?: number;
  height?: number;
  format?: string;
};

export type ChurchBrandColor = {
  label?: string;
  value: string;
};

export type ChurchBranding = {
  mission: string;
  vision: string;
  logos: {
    square?: ChurchLogoAsset | null;
    wide?: ChurchLogoAsset | null;
  };
  colors: ChurchBrandColor[];
};

export type TeamsPermission = "none" | "view" | "edit";
export type TeamScopedPermission = Exclude<TeamsPermission, "none">;
/**
 * "view" is the default for paired workstations without the booth grant.
 * Human members normalize to "none" | "edit" only (see authService.js).
 */
export type ServicesPermission = "none" | "view" | "edit";

export type MemberPermissions = {
  teams: TeamsPermission;
  services?: ServicesPermission;
  teamScopes?: Record<string, TeamScopedPermission>;
};

export type CurrentServiceWorkspaceSectionKey =
  | "displays"
  | "credits"
  | "team"
  | "chat";

export type CurrentServiceWorkspaceSections = Record<
  CurrentServiceWorkspaceSectionKey,
  boolean
>;

export type CurrentServiceWorkspaceConfig = {
  sections: CurrentServiceWorkspaceSections;
  /** Output IDs selected for the Displays preview. Missing on legacy configs. */
  outputPreviewIds?: string[];
};

export type CurrentServiceWorkspaceSectionPatch = Partial<CurrentServiceWorkspaceSections> & {
  outputPreviewIds?: string[];
};

/** "default" resolves per category at send time; the server stores the tri-state. */
export type NotificationPreference = "on" | "off" | "default";

/**
 * One tri-state per notification *category*, not per event — an event list
 * grows with every feature and nobody wants twelve switches. Catalog of record
 * is `server/notificationPreferences.js`.
 *
 * Member categories (`schedule*` for the volunteer) are offered to everyone;
 * owner categories are gated on team-edit access. Which to render comes from
 * `AuthBootstrap.notificationCategories` rather than being hardcoded here.
 */
export type MemberNotifications = {
  /** Added to, moved on, or removed from a schedule. */
  scheduleAssignments: NotificationPreference;
  /** Personalized requests to share availability for an upcoming period. */
  availabilityRequests: NotificationPreference;
  /** A nudge before a service you are on. */
  scheduleReminders: NotificationPreference;
  /** Someone accepted, declined, or blocked out a date they are on. */
  scheduleResponses: NotificationPreference;
  /** Someone submitted a team availability form. */
  intakeSubmissions: NotificationPreference;
};

export type NotificationCategory = keyof MemberNotifications;

export type AuthBootstrap = {
  authenticated: boolean;
  sessionKind: SessionKind;
  churchId?: string;
  churchName?: string;
  churchStatus?: ChurchStatus;
  recoveryEmail?: string;
  csrfToken?: string | null;
  database?: string;
  uploadPreset?: string;
  controllerAccess?: ControllerAccess;
  appAccess?: "full" | "music" | "view" | "member";
  permissions?: MemberPermissions;
  notifications?: MemberNotifications;
  /**
   * Categories this person should be offered, server-derived. Sent rather than
   * computed client-side so the catalog has one owner and cannot drift when a
   * category is added or an audience rule changes.
   */
  notificationCategories?: NotificationCategory[];
  role?: string | null;
  user?: {
    uid: string;
    email: string;
    displayName: string;
    primaryEmail?: string;
    linkedMethods?: string[];
    acknowledgedFeatureHints?: string[];
  } | null;
  device?: {
    deviceId: string | null;
    label: string | null;
    operatorName: string | null;
    surfaceType: string | null;
    /** Booth grant: Current Service Workspace edit + Teams view + mic chips. */
    serviceWorkspaceAccess?: boolean;
    /** Display output this screen renders; null falls back to the built-in. */
    outputId?: string | null;
    /** Per-screen setting overrides for this paired display. */
    settings?: Record<string, unknown> | null;
  } | null;
  errorMessage?: string;
};

export type AuthUserSummary = {
  uid: string;
  email: string;
  displayName?: string;
  primaryEmail?: string;
  linkedMethods?: string[];
};

/** Trusted device row from GET api/devices/human (flattened per church admins). */
export type TrustedHumanDeviceListItem = {
  deviceId: string;
  membershipId?: string;
  churchId?: string;
  userId?: string;
  user: AuthUserSummary | null;
  label?: string | null;
  platformType?: string | null;
  lastSeenAt?: string;
  createdAt?: string;
  revokedAt?: string | null;
  deviceFingerprintHash?: string;
};

export type ChurchMemberRow = {
  membershipId: string;
  churchId: string;
  userId: string;
  status: string;
  role?: string;
  controllerAccess?: ControllerAccess;
  appAccess?: string;
  permissions?: MemberPermissions;
  accessRevision?: string;
  user: AuthUserSummary | null;
};

export type ChurchInviteRow = {
  inviteId: string;
  churchId: string;
  email: string;
  role: string;
  controllerAccess?: ControllerAccess;
  appAccess: string;
  permissions?: MemberPermissions;
  status: string;
  expiresAt: string;
  createdAt: string;
  lastSentAt?: string;
  inviteLink?: string;
};

export type TeamBlockoutDateRange = {
  startDate: string;
  endDate: string;
  notes?: string;
};

export type TeamMemberServingFrequency =
  | "as_needed"
  | "weekly"
  | "twice_monthly"
  | "monthly";

/**
 * A recurring, calendar-based limit on when a member may be scheduled. An
 * empty rule means the member is available every week of the month.
 */
export type TeamMemberRecurringAvailability = {
  weeksOfMonth: Array<1 | 2 | 3 | 4 | 5>;
  includeLastWeekOfMonth: boolean;
};

export type TeamRosterMember = {
  memberId: string;
  churchId: string;
  /** Server-derived active roster membership status; hidden team IDs are never included. */
  teamMembershipStatus?: "none" | "assigned" | "unknown";
  /** Optional display prefix, such as "Dr." or "Pastor". */
  title?: string;
  firstName: string;
  lastName: string;
  /**
   * Contact address for notifications — **not an identity**. Never used to
   * infer which account this member is; that link is only established by an
   * accepted invite or a logged-in intake submission. Addresses are
   * legitimately shared (a parent covering two teen volunteers), so duplicates
   * are allowed and matching on them would attach people to the wrong schedule.
   * Absent on members added before addresses were collected.
   */
  email?: string;
  /** Contact number in normalized U.S. E.164 format; not an identity. */
  phoneNumber?: string;
  /** Account this member is linked to, when one has been confirmed. */
  userId?: string;
  /**
   * When an account invite bound to this member was last sent. Evidence only —
   * superseded by `userId` once accepted, and cleared on unlink.
   */
  invitedAt?: string;
  birthDate?: BirthDate | null;
  /**
   * Privacy flag used when publishing names outside the team workspace. A
   * A saved birth date with a year is authoritative; without a year an operator
   * may set this manually.
   */
  isMinor?: boolean;
  /** Desired cadence used as a soft scheduling recommendation signal. */
  servingFrequency?: TeamMemberServingFrequency;
  /** Hard calendar-based scheduling limit, independent of serving frequency. */
  recurringAvailability?: TeamMemberRecurringAvailability;
  /** Positions the member can be scheduled for. The hard assignment gate. */
  positionIds: string[];
  /**
   * Positions the member has expressed interest in via intake, independent of
   * eligibility. A soft signal for scheduling; admins promote these into
   * `positionIds` to grant assignability.
   */
  desiredPositionIds?: string[];
  /**
   * Per-occurrence service availability gathered from intake, keyed by
   * occurrenceId (`serviceId@startsAt`). "unavailable" is a hard scheduling
   * constraint: the member cannot be assigned to that occurrence.
   */
  serviceAvailability?: Record<string, "available" | "unavailable">;
  /** Server-owned per-occurrence preconditions used by availability response writes. */
  serviceAvailabilityRevisions?: Record<string, number>;
  teamMemberships?: Record<string, TeamMemberMembership>;
  qualifications?: TeamMemberQualification[];
  blockoutDates: TeamBlockoutDateRange[];
  notes?: string;
  /** Public Cloudinary profile image used in roster and schedule surfaces. */
  profileImageUrl?: string;
  profileImagePublicId?: string;
  archivedAt?: string | null;
  /**
   * Server-owned write stamp. Sent back as `expectedUpdatedAt` on the
   * self-service blockout write so a concurrent admin edit is rejected rather
   * than silently overwritten.
   */
  updatedAt?: string;
  /** Client-only marker on a schedule display person synthesized from a guest. */
  scheduleGuest?: boolean;
};

/** Minimal active roster identity used by local team candidate pickers. */
export type TeamRosterCandidate = Pick<
  TeamRosterMember,
  "memberId" | "firstName" | "lastName"
> & Partial<Pick<TeamRosterMember, "title" | "profileImageUrl" | "archivedAt">>;

export type TeamMemberMembership = {
  teamId: string;
  roleId?: string | null;
  /** Snapshot/free-form label used when a role is renamed, archived, or not catalog-backed yet. */
  roleLabel?: string;
  /** Receives intake submission notifications for this team. */
  isTeamLead?: boolean;
  notes?: string;
};

export type TeamMemberQualificationStatus =
  | "in_training"
  | "completed"
  | "expired";

export type TeamMemberQualification = {
  qualificationId: string;
  areaId: string;
  levelId?: string | null;
  teamId?: string;
  status: TeamMemberQualificationStatus;
  completedAt?: string;
  expiresAt?: string;
  verifiedByUid?: string;
  notes?: string;
};

export type TeamPosition = {
  positionId: string;
  churchId: string;
  // positions are owned by a team
  teamId: string;
  name: string;
  description?: string;
  /** Structured icon ref, with legacy Lucide export-name strings still supported. */
  icon?: import("../components/icons/iconTypes").PositionIcon;
  // optional umbrella grouping (e.g. "Camera" for Roving/Stationary Camera)
  groupId?: string;
  // explicit display order within the team; also drives schedule column order
  order?: number;
  /**
   * Qualification area whose levels apply to this position (e.g. "Camera" ->
   * levels 1/2/3). Optional — most positions have no formal level system.
   * Used to balance skill levels across multiple slots of the same position
   * on a schedule, not as a hard eligibility gate.
   */
  qualificationAreaId?: string;
  /** Default church microphone for new schedule slots in this position. */
  defaultMicrophoneId?: string | null;
  defaultIemId?: string | null;
  archivedAt?: string | null;
};

export type TeamRecord = {
  teamId: string;
  churchId: string;
  name: string;
  description?: string;
  /** Structured icon ref, with legacy Lucide export-name strings still supported. */
  icon?: import("../components/icons/iconTypes").EntityIcon;
  memberIds: string[];
  /** Whether scheduled role slots for this team can receive church microphones. */
  usesMicrophoneAssignments?: boolean;
  usesIemAssignments?: boolean;
  // a team's positions are derived from positions where position.teamId === teamId
  archivedAt?: string | null;
};

export type SchedulingAutomationSettings = {
  frequency: "monthly";
  preparationDay: number;
  availabilityRequestLeadDays: number;
  followUpAfterDays: number;
  /** Calendar days after provider acceptance of the initial schedule email. */
  assignmentConfirmationFollowUpAfterDays?: number;
  /** Church-local calendar days before each scheduled occurrence; default is seven. */
  upcomingServiceReminderAfterDays?: number;
  leaderSummaryAfterDays: number;
  /** Calendar days before preparation by which volunteers should respond; default is three. */
  availabilityResponseLeadDays: number;
  localExecutionTime: string;
  publicationPolicy: "manual";
};

export type SchedulingSettingsRecord = {
  settingsId: string;
  churchId: string;
  teamId: string | null;
  scopeType: "church_defaults" | "team_override";
  mode?: "inherit" | "customize" | "disabled";
  settings: SchedulingAutomationSettings | null;
  availabilityAutomationEnabled?: boolean;
  availabilityFormCreationEnabled?: boolean;
  availabilityFormCreationActivatedAt?: string | null;
  availabilityFormCreationDisabledAt?: string | null;
  availabilityAutomationActivatedAt?: string | null;
  availabilityAutomationDisabledAt?: string | null;
  availabilityEmailDeliveryEnabled?: boolean;
  availabilityEmailDeliveryActivatedAt?: string | null;
  availabilityEmailDeliveryDisabledAt?: string | null;
  availabilityRequestNotificationChannel?: "off" | "email" | "sms" | "both" | null;
  availabilityRequestNotificationChannelMode?: "inherit" | "override";
  availabilityRequestNotificationChannelRevision?: number;
  availabilityRequestNotificationChannelUpdatedAt?: string | null;
  availabilityFollowUpNotificationChannel?: "off" | "email" | "sms" | "both" | null;
  availabilityFollowUpNotificationChannelMode?: "inherit" | "override";
  availabilityFollowUpNotificationChannelRevision?: number;
  availabilityFollowUpNotificationChannelUpdatedAt?: string | null;
  availabilitySmsDeliveryEnabled?: boolean;
  automaticPublishedScheduleNotificationsEnabled?: boolean;
  automaticPublishedScheduleNotificationsActivatedAt?: string | null;
  automaticPublishedScheduleNotificationsDisabledAt?: string | null;
  automaticPublishedScheduleNotificationsMode?: "inherit" | "disabled";
  publishedScheduleNotificationChannel?: "off" | "email" | "sms" | "both" | null;
  publishedScheduleNotificationChannelMode?: "inherit" | "override";
  publishedScheduleNotificationChannelRevision?: number;
  automaticSmsDeliveryEnabled?: boolean;
  automaticSmsDeliveryActivatedAt?: string | null;
  automaticSmsDeliveryDisabledAt?: string | null;
  automaticSmsDeliveryAuthorizedBy?: string | null;
  automaticSmsDeliveryAuthorizedAt?: string | null;
  automaticSmsDeliveryAuthorizationRevision?: number;
  automaticAssignmentConfirmationFollowUpsEnabled?: boolean;
  automaticAssignmentConfirmationFollowUpsActivatedAt?: string | null;
  automaticAssignmentConfirmationFollowUpsDisabledAt?: string | null;
  automaticAssignmentConfirmationFollowUpsMode?: "inherit" | "customize" | "disabled";
  automaticAssignmentConfirmationFollowUpAfterDays?: number | null;
  assignmentConfirmationFollowUpNotificationChannel?: "off" | "email" | "sms" | "both" | null;
  assignmentConfirmationFollowUpNotificationChannelMode?: "inherit" | "override";
  assignmentConfirmationFollowUpNotificationChannelRevision?: number;
  assignmentConfirmationFollowUpNotificationChannelUpdatedAt?: string | null;
  automaticUpcomingServiceRemindersEnabled?: boolean;
  automaticUpcomingServiceRemindersActivatedAt?: string | null;
  automaticUpcomingServiceRemindersDisabledAt?: string | null;
  automaticUpcomingServiceRemindersMode?: "inherit" | "customize" | "disabled";
  automaticUpcomingServiceReminderAfterDays?: number | null;
  upcomingServiceReminderNotificationChannel?: "off" | "email" | "sms" | "both" | null;
  upcomingServiceReminderNotificationChannelMode?: "inherit" | "override";
  upcomingServiceReminderNotificationChannelRevision?: number;
  upcomingServiceReminderNotificationChannelUpdatedAt?: string | null;
  automaticDraftPreparationEnabled?: boolean;
  automaticDraftPreparationActivatedAt?: string | null;
  automaticDraftPreparationDisabledAt?: string | null;
  automaticDraftPreparationMode?: "inherit" | "disabled";
  notificationDeliveryEnabled?: boolean;
  revision: number;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type SchedulingEffectiveSettings = {
  mode: "inherit" | "customize" | "disabled";
  enabled: boolean;
  settings: SchedulingAutomationSettings;
  configurationRevision: string;
  source: "church" | "team" | "disabled";
};

export type SchedulingCycleAction = {
  actionId: string;
  id: string;
  cycleId: string;
  churchId: string;
  teamId: string;
  periodId: string;
  actionType: string;
  localDate: string | null;
  localTime: string | null;
  serviceTimeZone: string;
  dueAt: string | null;
  state: "planned" | "pending" | "claimed" | "completed" | "retryable_failure" | "review_required" | "skipped" | "canceled" | "permanent_failure" | "manual";
  enabled: boolean;
  relatedFormId: string | null;
  relatedScheduleId: string | null;
  configurationRevision: string;
  idempotencyKey: string;
  cancelReason: string | null;
  supersededByActionId: string | null;
  attemptCount: number;
  claimToken?: string | null;
  claimOwner?: string | null;
  claimedAt: string | null;
  claimExpiresAt: string | null;
  lastAttemptAt: string | null;
  nextAttemptAt?: string | null;
  requiresCatchUpAuthorization?: boolean;
  requiresPreparationAuthorization?: boolean;
  selectedChannels?: { email: boolean; sms: boolean };
  preparationAuthorization?: {
    kind: "manual";
    authorizedAt: string;
    authorizedBy: string;
    activationBoundaryAt: string | null;
  };
  deliveryAuthorization?: {
    kind: "automatic" | "catch_up";
    authorizedAt: string;
    activationBoundaryAt: string;
    authorizedBy: string | null;
  } | null;
  completedAt: string | null;
  lastFailureClassification?: "transient" | "review_required" | "uncertain_or_permanent" | null;
  lastError: string | null;
  result: Record<string, unknown> | null;
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
};

export type SchedulingCycleRecord = {
  cycleId: string;
  churchId: string;
  scopeType: "team";
  teamId: string;
  periodId: string;
  periodStart: string;
  periodEnd: string;
  serviceTimeZone: string;
  configurationRevision: string;
  effectiveConfiguration: SchedulingAutomationSettings;
  lifecycleState: "planned" | "active" | "complete" | "cancelled";
  automationEnabled: boolean;
  availabilityFormCreationEnabled?: boolean;
  automaticDraftPreparationEnabled?: boolean;
  automaticDraftPreparationActivationBoundaryAt?: string | null;
  activationBoundaryAt?: string | null;
  publicationPolicy: "manual";
  availabilityFormIds: string[];
  scheduleIds: string[];
  plannedActionIds: string[];
  deadlines: Record<string, { localDate: string; localTime: string | null; dueAt: string }>;
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
};

export type TeamRole = {
  roleId: string;
  churchId: string;
  teamId: string;
  name: string;
  description?: string;
  /** Optional structured icon ref; legacy Lucide export-name strings remain supported. */
  icon?: import("../components/icons/iconTypes").EntityIcon;
  archivedAt?: string | null;
};

export type TeamQualificationArea = {
  areaId: string;
  churchId: string;
  teamId: string;
  name: string;
  description?: string;
  /** Optional structured icon ref; legacy Lucide export-name strings remain supported. */
  icon?: import("../components/icons/iconTypes").EntityIcon;
  archivedAt?: string | null;
};

export type TeamQualificationLevel = {
  levelId: string;
  churchId: string;
  areaId: string;
  name: string;
  description?: string;
  rank: number;
  archivedAt?: string | null;
};

export type TeamService = ServiceTime & {
  serviceId: string;
  churchId: string;
  description?: string;
  archivedAt?: string | null;
};

export type TeamScheduleShadowKind = "shadow" | "reverse_shadow";

/** A one-time helper stored with a schedule, never added to the team roster. */
export type TeamScheduleGuest = {
  guestId: string;
  name: string;
  email?: string;
  phone?: string;
  note?: string;
};

export type TeamScheduleShadowAssignment = {
  memberId: string;
  kind: TeamScheduleShadowKind;
};

export type TeamScheduleCellAssignment = {
  primaryMemberId?: string;
  shadows?: TeamScheduleShadowAssignment[];
};

/** Church microphone ids allocated to one scheduled role slot for one day. */
export type TeamScheduleMicrophoneAssignments = Record<
  string,
  Record<string, string[]>
>;
export type TeamScheduleIemAssignments = Record<string, Record<string, string[]>>;

/** Additional role slots added to a specific schedule occurrence. */
export type TeamScheduleAdditionalPositionSlots = Record<string, string[]>;

export type TeamScheduleAssignments = Record<
  string,
  Record<string, TeamScheduleCellAssignment>
>;

export type TeamScheduleOccurrence = {
  /**
   * Current stable logical identity: serviceId@church-local-date or
   * group:groupId@church-local-date. Legacy rows may omit this and keep their
   * original occurrenceId so assignment/equipment map keys remain readable.
   */
  logicalOccurrenceId?: string;
  occurrenceId: string;
  // representative service for back-compat lookups; for a combined occurrence this
  // is the earliest service of the group. Use `serviceIds` for the full set.
  serviceId: string;
  // set when several combined services merged into this occurrence (the shared
  // serviceGroupId); absent for a plain single-service occurrence.
  groupId?: string;
  // every service this occurrence covers (one for ungrouped, many for a group).
  serviceIds?: string[];
  name: string;
  startsAt: string;
  /** Calendar date at the service location, independent of the UTC instant. */
  serviceDate?: string;
  /** Logical occurrence date retained when this scheduled instance is moved. */
  originalServiceDate?: string;
  // Optional per-date snapshot of position requirements. In a team schedule,
  // this contains only the selected team's positions even for a combined row.
  positionRequirements?: PositionRequirement[];
};

/** Sanitized, read-only schedule payload served to the public view-only link. */
export type TeamSchedulePublicSnapshot = {
  success: boolean;
  churchName: string;
  serviceTimeZone?: string;
  teamName: string;
  churchLogoUrl?: string;
  schedule: {
    scheduleId: string;
    name: string;
    teamId: string;
    startDate: string;
    endDate: string;
    occurrences: TeamScheduleOccurrence[];
    assignments: TeamScheduleAssignments;
    /** Additional staffing slots limited to the public occurrences and positions. */
    additionalPositionSlots?: TeamScheduleAdditionalPositionSlots;
    microphoneAssignments?: TeamScheduleMicrophoneAssignments;
    iemAssignments?: TeamScheduleIemAssignments;
  };
  /** Only sanitized catalog entries referenced by this schedule are returned. */
  microphones?: {
    id: string;
    category: "microphone";
    name: string;
    type: string;
    color: string;
  }[];
  /** The public snapshot currently includes only referenced IEM equipment. */
  serviceEquipment?: {
    id: string;
    category: "iem";
    name: string;
    subtype?: string;
    color?: string;
  }[];
  positions: {
    positionId: string;
    name: string;
    icon: import("../components/icons/iconTypes").PositionIcon;
    groupId: string;
    archivedAt: string | null;
  }[];
  /** Names are pre-resolved server-side (first name + last initial on collision). */
  members: { memberId: string; name: string; guest?: boolean }[];
};

/**
 * A schedule without its per-cell maps. The bootstrap returns these for every
 * schedule outside the hydrated date window, so payload size stays flat as a
 * church accumulates a schedule per team per month.
 *
 * This is deliberately a *separate* type rather than `TeamSchedule` with
 * optional assignments: code that needs assignments must narrow through
 * `isHydratedSchedule` first, so a summary can never be silently read as a
 * schedule that legitimately has no one assigned.
 */
export type TeamScheduleSummary = {
  scheduleId: string;
  churchId: string;
  name: string;
  updatedAt?: string;
  description?: string;
  teamId: string;
  startDate?: string;
  endDate?: string;
  serviceIds: string[];
  /** Identifies schedules created lazily for a generated team/date period. */
  source?: "generated-period" | "custom";
  /** Missing publication metadata is treated as Published for legacy schedules. */
  published?: boolean;
  /** Stable logical key used by the idempotent generated-period endpoint. */
  generatedPeriodKey?: string;
  occurrences?: TeamScheduleOccurrence[];
  /** Schedule-only people available for guest assignments and recent reuse. */
  guests?: TeamScheduleGuest[];
  archivedAt?: string | null;
  /** Set by the server when the heavy per-cell maps were stripped. */
  assignmentsOmitted?: boolean;
  /**
   * When this schedule was last sent to the people on it. Set only by the send
   * action, never by saving — building and telling people are separate acts.
   */
  sentAt?: string | null;
  /**
   * Cell counts kept alongside a summary so deletion-impact warnings stay exact
   * without the full assignment map. Present only on summaries.
   */
  assignmentCounts?: {
    byMemberId: Record<string, number>;
    byPositionId: Record<string, number>;
    /** Latest occurrence date assigned to each member in this schedule. */
    lastAssignmentDateByMemberId?: Record<string, string>;
  };
  /** Whether any assignment, response, equipment, extra slot, or guest data exists. */
  hasScheduleData?: boolean;
};

export type TeamSchedule = TeamScheduleSummary & {
  assignments: TeamScheduleAssignments;
  /** Accept/decline state, keyed occurrenceId -> cellKey. */
  responses?: TeamScheduleResponses;
  /** Authoritative creation time for each current primary assignment generation. */
  primaryAssignmentCreatedAt?: Record<string, Record<string, string>>;
  microphoneAssignments?: TeamScheduleMicrophoneAssignments;
  iemAssignments?: TeamScheduleIemAssignments;
  additionalPositionSlots?: TeamScheduleAdditionalPositionSlots;
};

/**
 * Narrows a schedule record to one that carries its assignment maps. Summaries
 * (from outside the bootstrap's hydration window) return false until the detail
 * endpoint has hydrated them.
 */
export const isHydratedSchedule = (
  schedule: TeamScheduleSummary | TeamSchedule | null | undefined,
): schedule is TeamSchedule =>
  Boolean(
    schedule &&
      schedule.assignmentsOmitted !== true &&
      "assignments" in schedule &&
      typeof schedule.assignments === "object" &&
      schedule.assignments !== null &&
      !Array.isArray(schedule.assignments),
  );

/**
 * Keeps only the schedules that carry assignments. Safe for consumers scoped to
 * services around today (credits, the live workspace, the assignments summary):
 * the bootstrap always hydrates that window. Do not use it where an exact
 * all-time total is required — see `describeDeletionImpacts`, which reads the
 * summary's `assignmentCounts` instead.
 */
export const onlyHydratedSchedules = (
  schedules: (TeamSchedule | TeamScheduleSummary)[],
): TeamSchedule[] => schedules.filter(isHydratedSchedule);

export type TeamsBootstrap = {
  editableMemberIds?: string[];
  /** Members whose scoped team profile is complete in this authorized projection. */
  teamProfileReadyMemberIds?: string[];
  /** Authenticated human's unique active roster link; null when unavailable. */
  selfMemberId?: string | null;
  success: boolean;
  members: TeamRosterMember[];
  /** Present only for scoped Team editors; excludes contact and profile details. */
  teamRosterCandidateDirectory?: TeamRosterCandidate[];
  /** Whether the canonical member collection was read without hitting its cap. */
  rosterMembersComplete?: boolean;
  positions: TeamPosition[];
  teams: TeamRecord[];
  teamRoles?: TeamRole[];
  qualificationAreas?: TeamQualificationArea[];
  qualificationLevels?: TeamQualificationLevel[];
  /**
   * Hydrated inside `scheduleHydrationWindow`, summaries outside it. Narrow with
   * `isHydratedSchedule` before reading assignments.
   */
  schedules: (TeamSchedule | TeamScheduleSummary)[];
  /** Present only when the client requested summary mode. */
  scheduleHydrationWindow?: { startDate: string; endDate: string };
  intakeForms?: TeamIntakeForm[];
  intakeSubmissions?: TeamIntakeSubmission[];
  intakeRecipients?: TeamIntakeRecipient[];
  smsEligibilityByMemberId?: Record<string, SmsMemberEligibility>;
  smsDeliveryAttempts?: SmsDeliveryAttempt[];
  /** True when any collection hit the server row cap, so this view is partial. */
  truncated?: boolean;
};

export type PortableDataType = "members" | "teams" | "positions" | "services" | "schedules";
export type PortableImportAction = "create" | "update" | "review" | "invalid";
export type PortableImportCandidate = { id: string; name: string; teamId?: string; teamName?: string; stateHash?: string };
export type PortableImportIssue = {
  field: string;
  code: string;
  message: string;
  candidates?: PortableImportCandidate[];
  referenceIndex?: number;
  referenceValue?: string;
  teamId?: string;
  teamName?: string;
  teamIsNew?: boolean;
  positionOptions?: Array<{ id: string; name: string; teamId?: string; teamName?: string }>;
  teamOptions?: Array<{ teamId: string; name: string; isNew?: boolean; ignored?: boolean }>;
};
export type PortableImportResolution = { field: string; referenceIndex: number; selectedId: string };
export type PortablePositionAction = {
  teamId: string;
  teamName?: string;
  sourceValue: string;
  action: "match" | "create" | "ignore";
  positionId?: string;
  name?: string;
};
export type PortableTeamAction = {
  sourceValue: string;
  action: "match" | "create" | "ignore";
  teamId?: string;
  name?: string;
};
export type PortableImportRow = {
  row: number;
  record: Record<string, string>;
  action: PortableImportAction;
  matchedId: string | null;
  candidates: PortableImportCandidate[];
  issues: PortableImportIssue[];
  changes?: Array<{ field: string; before: string; after: string }>;
  expectedStateHash?: string;
  sourceValues?: Record<string, string>;
};

export type TeamIntakeAvailabilityService = {
  serviceId: string;
  name: string;
};

export type TeamIntakeAvailabilityOccurrence = {
  occurrenceId: string;
  serviceId: string;
  name: string;
  startsAt: string;
  serviceDate?: string;
};

export type TeamIntakeFieldId =
  | "firstName"
  | "lastName"
  | "email"
  | "title"
  | "birthDate"
  | "positions"
  | "availability"
  | "schedulingPreferences"
  | "recurringAvailability"
  | "schedulingFrequency"
  | "blockoutDates"
  | "notes";

export type TeamIntakeForm = {
  formId: string;
  churchId: string;
  name: string;
  startDate: string;
  endDate: string;
  /** Last date volunteers may submit; older forms fall back to endDate. */
  responseDeadline?: string;
  availabilityServices: TeamIntakeAvailabilityService[];
  availabilityOccurrences: TeamIntakeAvailabilityOccurrence[];
  // Teams whose positions this form collects availability for. Empty means the
  // form covers every team in the church (the public form groups by team either
  // way).
  teamIds: string[];
  /** Missing legacy values are general intake and are never scoped-editable. */
  purpose?: "general_intake" | "team_availability";
  active: boolean;
  /** Public fields selected by the form owner. Missing on legacy forms. */
  enabledFields?: TeamIntakeFieldId[];
  /** Derived true when email is among the selected member-detail fields. */
  requireEmail?: boolean;
  /**
   * Optional copy overrides shown on the public form. When blank, the public
   * form falls back to its built-in default wording.
   */
  welcomeMessage?: string;
  positionsMessage?: string;
  availabilityMessage?: string;
  notesMessage?: string;
  publicUrl?: string;
  submissionCount?: number;
  /** Derived from recipient records; includes revoked requests. */
  hasIssuedRecipientRequests?: boolean;
  archivedAt?: string | null;
};

export type TeamIntakeSubmissionStatus = "new" | "applied" | "dismissed";

export type TeamIntakeRecipient = {
  recipientId: string;
  churchId: string;
  formId: string;
  memberId: string;
  createdAt: string;
  createdBy?: string;
  linkCopiedAt?: string | null;
  linkCopiedBy?: string;
  respondedAt?: string | null;
  submissionId?: string | null;
  revokedAt?: string | null;
};

export type TeamAvailabilityResponse = {
  formId: string;
  memberId: string;
  respondedAt: string;
  submittedAt: string;
  occurrenceAvailability: Record<string, "available" | "unavailable">;
} & (
  | { source?: "recipient"; recipientId: string }
  | { source: "general"; recipientId?: never }
);

export type TeamAvailabilityManagementData = {
  teams: TeamRecord[];
  members: TeamRosterMember[];
  forms: TeamIntakeForm[];
  intakeRecipients: TeamIntakeRecipient[];
  availabilityResponses: TeamAvailabilityResponse[];
  /** Contact and consent details stay on the server; only eligibility is returned. */
  smsEligibilityByMemberId: Record<string, { eligible: boolean }>;
};

export type SmsMemberEligibilityStatus =
  | "no_mobile"
  | "consent_needed"
  | "enabled"
  | "opted_out";

export type SmsMemberEligibility = {
  status: SmsMemberEligibilityStatus;
  eligible: boolean;
  phoneNumber?: string;
};

export type ReplacementChannelEligibility = {
  status:
    | "available"
    | "missing_contact"
    | "missing_consent"
    | "consent_withdrawn"
    | "channel_unavailable"
    | "provider_unavailable"
    | "unknown";
  reason: string;
};

export type ReplacementCandidateCommunicationEligibility = {
  email: ReplacementChannelEligibility;
  sms: ReplacementChannelEligibility;
};

export type SmsDeliveryAttemptStatus =
  | "pending"
  | "accepted"
  | "sent"
  | "delivered"
  | "undelivered"
  | "failed";

export type NotificationIntentType =
  | "availability_request"
  | "availability_reminder"
  | "assignment_notification"
  | "assignment_confirmation"
  | "schedule_change"
  | "replacement_request"
  | "schedule_initial_notification"
  | "schedule_assignment_email_notification"
  | "assignment_confirmation_follow_up"
  | "upcoming_service_reminder"
  | "custom_message";

export type NotificationIntentStatus =
  | "preview"
  | "ready"
  | "sending"
  | "sent"
  | "failed"
  | "unknown"
  | "suppressed"
  | "retryable_failure"
  | "review_required";

export type NotificationIntent = {
  intentId: string;
  churchId: string;
  intentType: NotificationIntentType;
  sourceType: "team_schedule" | "team_intake_recipient" | "custom_message";
  sourceId: string;
  sourceVersion: string;
  memberId: string;
  formId?: string;
  recipientId?: string;
  recipientType?: "guest" | "roster_member";
  batchId?: string;
  reminderRound?: number;
  occurrenceId: string;
  cellKey?: string;
  idempotencyKey?: string;
  channel: "sms" | "email";
  message?: string;
  messagePreview?: string;
  status: NotificationIntentStatus;
  attemptId?: string;
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
  replacementState?: "preparation" | "awaiting_response" | "accepted" | "declined" | "expired" | "canceled" | "obsolete" | "delivery_review_required";
  replacementStateReason?: string;
  replacementResponse?: "accepted" | "declined" | "";
  replacementRespondedAt?: string;
  replacementExpiresAt?: string;
  vacancyGeneration?: string;
  invitationAttempt?: number;
  previewEligible?: boolean;
  previewError?: string;
  attemptStatus?: SmsDeliveryAttemptStatus;
  attemptOutcome?: string;
  respondedAt?: string;
  responded?: boolean;
  replacementResolvedAt?: string;
  operationId?: string;
  suppressionReason?: string;
  preparationEligibility?: string;
  reviewReason?: string;
  failureClassification?: string;
  providerAcceptedAt?: string;
  sendLeaseExpiresAt?: string;
  nextAttemptAt?: string | null;
  approvalVersion?: string;
  segmentCount?: number;
  maskedPhoneNumber?: string;
  phoneNumberSnapshot?: string;
};

export type ScheduleCommunicationIssue = {
  category: "failed" | "needs_review" | "retry_pending" | "delivery_failed";
  channel: "email" | "sms";
  intentType: NotificationIntentType;
  updatedAt: string;
};

export type ScheduleCommunicationCoverage = {
  complete: boolean;
  reason?: "too_many_assignments" | "too_many_delivery_records" | "unavailable";
  issuesComplete?: boolean;
  issuesReason?: "too_many_history_records" | "unavailable";
  rows: {
    memberId: string;
    occurrenceId: string;
    cellKey: string;
    assignmentCreatedAt?: string;
    coverageState: "covered" | "not_contacted" | "sending" | "waiting_to_retry" | "failed" | "needs_review" | "not_sent" | "unknown";
    acceptedChannels: Array<"email" | "sms">;
    acceptedAt: string;
    deliveryStates: string[];
    communicationIssues?: ScheduleCommunicationIssue[];
  }[];
};

export type TeamSchedulePublicationOutcome = {
  queued: boolean;
  existing: boolean;
  effectiveChannel: "off" | "email" | "sms" | "both";
  source: "church" | "team";
  channels: { email: boolean; sms: boolean };
  actionState: string;
  reason: "queued" | "existing" | "off" | "unavailable";
};

export type TeamScheduleChangeCategory =
  | "assignment_added"
  | "assignment_removed"
  | "assignment_reassigned"
  | "position_changed"
  | "position_name_changed"
  | "service_details_changed";

export type TeamScheduleChangeCommunicationEvidence = {
  state: "provider_accepted" | "uncertain" | "processing" | "retry_pending" | "queued" | "failed" |
    "no_matching_initial_delivery_found" | "history_incomplete";
  channel: "email" | "sms" | "";
  acceptedAt?: string;
  updatedAt?: string;
  deliveryConfirmed?: boolean;
  purpose?: string;
  note?: string;
};

export type TeamScheduleChangeAssignment = {
  occurrenceId: string;
  logicalOccurrenceId: string;
  serviceName?: string;
  serviceDate?: string;
  startsAt?: string;
  cellKey: string;
  positionId: string;
  positionName?: string;
  memberId: string;
  assignmentCreatedAt?: string;
  assignmentGeneration?: string;
  guestName?: string;
  communicationEvidence?: TeamScheduleChangeCommunicationEvidence[];
};

export type TeamScheduleChangeDetail = {
  changeId: string;
  category: TeamScheduleChangeCategory;
  occurrenceIdentity: string;
  affectedMemberIds: string[];
  affectedPeople?: { memberId: string; name: string }[];
  before?: TeamScheduleChangeAssignment;
  after?: TeamScheduleChangeAssignment;
  beforeAssignments?: TeamScheduleChangeAssignment[];
  afterAssignments?: TeamScheduleChangeAssignment[];
  beforeOccurrence?: Pick<TeamScheduleOccurrence, "occurrenceId" | "logicalOccurrenceId" | "serviceId" |
    "serviceIds" | "groupId" | "name" | "startsAt" | "serviceDate">;
  afterOccurrence?: Pick<TeamScheduleOccurrence, "occurrenceId" | "logicalOccurrenceId" | "serviceId" |
    "serviceIds" | "groupId" | "name" | "startsAt" | "serviceDate">;
  fieldsChanged?: Array<"serviceDate" | "startsAt" | "serviceName" | "serviceIdentity">;
  communicationDetailsAvailable?: boolean;
};

export type TeamScheduleChangeSummary = {
  scheduleId: string;
  churchId: string;
  teamId: string;
  baselineSource: "publication" | "legacy_initialization";
  baselineRevision: string;
  scheduleRevision: string;
  changeCount: number;
  affectedVolunteerCount: number;
  categoryCounts: {
    newAssignments: number;
    removedAssignments: number;
    reassignedSlots: number;
    positionChanges: number;
    positionNameChanges: number;
    serviceChanges: number;
  };
};

export type TeamScheduleChangeProposalItem = {
  differenceId: string;
  contentFingerprint: string;
  kind: "initial_assignment" | "assignment_update" | "service_update" | "assignment_removal";
  purpose: string;
  previousAssignments: TeamScheduleChangeAssignment[];
  historicalAssignmentScope?: TeamScheduleChangeAssignment[];
  currentAssignments: TeamScheduleChangeAssignment[];
  previousContentKnown: boolean;
  requiresInvestigation?: boolean;
  evidenceState: "exact_content_known" | "assignment_coverage_content_unknown" | "no_matching_evidence";
  changeIds: string[];
  changeFingerprints: string[];
};

export type TeamScheduleChangeChannelEligibility = {
  eligible: boolean;
  reason: string;
  destinationFingerprint?: string;
  eligibilityFingerprint?: string;
};

export type TeamScheduleChangeProposal = {
  memberId: string;
  name: string;
  items: TeamScheduleChangeProposalItem[];
  changeIds: string[];
  changeFingerprints: string[];
  addressedChannels: string[];
  evidenceState: TeamScheduleChangeProposalItem["evidenceState"];
  channels: { email: TeamScheduleChangeChannelEligibility; sms: TeamScheduleChangeChannelEligibility };
};

export type TeamScheduleChangeBlocked = {
  memberId: string;
  name: string;
  state: "uncertain" | "queued" | "investigation_required";
  items: TeamScheduleChangeProposalItem[];
  pendingCommunications: { channel: string; state: string }[];
};

export type TeamScheduleChangeAddressed = {
  memberId: string;
  name: string;
  assignments: { assignment: TeamScheduleChangeAssignment; channels: string[]; evidenceState: string; invitationAccepted?: boolean }[];
};

export type TeamScheduleChangePreview = {
  memberId: string;
  memberName: string;
  subject: string;
  body: string;
  smsMeasurement?: { characterCount: number; unitCount: number; segmentCount: number; encoding: "gsm7" | "ucs2" };
  itemCount: number;
  evidenceState: string;
};

export type TeamScheduleChangePreparedReview = {
  success: boolean;
  state: "prepared_review";
  messageSent: false;
  scheduleId: string;
  channel: "email" | "sms";
  selectedMemberIds: string[];
  selectedVolunteerCount: number;
  selectedChangeCount: number;
  reviewedAt: string;
  reviewExpiresAt: string;
  reviewToken: string;
  previews: TeamScheduleChangePreview[];
  note: string;
};

export type PublishedScheduleNotificationStatus = {
  enabled: boolean;
  channels?: { email: boolean; sms: boolean };
  effectiveChannel?: "off" | "email" | "sms" | "both";
  effectiveChannelSource?: "church" | "team";
  emailServerGateEnabled?: boolean;
  emailProviderReady?: boolean;
  smsAuthorizationEnabled?: boolean;
  smsServerGateEnabled?: boolean;
  smsMessagingReady?: boolean;
  smsMessagingReadinessMessage?: string;
  publicationReviewRevision?: {
    churchId: string;
    teamId: string;
    scheduleId: string;
    scheduleUpdatedAt: string;
    churchSettingsRevision: number;
    teamSettingsRevision: number;
    channelSettingsRevision: number;
    smsAuthorizationRevision: number;
    messagingConfigRevision: number;
    reviewedAt: string;
    hasExistingAction: boolean;
    configuredChannels: { email: boolean; sms: boolean };
    willQueueChannels: { email: boolean; sms: boolean };
  };
  published?: boolean;
  actionState: "pending" | "claimed" | "completed" | "skipped" | "retryable_failure" | "review_required" | "";
  lastError?: string;
  cancelRequestedAt?: string;
  publicationOutcome?: TeamSchedulePublicationOutcome;
  result?: {
    recipientCount?: number;
    emailEligibleCount?: number;
    acceptedCount?: number;
    noEmailContactCount?: number;
    preferenceSkippedCount?: number;
    suppressedCount?: number;
    failedCount?: number;
    pendingCount?: number;
    retryableFailureCount?: number;
    uncertainCount?: number;
    intentCount?: number;
    lifecycle?: string;
    reason?: string;
    smsRecipientCount?: number;
    smsEligibleCount?: number;
    smsPreparedCount?: number;
    smsPendingCount?: number;
    smsQueuedCount?: number;
    smsAcceptedCount?: number;
    smsAcceptedSegmentCount?: number;
    smsDeliveredCount?: number;
    smsFailedCount?: number;
    smsRetryableFailureCount?: number;
    smsUncertainCount?: number;
    smsUncertainSegmentCount?: number;
    smsExcludedCount?: number;
    smsMissingConsentCount?: number;
    smsOptedOutCount?: number;
    smsNoMobileCount?: number;
    smsSharedNumberCount?: number;
    smsSegmentCount?: number;
    smsReviewRequiredCount?: number;
    smsFailureReasons?: string[];
  } | null;
  confirmationFollowUps?: {
    enabled: boolean;
    eligibleAfterDays: number;
    unansweredRecipientCount: number;
    unansweredAssignmentCount: number;
    queuedRecipientCount: number;
    queuedAssignmentCount: number;
    acceptedRecipientCount: number;
    acceptedAssignmentCount: number;
    suppressedRecipientCount: number;
    suppressedAssignmentCount: number;
    reviewRecipientCount: number;
    reviewAssignmentCount: number;
    nextEligibleAt?: string;
    reviewRequired?: boolean;
  };
};

export type NotificationBatchRecipient = {
  memberId: string;
  memberName: string;
  recipientId?: string;
  maskedPhoneNumber?: string;
  eligibilityStatus?: SmsMemberEligibilityStatus | "";
  eligible: boolean;
  exclusionReason?: string;
  /** Server-keyed identity for approval renewal comparisons; never a phone number. */
  destinationFingerprint?: string;
  /** Server-keyed binding for the reviewed destination, consent, authorization and message estimate. */
  approvalBindingFingerprint?: string;
  intentId?: string;
  status: NotificationIntentStatus | "excluded";
  attemptId?: string;
  attemptStatus?: SmsDeliveryAttemptStatus | "";
  attemptOutcome?: string;
  segmentCount: number;
  message?: string;
  approvalVersion?: string;
  phoneNumberSnapshot?: string;
  previousDeliveryStatus?: "first_send" | "failed" | "accepted" | "sent" | "uncertain" | "handled";
  previousSentAt?: string;
  respondedAt?: string;
  exclusionKind?: "" | "guest" | "archived" | "unlinked" | "team_mismatch";
  assignments?: ScheduleSmsAssignment[];
  sourceFingerprint?: string;
  sourceStale?: boolean;
};

export type ScheduleSmsAssignment = {
  occurrenceId: string;
  serviceName: string;
  serviceDate: string;
  startsAt: string;
  positions: { positionId: string; positionName: string }[];
};

export type ScheduleInitialSmsRecipient = {
  memberId: string;
  memberName: string;
  assignments: ScheduleSmsAssignment[];
  eligibilityStatus: SmsMemberEligibilityStatus | "";
  eligible: boolean;
  exclusionReason: string;
  previousDeliveryStatus: "first_send" | "failed" | "accepted" | "uncertain" | "handled";
  status: NotificationIntentStatus | "excluded";
  intentId: string;
  segmentCount: number;
  exclusionKind?: "" | "guest" | "archived" | "unlinked" | "team_mismatch";
  maskedPhoneNumber: string;
  phoneNumberSnapshot?: string;
};

export type NotificationBatch = {
  batchId: string;
  churchId: string;
  formId?: string;
  scheduleId?: string;
  intentType: Extract<NotificationIntentType, "availability_request" | "availability_reminder"> | "schedule_initial_notification" | "custom_message";
  audienceType?: "not_contacted" | "nonresponders" | "specific" | "first" | "reminder";
  reminderRound?: number;
  status: "preparing" | "prepared" | "approved" | "dispatching" | "complete" | "partial" | "paused" | "sent" | "superseded" | "abandoned";
  selectedMemberIds: string[];
  recipients: NotificationBatchRecipient[];
  /** Persisted form recipients for the selected batch members, without token secrets. */
  intakeRecipients?: TeamIntakeRecipient[];
  intentIds: string[];
  approvalVersion: string;
  message?: string;
  dispatchStartedAt?: string;
  abandonedAt?: string;
  summary: {
    requested: number;
    selected: number;
    eligible: number;
    awaitingDispatch: number;
    awaitingExecution?: number;
    sending?: number;
    alreadySent: number;
    excluded: number;
    totalSegments: number;
    sent: number;
    delivered: number;
    failed: number;
    uncertain: number;
    responded?: number;
    waiting?: number;
    optedOut: number;
  };
};

export type ScheduleInitialSmsBatchHistoryEntry = {
  reviewVersion: string;
  approvedAt: string;
  status: "complete" | "partial" | "paused";
  selected: number;
  summary: {
    accepted: number;
    delivered: number;
    failed: number;
    uncertain: number;
    awaiting: number;
    excluded: number;
  };
};

export type SmsDeliveryAttempt = {
  attemptId: string;
  churchId: string;
  recipientType: "team_intake" | "notification_intent";
  recipientId: string;
  /** Present on new attempts; legacy records are scoped by recipient lookup. */
  formId?: string;
  notificationIntentId?: string;
  memberId: string;
  provider: string;
  purpose: "initial" | "reminder" | NotificationIntentType;
  status: SmsDeliveryAttemptStatus;
  outcome?: "confirmed" | "failed" | "unknown" | "not_sent";
  failureCode?: string;
  failureMessage?: string;
  createdAt: string;
  updatedAt: string;
  acceptedAt?: string;
  sentAt?: string;
};

export type TeamIntakeBlockoutRange = {
  startDate: string;
  endDate: string;
};

export type TeamIntakeSubmission = {
  submissionId: string;
  formId: string;
  churchId: string;
  firstName: string;
  lastName: string;
  /** Carried onto the member record on apply; absent on older submissions. */
  email?: string;
  title?: string;
  birthDate?: BirthDate | null;
  normalizedName: string;
  /** Absent when the form did not collect this field; empty means explicitly cleared. */
  positionIds?: string[];
  occurrenceAvailability?: Record<string, "available" | "unavailable">;
  blockoutRanges?: TeamIntakeBlockoutRange[];
  notes?: string;
  servingFrequency?: TeamMemberServingFrequency;
  recurringAvailability?: TeamMemberRecurringAvailability;
  status: TeamIntakeSubmissionStatus;
  submittedAt: string;
  reviewedAt?: string;
  reviewedByUid?: string;
  appliedAt?: string;
  appliedByUid?: string;
  appliedMemberId?: string;
  /** True when applying created a new member rather than linking an existing one. */
  appliedMemberCreated?: boolean;
};

export type TeamIntakeMemberDetailField =
  | "title"
  | "firstName"
  | "lastName"
  | "birthDate"
  | "email";

export type TeamIntakePreview = {
  success: boolean;
  churchName: string;
  serviceTimeZone?: string;
  churchLogoUrl?: string;
  form: Pick<
    TeamIntakeForm,
    | "formId"
    | "name"
    | "startDate"
    | "endDate"
    | "requireEmail"
    | "purpose"
    | "enabledFields"
    | "availabilityServices"
    | "availabilityOccurrences"
    | "welcomeMessage"
    | "positionsMessage"
    | "availabilityMessage"
    | "notesMessage"
  >;
  /** Present only for a recipient-bound link; missing fields only are disclosed. */
  recipient?: {
    firstName: string;
    missingFields?: TeamIntakeMemberDetailField[];
    /** Hidden save precondition for this recipient link's occurrence scope. */
    availabilityRevision?: Record<string, number>;
  };
  /** Allowlisted position fields only — the public link never ships internal columns. */
  positions: Pick<TeamPosition, "positionId" | "teamId" | "name" | "icon">[];
  /** Teams referenced by `positions`, for grouping the public form by team. */
  teams: { teamId: string; name: string }[];
};

/** Pairing object without tokenHash (token may be present once on create). */
export type PairingClient = {
  pairingId: string;
  churchId: string;
  label: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  token?: string;
  appAccess?: string;
  platformType?: string;
  surfaceType?: string;
};

export type WorkstationDeviceClient = {
  deviceId: string;
  churchId: string;
  label: string;
  appAccess: string;
  /** When true, booth grant: edit plans, view serving, assign mics. */
  serviceWorkspaceAccess?: boolean;
  platformType?: string;
  status: string;
  createdAt: string;
  lastSeenAt?: string;
  lastOperatorName?: string | null;
  revokedAt?: string | null;
};

export type DisplayDeviceClient = {
  deviceId: string;
  churchId: string;
  label: string;
  surfaceType?: string;
  /** Display output this screen renders; absent falls back to the built-in. */
  outputId?: string | null;
  /** Per-screen setting overrides applied on top of the display defaults. */
  settings?: Record<string, unknown> | null;
  status: string;
  createdAt: string;
  lastSeenAt?: string;
  revokedAt?: string | null;
};

export type RedeemWorkstationPairingResponse = {
  success: boolean;
  credential?: string;
  sessionEstablished?: boolean;
  bootstrap?: AuthBootstrap;
  device: WorkstationDeviceClient;
};

export type RedeemDisplayPairingResponse = {
  success: boolean;
  credential: string;
  device: DisplayDeviceClient;
};

export type DesktopAuthStartResponse = {
  success: boolean;
  clientType: DesktopAuthClientType;
  desktopAuthId: string;
  desktopAuthSecret: string;
  browserUrl: string;
  expiresAt: string;
  pollIntervalMs: number;
};

export type DesktopAuthClientType = "electron" | "capacitor";

export type EmailCodeChallengeFields = {
  requiresEmailCode?: boolean;
  pendingAuthId?: string;
  verificationEmail?: string;
  redirectStarted?: boolean;
};

export type DesktopAuthCompleteResponse = {
  success: boolean;
  status: DesktopAuthStatus;
  clientType?: DesktopAuthClientType;
  pendingAuthId?: string | null;
  verificationEmail?: string | null;
  exchangeCode?: string | null;
};

export type DesktopAuthStatusResponse = {
  success: boolean;
  status: DesktopAuthStatus;
  /** Present only after completion, bound to the identity that finished the broker request. */
  userId?: string | null;
  pendingAuthId?: string | null;
  verificationEmail?: string | null;
  exchangeCode?: string | null;
  exchangeCodeExpiresAt?: string | null;
};

export type DevicePairingKind = "workstation" | "display";
export type DevicePairingRequestStatus =
  | "pending"
  | "awaiting_exchange"
  | "redeemed"
  | "expired"
  | "failed";
export type DevicePairingRequestPreview = {
  requestId: string;
  kind: DevicePairingKind;
  platformType: "electron" | "web" | null;
  status: DevicePairingRequestStatus;
  createdAt: string;
  expiresAt: string;
};
export type DevicePairingRequestStartResponse = {
  success: boolean;
  requestId: string;
  requestSecret: string;
  approvalUrl: string;
  status: DevicePairingRequestStatus;
  expiresAt: string;
  pollIntervalMs: number;
};
export type DevicePairingRequestStatusResponse = {
  success: boolean;
  status: DevicePairingRequestStatus;
  expiresAt: string;
};

/** Reusable creation settings only; scheduling and response data never belong here. */
export type IntakeFormDefaults = {
  general_intake?: {
    enabledFields: TeamIntakeFieldId[];
    welcomeMessage: string;
    positionsMessage: string;
    availabilityMessage: string;
    notesMessage: string;
  };
  team_availability?: { welcomeMessage: string; availabilityMessage: string };
};
export type IntakeFormDefaultsResponse = {
  success: boolean;
  defaults: IntakeFormDefaults;
  revisions: Record<"general_intake" | "team_availability", string>;
  canEdit: boolean;
};
