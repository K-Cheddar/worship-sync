/* eslint-disable testing-library/no-node-access -- Compare the decorative icon SVG directly to verify its identity. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Fragment, useMemo, type ContextType, type PropsWithChildren, type ReactElement, type SVGProps } from "react";
import {
  HashRouter,
  MemoryRouter,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { TeamsNavigationGuardProvider } from "./TeamsNavigationGuardContext";
import TeamsAndServices from "./TeamsAndServices";
import { TeamsPageProvider } from "./TeamsPageContext";
import TeamsMobileNavigation from "./components/TeamsMobileNavigation";
import PrimaryNavigation from "../../components/PrimaryNavigation/PrimaryNavigation";
import { GlobalInfoContext } from "../../context/globalInfo";
import { ToastContext, ToastProvider, useToast } from "../../context/toastContext";
import { createMockGlobalContext } from "../../test/mocks";
import {
  addTeamRosterMemberToTeam,
  getTeamRosterMemberProfile,
  updateTeamRosterMemberProfile,
  createTeamPosition,
  createTeamRosterMember,
  createTeamSchedule,
  addTeamSchedulePositionSlot,
  deleteTeamPosition,
  getServicePlanMicrophones,
  getServiceEquipment,
  getTeamScheduleDetail,
  getTeamSchedulePublicLink,
  ensureTeamScheduleForPeriod,
  getNotificationIntents,
  getTeamsBootstrap,
  getTeamScheduleCommunicationReadiness,
  getTeamScheduleEmailOperation,
  getTeamScheduleEmailOperations,
  authorizeTeamScheduleEmail,
  getSchedulingAutomation,
  previewSchedulingCycle,
  listServicePlans,
  reviewTeamScheduleEmail,
  sendTeamSchedule,
  publishTeamSchedule,
  unpublishTeamSchedule,
  updateTeam,
  updateTeamPosition,
  updateTeamSchedule,
  updateTeamScheduleAssignment,
  updateTeamScheduleAssignmentsBatch,
  updateTeamScheduleAssignmentMicrophones,
  updateTeamScheduleAssignmentIems,
  updateTeamScheduleAssignmentSwap,
  removeTeamSchedulePositionSlot,
  removeTeamScheduleGuest,
} from "../../api/auth";
import type { TeamSchedulePayload } from "../../api/auth";
import type { ScheduleEmailOperationStatus } from "../../api/auth";
import type {
  NotificationIntent,
  PublishedScheduleNotificationStatus,
  TeamRecord,
  TeamSchedule,
  TeamScheduleSummary,
  TeamService,
  TeamsBootstrap,
} from "../../api/authTypes";
import ScheduleEditForm from "./schedule/ScheduleEditForm";
import { applyPendingScheduleCellEdits, type PendingScheduleCellEdit } from "./schedule/ScheduleTab";
import { writeTeamScheduleAdminLayout } from "./teamScheduleAdminLayout";
import { buildTeamsRestoreNavigationState } from "./teamsReturnNavigation";
import { calendarMonthRange, shiftRange } from "./rangeSelection";
import { setServerTimeOffset } from "../../utils/serverTime";
import { serviceDateTimeInTimeZone } from "../../utils/teamScheduleOccurrences";
import type { AuthenticatedSseHandlers } from "../../utils/authenticatedSse";
import { PAGE_APPEARANCES } from "../pageAppearances";
import { getLucideIconInnerMarkup } from "../../test/lucideIconTestUtils";

const mockTeamsSseConnections: Array<{
  path: string;
  handlers: AuthenticatedSseHandlers;
  close: jest.Mock;
}> = [];
const mockConnectAuthenticatedSse = jest.fn(
  (path: string, handlers: AuthenticatedSseHandlers) => {
    const close = jest.fn();
    mockTeamsSseConnections.push({ path, handlers, close });
    return close;
  },
);

jest.mock("../../utils/authenticatedSse", () => ({
  connectAuthenticatedSse: (...args: unknown[]) =>
    mockConnectAuthenticatedSse(...(args as [string, AuthenticatedSseHandlers])),
}));

jest.mock("../../utils/lazyRoute", () => {
  const react = jest.requireActual("react") as typeof import("react");
  const testControl = {
    delayNextImport: false,
    delayedImports: [] as Array<() => Promise<void>>,
    reset: () => {
      testControl.delayNextImport = false;
      testControl.delayedImports.length = 0;
    },
  };

  return {
    lazyRoute: <T extends import("react").ComponentType<any>>(
      load: () => Promise<{ default: T }>,
    ) => {
      return react.lazy(() => {
        if (!testControl.delayNextImport) return load();
        testControl.delayNextImport = false;
        return new Promise<{ default: T }>((resolve, reject) => {
          testControl.delayedImports.push(async () => {
            try {
              resolve(await load());
            } catch (error) {
              reject(error);
            }
          });
        });
      });
    },
    __testControl: testControl,
  };
});

let mockState: unknown;
const mockDispatch = jest.fn();
let originalMatchMedia: typeof window.matchMedia;
let restoreResizeObserver: (() => void) | null = null;

jest.mock("@tabler/icons-react", () => ({
  IconVideo: (props: SVGProps<SVGSVGElement>) => <svg {...props} />,
}));

jest.mock("../../hooks", () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: unknown) => unknown) => selector(mockState),
}));

jest.mock("../../containers/Toolbar/ToolbarElements/UserSection", () => () => (
  <div>User</div>
));

jest.mock("../../components/HomeToolbarMenu/HomeToolbarMenu", () => {
  const react = jest.requireActual("react") as typeof import("react");
  return ({
    menuRenderer,
  }: {
    menuRenderer?: (menuItems: import("../../types").MenuItemType[]) => import("react").ReactNode;
  }) =>
    window.matchMedia("(max-width: 640px)").matches && menuRenderer
      ? menuRenderer([{ text: "Home", to: "/home" }])
      : react.createElement("button", { type: "button" }, "Menu");
});

jest.mock("./pages/TeamsFormsPage", () => ({
  __esModule: true,
  default: () => {
    throw new Error("Forms section crashed.");
  },
}));

jest.mock("../../api/auth", () => ({
  AuthApiError: class AuthApiError extends Error {
    status?: number;
    isReachabilityError: boolean;
    details?: unknown;

    constructor(
      message: string,
      options: {
        status?: number;
        isReachabilityError?: boolean;
        details?: unknown;
      } = {},
    ) {
      super(message);
      this.name = "AuthApiError";
      this.status = options.status;
      this.isReachabilityError = Boolean(options.isReachabilityError);
      this.details = options.details;
    }
  },
  addTeamRosterMemberToTeam: jest.fn(),
  getTeamRosterMemberProfile: jest.fn(),
  updateTeamRosterMemberProfile: jest.fn(),
  manageVolunteerPersonalAccess: jest.fn().mockResolvedValue({ enabled: false }),
  getTeamsBootstrap: jest.fn(),
  getSchedulingAutomation: jest.fn().mockResolvedValue({ success: true, savedCycle: null, savedActions: [] }),
  previewSchedulingCycle: jest.fn(),
  getChurchMessagingStatus: jest.fn().mockResolvedValue({
    success: true,
    messaging: {
      churchId: "church-test",
      setupStatus: "not_configured",
      senderPhoneNumber: "",
      registrationStatus: "not_configured",
      configurationVerificationStatus: "not_configured",
      providerReady: false,
      manualSmsEnabled: false,
      manualSmsAvailable: false,
      automaticSmsAuthorized: false,
      automaticSmsServerGateEnabled: false,
      automaticSmsAvailable: false,
      automaticSmsReadinessMessage: "",
      revision: 0,
      updatedAt: "",
      problems: [],
    },
  }),
  getTeamScheduleDetail: jest.fn(),
  getTeamScheduleChangeSummary: jest.fn().mockResolvedValue({
    success: true,
    scheduleId: "schedule-test",
    scheduleRevision: "",
    state: "ready",
    summary: {
      baselineSource: "publication",
      baselineCreatedAt: "",
      scheduleRevision: "",
      changeCount: 0,
      affectedVolunteerCount: 0,
      categoryCounts: {
        newAssignments: 0,
        removedAssignments: 0,
        reassignedSlots: 0,
        positionChanges: 0,
        positionNameChanges: 0,
        serviceChanges: 0,
      },
    },
  }),
  getTeamScheduleChangeDetails: jest.fn().mockResolvedValue({
    success: true,
    scheduleId: "schedule-test",
    scheduleRevision: "",
    state: "ready",
    changes: [],
  }),
  getTeamSchedulePublicLink: jest.fn(),
  getTeamAvailabilityManagementData: jest.fn().mockResolvedValue({ success: true, members: [] }),
  ensureTeamScheduleForPeriod: jest.fn(),
  reviewTeamScheduleEmail: jest.fn(),
  getTeamScheduleCommunicationReadiness: jest.fn().mockResolvedValue({
    success: true, email: { status: "available", message: "Email is configured; a live processor run is required.",
      processorMode: "live-required", automaticSettingsRequired: false },
    sms: { status: "requires_setup", message: "Text provider setup is waiting for approval.", automaticSettingsRequired: false },
  }),
  getTeamScheduleEmailOperation: jest.fn(),
  getTeamScheduleEmailOperations: jest.fn().mockResolvedValue({ success: true, operations: [] }),
  authorizeTeamScheduleEmail: jest.fn(),
  sendTeamSchedule: jest.fn(),
  publishTeamSchedule: jest.fn(),
  unpublishTeamSchedule: jest.fn(),
  getScheduleInitialSmsRecipients: jest.fn().mockResolvedValue({
    success: true,
    historyComplete: true,
    dispatchEnabled: false,
    dispatchReadinessMessage: "Schedule text messages aren't available yet. Check back later.",
    privacySafe: true,
    hasPreparedSelection: false,
    scheduleId: "schedule-test",
    published: true,
    batchId: "",
    selectedMemberIds: [],
    recipients: [],
    summary: { assigned: 0, total: 0, eligible: 0, alreadySent: 0, failed: 0, uncertain: 0, missingConsent: 0, optedOut: 0, missingPhone: 0, ineligible: 0 },
  }),
  getAvailabilityNotificationBatch: jest.fn(),
  prepareScheduleInitialSmsBatch: jest.fn(),
  dispatchAvailabilityNotificationBatch: jest.fn(),
  getNotificationIntents: jest.fn().mockResolvedValue({ success: true, intents: [], nextCursor: "", limit: 20 }),
  listServicePlans: jest.fn(),
  getServicePlanMicrophones: jest.fn(),
  getServiceEquipment: jest.fn(),
  saveServicePlanMicrophones: jest.fn(),
  createTeamPosition: jest.fn(),
  updateTeamPosition: jest.fn(),
  updateTeamScheduleAssignment: jest.fn(),
  updateTeamScheduleAssignmentsBatch: jest.fn(),
  updateTeamScheduleAssignmentMicrophones: jest.fn(),
  updateTeamScheduleAssignmentIems: jest.fn(),
  updateTeamScheduleAssignmentSwap: jest.fn(),
  archiveTeamPosition: jest.fn(),
  deleteTeamPosition: jest.fn(),
  createTeamRosterMember: jest.fn(),
  updateTeamRosterMember: jest.fn(),
  archiveTeamRosterMember: jest.fn(),
  deleteTeamRosterMember: jest.fn(),
  createTeam: jest.fn(),
  updateTeam: jest.fn(),
  archiveTeam: jest.fn(),
  deleteTeam: jest.fn(),
  createTeamSchedule: jest.fn(),
  addTeamSchedulePositionSlot: jest.fn(),
  removeTeamSchedulePositionSlot: jest.fn(),
  updateTeamSchedule: jest.fn(),
  archiveTeamSchedule: jest.fn(),
  deleteTeamSchedule: jest.fn(),
  removeTeamScheduleGuest: jest.fn(),
}));

const mockChurchServiceTimeZone = {
  status: "ready" as "loading" | "ready" | "error",
  timeZone: "America/New_York" as string | null,
  isConfigured: true,
  legacyTimeZoneSuggestion: null,
  refreshIssue: null as { kind: "unavailable" | "authentication" | "permission" | "configuration"; since: number } | null,
  refresh: jest.fn().mockResolvedValue(undefined),
};

jest.mock("../../context/churchServiceTimeZone", () => ({
  useChurchServiceTimeZone: () => mockChurchServiceTimeZone,
}));

const mockGetTeamsBootstrap = jest.mocked(getTeamsBootstrap);
const mockGetSchedulingAutomation = jest.mocked(getSchedulingAutomation);
const mockPreviewSchedulingCycle = jest.mocked(previewSchedulingCycle);
const mockGetTeamScheduleDetail = jest.mocked(getTeamScheduleDetail);
const mockGetTeamSchedulePublicLink = jest.mocked(getTeamSchedulePublicLink);
const mockEnsureTeamScheduleForPeriod = jest.mocked(ensureTeamScheduleForPeriod);
const mockGetNotificationIntents = jest.mocked(getNotificationIntents);
const mockSendTeamSchedule = jest.mocked(sendTeamSchedule);
const mockReviewTeamScheduleEmail = jest.mocked(reviewTeamScheduleEmail);
const mockGetTeamScheduleCommunicationReadiness = jest.mocked(getTeamScheduleCommunicationReadiness);
const mockAuthorizeTeamScheduleEmail = jest.mocked(authorizeTeamScheduleEmail);
const mockGetTeamScheduleEmailOperation = jest.mocked(getTeamScheduleEmailOperation);
const mockGetTeamScheduleEmailOperations = jest.mocked(getTeamScheduleEmailOperations);
const makeTestScheduleEmailOperation = (): ScheduleEmailOperationStatus => ({
  operationId: "scheduled-email-test-operation", state: "pending", authorizedAt: "2026-11-04T12:00:00.000Z",
  updatedAt: "2026-11-04T12:00:00.000Z", completedAt: "", retryAt: "",
  progress: { total: 1, accepted: 0, alreadyCovered: 0, queued: 1, processing: 0, waitingToRetry: 0,
    suppressed: 0, failed: 0, needsReview: 0 },
  recipients: [{ memberId: "member-avery", memberName: "Avery", status: "queued" }],
});
const mockPublishTeamSchedule = jest.mocked(publishTeamSchedule);
const mockUnpublishTeamSchedule = jest.mocked(unpublishTeamSchedule);
const mockListServicePlans = jest.mocked(listServicePlans);
const mockGetServicePlanMicrophones = jest.mocked(getServicePlanMicrophones);
const mockGetServiceEquipment = jest.mocked(getServiceEquipment);
const mockCreateTeamPosition = jest.mocked(createTeamPosition);
const mockUpdateTeamPosition = jest.mocked(updateTeamPosition);
const mockUpdateTeamSchedule = jest.mocked(updateTeamSchedule);
const mockDeleteTeamPosition = jest.mocked(deleteTeamPosition);
const mockUpdateTeamScheduleAssignment = jest.mocked(
  updateTeamScheduleAssignment,
);
const mockUpdateTeamScheduleAssignmentsBatch = jest.mocked(updateTeamScheduleAssignmentsBatch);
const mockUpdateTeamScheduleAssignmentMicrophones = jest.mocked(
  updateTeamScheduleAssignmentMicrophones,
);
const mockUpdateTeamScheduleAssignmentIems = jest.mocked(updateTeamScheduleAssignmentIems);
const mockUpdateTeamScheduleAssignmentSwap = jest.mocked(
  updateTeamScheduleAssignmentSwap,
);
const mockCreateTeamRosterMember = jest.mocked(createTeamRosterMember);
const mockCreateTeamSchedule = jest.mocked(createTeamSchedule);
const mockAddTeamSchedulePositionSlot = jest.mocked(addTeamSchedulePositionSlot);
const mockRemoveTeamSchedulePositionSlot = jest.mocked(removeTeamSchedulePositionSlot);

const mockPublicationReviewStatus = (scheduleId: string, scheduleUpdatedAt = "") => {
  const review = (published: boolean): PublishedScheduleNotificationStatus => ({
    enabled: true,
    channels: { email: true, sms: false },
    effectiveChannel: "email",
    effectiveChannelSource: "church",
    emailServerGateEnabled: true,
    emailProviderReady: true,
    smsServerGateEnabled: true,
    smsMessagingReady: true,
    published,
    actionState: published ? "pending" : "",
    publicationReviewRevision: {
      churchId: "church-1",
      teamId: "team-main",
      scheduleId,
      scheduleUpdatedAt,
      churchSettingsRevision: 1,
      teamSettingsRevision: 0,
      channelSettingsRevision: 1,
      smsAuthorizationRevision: 0,
      messagingConfigRevision: 1,
      reviewedAt: "2026-11-04T12:00:00.000Z",
      hasExistingAction: published,
      configuredChannels: { email: true, sms: false },
      willQueueChannels: { email: !published, sms: false },
    },
  });
  mockGetNotificationIntents.mockImplementation(async () => ({
    success: true,
    intents: [],
    nextCursor: "",
    limit: 20,
    publishedScheduleNotification: review(
      mockPublishTeamSchedule.mock.calls.some(([, id]) => id === scheduleId),
    ),
  }));
};
const mockUpdateTeam = jest.mocked(updateTeam);
const lazyRouteTestControl = jest.requireMock("../../utils/lazyRoute")
  .__testControl as {
    delayNextImport: boolean;
    delayedImports: Array<() => Promise<void>>;
    reset: () => void;
  };
const sundayOccurrenceId = "service-sunday@2026-07-05T10:00:00.000Z";

type TeamsBootstrapResponse = Awaited<ReturnType<typeof getTeamsBootstrap>>;
// Fixtures always supply fully-hydrated schedules; the real bootstrap type
// allows summaries too, which would block reads of `assignments` here.
type TestTeamsBootstrap = Omit<TeamsBootstrap, "schedules"> & {
  schedules: TeamSchedule[];
  services?: TeamService[];
};
type CreateTeamPositionResponse = Awaited<ReturnType<typeof createTeamPosition>>;
type UpdateTeamPositionResponse = Awaited<ReturnType<typeof updateTeamPosition>>;
type CreateTeamRosterMemberResponse = Awaited<
  ReturnType<typeof createTeamRosterMember>
>;
type CreateTeamScheduleResponse = Awaited<ReturnType<typeof createTeamSchedule>>;
type DeleteTeamPositionResponse = Awaited<ReturnType<typeof deleteTeamPosition>>;
type UpdateTeamResponse = Awaited<ReturnType<typeof updateTeam>>;
type UpdateTeamScheduleAssignmentResponse = Awaited<
  ReturnType<typeof updateTeamScheduleAssignment>
>;
type UpdateTeamScheduleAssignmentMicrophonesResponse = Awaited<
  ReturnType<typeof updateTeamScheduleAssignmentMicrophones>
>;
type UpdateTeamScheduleAssignmentIemsResponse = Awaited<
  ReturnType<typeof updateTeamScheduleAssignmentIems>
>;
type UpdateTeamScheduleAssignmentsBatchResponse = Awaited<
  ReturnType<typeof updateTeamScheduleAssignmentsBatch>
>;
type UpdateTeamScheduleAssignmentSwapResponse = Awaited<
  ReturnType<typeof updateTeamScheduleAssignmentSwap>
>;

const asTeamsBootstrapResponse = (
  value: TestTeamsBootstrap,
): TeamsBootstrapResponse => ({ rosterMembersComplete: true, ...value });

const makeMatchMedia = (matches: boolean): typeof window.matchMedia =>
  jest.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    addListener: jest.fn(),
    removeListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })) as unknown as typeof window.matchMedia;

const makeViewportMatchMedia = (width: number): typeof window.matchMedia =>
  jest.fn().mockImplementation((query: string) => {
    const minWidth = query.match(/\(min-width:\s*(\d+)px\)/)?.[1];
    const maxWidth = query.match(/\(max-width:\s*(\d+)px\)/)?.[1];
    return {
      matches: minWidth ? width >= Number(minWidth) : maxWidth ? width <= Number(maxWidth) : false,
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      addListener: jest.fn(),
      removeListener: jest.fn(),
      dispatchEvent: jest.fn(),
    };
  }) as unknown as typeof window.matchMedia;

const installScheduleResizeObserver = () => {
  const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  let notifyResize: ResizeObserverCallback | null = null;
  class ControlledResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      notifyResize = callback;
    }

    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: ControlledResizeObserver,
  });
  restoreResizeObserver = () => {
    if (previousDescriptor) {
      Object.defineProperty(globalThis, "ResizeObserver", previousDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
    restoreResizeObserver = null;
  };

  return (width: number) => {
    if (!notifyResize) throw new Error("The schedule workspace has not been observed.");
    const target = document.createElement("div");
    notifyResize(
      [{ target, contentRect: { width } as DOMRectReadOnly } as unknown as ResizeObserverEntry],
      {} as ResizeObserver,
    );
  };
};

const baseBootstrap: TestTeamsBootstrap = {
  success: true,
  members: [],
  positions: [],
  teams: [
    {
      teamId: "team-main",
      churchId: "church-1",
      name: "Main Team",
      memberIds: [],
    },
  ],
  services: [],
  schedules: [],
};

const schedulingSettings = {
  frequency: "monthly" as const,
  preparationDay: 24,
  availabilityRequestLeadDays: 14,
  followUpAfterDays: 3,
  leaderSummaryAfterDays: 3,
  availabilityResponseLeadDays: 3 as const,
  upcomingServiceReminderAfterDays: 7,
  localExecutionTime: "09:00",
  publicationPolicy: "manual" as const,
};

const schedulingAutomationResponse = (teamId: string | null) => ({
  success: true,
  churchId: "church-1",
  team: teamId ? { teamId, name: teamId === "team-main" ? "Main Team" : "Second Team" } : null,
  serviceTimeZone: "America/New_York",
  defaults: {
    settingsId: "church-defaults",
    churchId: "church-1",
    teamId: null,
    scopeType: "church_defaults",
    settings: schedulingSettings,
    revision: 1,
    availabilityAutomationEnabled: false,
    availabilityFormCreationEnabled: false,
    availabilityEmailDeliveryEnabled: false,
    availabilityRequestNotificationChannel: "off",
    availabilityFollowUpNotificationChannel: "off",
    assignmentConfirmationFollowUpNotificationChannel: "off",
    upcomingServiceReminderNotificationChannel: "off",
    automaticPublishedScheduleNotificationsEnabled: false,
    automaticAssignmentConfirmationFollowUpsEnabled: false,
    automaticUpcomingServiceRemindersEnabled: false,
    automaticDraftPreparationEnabled: false,
    automaticSmsDeliveryEnabled: false,
  },
  override: teamId ? {
    settingsId: `override-${teamId}`,
    churchId: "church-1",
    teamId,
    scopeType: "team_override",
    mode: "inherit",
    settings: null,
    revision: 0,
  } : null,
  effective: {
    mode: "inherit",
    enabled: true,
    settings: schedulingSettings,
    configurationRevision: "church:1",
    source: "church",
  },
  savedCycle: null,
  savedActions: [],
}) as unknown as Awaited<ReturnType<typeof getSchedulingAutomation>>;

const scheduleBootstrap: TestTeamsBootstrap = {
  success: true,
  positions: [
    {
      positionId: "position-vocal",
      churchId: "church-1",
      teamId: "team-main",
      name: "Vocal",
      icon: "mic",
    },
    {
      positionId: "position-keys",
      churchId: "church-1",
      teamId: "team-main",
      name: "Keys",
      icon: "keys",
    },
  ],
  members: [
    {
      memberId: "member-avery",
      churchId: "church-1",
      firstName: "Avery",
      lastName: "Stone",
      positionIds: ["position-vocal", "position-keys"],
      blockoutDates: [],
      notes: "",
    },
    {
      memberId: "member-morgan",
      churchId: "church-1",
      firstName: "Morgan",
      lastName: "Lee",
      positionIds: ["position-vocal"],
      blockoutDates: [
        { startDate: "2026-07-05", endDate: "2026-07-05", notes: "" },
      ],
      notes: "",
    },
  ],
  teams: [
    {
      teamId: "team-main",
      churchId: "church-1",
      name: "Main Team",
      memberIds: ["member-avery", "member-morgan"],
    },
  ],
  services: [],
  schedules: [
    {
      scheduleId: "schedule-july",
      churchId: "church-1",
      name: "July",
      teamId: "team-main",
      startDate: "2026-07-01",
      endDate: "2026-07-31",
      serviceIds: ["service-sunday"],
      occurrences: [
        {
          occurrenceId: sundayOccurrenceId,
          serviceId: "service-sunday",
          name: "Sunday",
          startsAt: "2026-07-05T10:00:00.000Z",
        },
      ],
      assignments: {
        [sundayOccurrenceId]: {
          "position-keys::0": { primaryMemberId: "member-avery" },
        },
      },
    },
  ],
};

const mockSharedServices = [
  {
    id: "service-sunday",
    name: "Sunday",
    timerType: "countdown",
    reccurence: "one_time",
    dateTimeISO: "2026-07-05T10:00",
    color: "#ffffff",
    background: "#000000a1",
  },
];

const octoberSaturdayService = (serviceId: string, positionId: string): TeamService => ({
  ...mockSharedServices[0],
  id: serviceId,
  serviceId,
  churchId: "church-1",
  name: "Saturday service",
  timerType: "countdown",
  reccurence: "weekly",
  dayOfWeek: 6,
  time: "10:00",
  positionRequirements: [{ positionId, count: 1 }],
});

const newYorkOctoberStart = (day: number, time: string) => {
  const startsAt = serviceDateTimeInTimeZone(
    `2026-10-${String(day).padStart(2, "0")}`,
    time,
    "America/New_York",
  );
  if (!startsAt) throw new Error(`Could not resolve October ${day} at ${time}.`);
  return startsAt.toISOString();
};

const octoberServiceOccurrences = (
  serviceId: string,
  name: string,
  positionId: string,
  days: number[],
) => days.map((day) => {
  const startsAt = newYorkOctoberStart(day, "10:00");
  return {
    occurrenceId: `${serviceId}@${startsAt}`,
    serviceId,
    name,
    startsAt,
    positionRequirements: [{ positionId, count: 1 }],
  };
});

const makeMockState = () => ({
  undoable: {
    present: {
      serviceTimes: {
        list: mockSharedServices,
      },
    },
  },
});

const TeamsLocationProbe = () => {
  const location = useLocation();
  return <div data-testid="teams-location">{JSON.stringify({ pathname: location.pathname, state: location.state })}</div>;
};

let retainedShadowRetry: (() => void) | undefined;
const CaptureShadowRetry = ({ children }: PropsWithChildren) => {
  const toast = useToast();
  const value = useMemo(() => ({ ...toast, showToast: (...args: Parameters<typeof toast.showToast>) => {
    const [data] = args;
    if (typeof data !== "string" && String(data.message).includes("Couldn't save this shadow assignment")) {
      // React element props retain the toast action; this does not traverse DOM nodes.
      // eslint-disable-next-line testing-library/no-node-access
      const content = data.children as ReactElement<{ children: ReactElement<{ onClick: () => void }> }>;
      // eslint-disable-next-line testing-library/no-node-access
      retainedShadowRetry = content.props.children.props.onClick;
    }
    return toast.showToast(...args);
  } }), [toast]);
  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
};

const renderTeams = (
  initialEntry: string | { pathname: string; state?: unknown } = "/teams-and-services",
  contextOverrides: Record<string, unknown> = {},
  captureShadowRetry = false,
) => {
  const ToastObserver = captureShadowRetry ? CaptureShadowRetry : Fragment;
  const tree = () => (
    <MemoryRouter initialEntries={[initialEntry]}>
      <GlobalInfoContext.Provider
        value={
          createMockGlobalContext(contextOverrides) as ContextType<
            typeof GlobalInfoContext
          >
        }
      >
        <ToastProvider>
          <ToastObserver>
          <Routes>
            <Route path="/teams-and-services/*" element={<TeamsAndServices />} />
            <Route path="/home" element={<><main data-testid="home-route">Home</main><PrimaryNavigation /></>} />
          </Routes>
          <TeamsLocationProbe />
          </ToastObserver>
        </ToastProvider>
      </GlobalInfoContext.Provider>
    </MemoryRouter>
  );
  const view = render(tree());
  return {
    ...view,
    rerenderWithCurrentTestState: () => view.rerender(tree()),
  };
};

const renderTeamsWithHashRouter = (initialPath: string) => {
  window.history.replaceState({}, "", `/#${initialPath}`);
  return render(
    <HashRouter>
      <GlobalInfoContext.Provider
        value={createMockGlobalContext() as ContextType<typeof GlobalInfoContext>}
      >
        <ToastProvider>
          <Routes>
            <Route path="/teams-and-services/*" element={<TeamsAndServices />} />
          </Routes>
          <TeamsLocationProbe />
        </ToastProvider>
      </GlobalInfoContext.Provider>
    </HashRouter>,
  );
};

const waitForTeamsBootstrap = async () => {
  await screen.findByRole("heading", { name: /^Schedules$/i }, { timeout: 8000 });
};

const sectionNavigation = (hidden = false) =>
  within(screen.getByRole("navigation", { name: "Teams and Services sections", hidden }));

const openTeamsNavigationIfNeeded = async (
  user: ReturnType<typeof userEvent.setup>,
) => {
  const openButton = screen.queryByRole("button", { name: /Open menu/i });
  if (openButton) {
    await user.click(openButton);
  }
};

const waitForScheduleGrid = async () => {
  await waitForTeamsBootstrap();
  if (screen.queryAllByRole("button", { name: /Vocal/i }).length === 0) {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(screen.getByRole("menuitem", { name: "Schedule history" }));
    await user.click(await screen.findByRole("button", { name: /July/i }));
  }
  await screen.findAllByRole("button", { name: /Vocal/i }, { timeout: 8000 });
};

/**
 * Open a schedule assignment cell. Occupied slots start on an actions menu
 * (Find a sub / Add shadow / More options / …); pass `occupiedAction` to enter
 * the member picker, or leave it unset to default to "Find a sub".
 */
const openVocalSlot = async (
  user: ReturnType<typeof userEvent.setup>,
  cellName: RegExp = /Sunday Vocal/i,
  occupiedAction:
    | "Find a sub"
    | "Add shadow"
    | "Add reverse shadow"
    | "More options" = "Find a sub",
) => {
  await waitForScheduleGrid();
  const cell = await screen.findByRole("button", { name: cellName }, { timeout: 3000 });
  await user.click(cell);
  const occupiedMenuItem = screen.queryByRole("menuitem", {
    name: new RegExp(`^${occupiedAction}$`, "i"),
  });
  if (occupiedMenuItem) {
    await user.click(occupiedMenuItem);
  }
  return screen.findByRole("combobox", { name: /Sunday Vocal/i }, { timeout: 3000 });
};

describe("Teams", () => {
  it("passes the authoritative bootstrap identity through the real Teams provider to member rows", async () => {
    const self = {
      memberId: "member-self",
      churchId: "church-1",
      firstName: "Rae",
      lastName: "Kim",
      positionIds: [],
      blockoutDates: [],
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      selfMemberId: self.memberId,
      members: [self],
    }));

    renderTeams("/teams-and-services/members");
    expect(await screen.findAllByRole("button", { name: /Create member/i })).not.toHaveLength(0);
    expect(await screen.findByText("You")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Rae Kim/ })).toBeInTheDocument();
  });

  it("overlays pending local schedule cells on incoming snapshots and keeps unrelated remote cells", () => {
    const incoming: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      microphoneAssignments: {
        [sundayOccurrenceId]: {
          "position-keys::0": ["mic-old"],
          "position-vocal::0": ["mic-from-other-device"],
        },
      },
    };
    const pending: PendingScheduleCellEdit = {
      churchId: "church-1",
      scheduleId: "schedule-july",
      field: "microphoneAssignments",
      occurrenceId: sundayOccurrenceId,
      cellKey: "position-keys::0",
      value: ["mic-latest-local"],
      sequence: 2,
    };

    const merged = applyPendingScheduleCellEdits(incoming, [pending]);
    expect(merged.microphoneAssignments?.[sundayOccurrenceId]).toEqual({
      "position-keys::0": ["mic-latest-local"],
      "position-vocal::0": ["mic-from-other-device"],
    });
  });

  // Coverage + suite load makes lazy routes and schedule grids slower than the
  // default 5s Jest budget; keep headroom without masking real hangs.
  jest.setTimeout(30_000);
  let originalLocationHref = "";
  let originalClipboard: PropertyDescriptor | undefined;

  // Warm the lazy route chunks used by these tests so the first visit does not
  // sit in Suspense while findBy polls — under CI load that race can hang until
  // the suite timeout instead of failing cleanly.
  beforeAll(async () => {
    await Promise.all([
      import("./pages/TeamsMicrophonesPage"),
      import("./pages/TeamsPlansPage"),
      import("./pages/TeamsSchedulesPage"),
      import("./pages/SchedulingSettingsPage"),
      import("./pages/TeamsMembersPage"),
      import("./pages/TeamsPositionsPage"),
      import("./pages/TeamsFormsPage"),
      import("./pages/TeamsGroupsPage"),
    ]);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    mockTeamsSseConnections.length = 0;
    mockConnectAuthenticatedSse.mockClear();
    mockChurchServiceTimeZone.status = "ready";
    mockChurchServiceTimeZone.timeZone = "America/New_York";
    mockChurchServiceTimeZone.isConfigured = true;
    mockChurchServiceTimeZone.refreshIssue = null;
    lazyRouteTestControl.reset();
    originalLocationHref = window.location.href;
    originalMatchMedia = window.matchMedia;
    // Prefer the table layout in these tests so cell roles and grid assertions
    // stay stable; production defaults to the card ("board") layout.
    window.matchMedia = makeMatchMedia(false);
    writeTeamScheduleAdminLayout("grid");
    mockState = makeMockState();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(baseBootstrap),
    );
    mockPreviewSchedulingCycle.mockResolvedValue({
      success: true,
      preview: {
        cycle: { serviceTimeZone: "America/New_York" },
        actions: [],
        requestTiming: null,
      },
      savedCycle: null,
      isUnsavedPreview: true,
    } as unknown as Awaited<ReturnType<typeof previewSchedulingCycle>>);
    mockListServicePlans.mockResolvedValue({ success: true, servicePlans: [] });
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [],
      audiences: [],
    });
    mockGetServiceEquipment.mockResolvedValue({ success: true, equipment: [] });
    mockGetNotificationIntents.mockResolvedValue({
      success: true,
      intents: [],
      nextCursor: "",
      limit: 20,
    });
    mockGetTeamScheduleCommunicationReadiness.mockResolvedValue({
      success: true,
      scheduleId: "schedule-test",
      email: { status: "available", message: "Email is configured; a live processor run is required.",
        processorMode: "live-required", automaticSettingsRequired: false },
      sms: { status: "requires_setup", message: "Text provider setup is waiting for approval.", automaticSettingsRequired: false },
    });
    mockAuthorizeTeamScheduleEmail.mockResolvedValue({ success: true, operation: makeTestScheduleEmailOperation() });
    mockGetTeamScheduleEmailOperation.mockResolvedValue({ success: true, operation: makeTestScheduleEmailOperation() });
    mockGetTeamScheduleEmailOperations.mockImplementation(async () => ({ success: true,
      operations: mockAuthorizeTeamScheduleEmail.mock.calls.length ? [makeTestScheduleEmailOperation()] : [] }));
    mockReviewTeamScheduleEmail.mockImplementation(async (_churchId, _scheduleId, memberIds = []) => ({
      success: true,
      channelAvailable: true,
      unavailableReason: "",
      recipients: [{ memberId: "member-avery", memberName: "Avery", eligible: true, reason: "",
        assignmentCount: 1, totalAssignmentCount: 1, responseSummary: { accepted: 0, pending: 1, declined: 0 }, assignments: [] }],
      selectedMemberIds: memberIds,
      counts: { assigned: 1, eligible: 1, selected: memberIds.length, selectedAssignments: memberIds.length,
        alreadyCovered: 0, emailUnavailable: 0, excluded: 0 },
      reviewToken: memberIds.length ? "review-token" : "",
      preview: memberIds.length ? { recipientMemberId: memberIds[0], recipientName: "Avery",
        subject: "You are scheduled", text: "Schedule details and [personal response links]", assignmentCount: 1 } : null,
      maxRecipientsPerAction: 200,
      reviewExpiresAt: memberIds.length ? new Date(Date.now() + 5 * 60_000).toISOString() : "",
    }));
    mockUpdateTeamScheduleAssignmentsBatch.mockImplementation(async (_churchId, _scheduleId, body) => ({
      success: true,
      schedule: {
        ...scheduleBootstrap.schedules[0],
        assignments: Object.fromEntries(body.changes.reduce((rows, change) => {
          const row = rows.get(change.serviceId) || {};
          if (change.assignment) row[change.positionSlotKey] = change.assignment;
          else delete row[change.positionSlotKey];
          rows.set(change.serviceId, row);
          return rows;
        }, new Map<string, Record<string, unknown>>())) as TeamSchedule["assignments"],
      },
      accepted: body.changes.map(({ serviceId, positionSlotKey }) => ({ serviceId, positionSlotKey })),
      skipped: [],
    }));
  });

  afterEach(() => {
    // Fake-timer tests must not leak into later async waits under suite load.
    jest.useRealTimers();
    setServerTimeOffset(0);
    restoreResizeObserver?.();
    window.matchMedia = originalMatchMedia;
    window.localStorage.clear();
    window.history.replaceState({}, "", originalLocationHref);
    if (originalClipboard) {
      Object.defineProperty(navigator, "clipboard", originalClipboard);
    } else {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("uses the shared page identity and preserves its compact toolbar", async () => {
    renderTeams();
    await waitForTeamsBootstrap();

    const title = screen.getByTestId("app-toolbar-title");
    const titleIcon = title.querySelector("svg");
    expect(title).toHaveTextContent("Teams and Services");
    expect(titleIcon?.innerHTML).toBe(
      getLucideIconInnerMarkup(PAGE_APPEARANCES.teamsAndServices.icon),
    );
    expect(titleIcon?.parentElement).toHaveClass(
      PAGE_APPEARANCES.teamsAndServices.iconColorClass,
    );
    expect(screen.getByTestId("app-toolbar")).toHaveClass(
      "h-[calc(48px+var(--app-safe-area-top))]",
      "min-h-[calc(48px+var(--app-safe-area-top))]",
    );
  });

  it("confirms guest removal in-app, preserves cancel and blocks duplicate activation", async () => {
    const user = userEvent.setup();
    const schedule = { ...scheduleBootstrap.schedules[0], guests: [{ guestId: "guest-alex", name: "Alex Rivera" }], assignments: { [sundayOccurrenceId]: { "position-keys::0": { primaryMemberId: "guest-alex" } } } };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({ ...scheduleBootstrap, schedules: [schedule] }));
    let finishRemoval!: (result: Awaited<ReturnType<typeof removeTeamScheduleGuest>>) => void;
    jest.mocked(removeTeamScheduleGuest).mockImplementation(() => new Promise((resolve) => { finishRemoval = resolve; }));
    renderTeams();
    await waitForScheduleGrid();
    await openVocalSlot(user);
    await user.click(screen.getByRole("button", { name: "Recent guests" }));
    await user.click(screen.getByRole("button", { name: "Edit Alex Rivera" }));
    await user.click(screen.getByRole("button", { name: "Remove from schedule" }));
    expect(screen.getByRole("dialog", { name: "Remove guest from schedule?" })).toHaveTextContent("This will clear 1 assignment.");
    expect(removeTeamScheduleGuest).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(removeTeamScheduleGuest).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Remove from schedule" }));
    await user.click(screen.getByRole("button", { name: "Remove guest" }));
    await waitFor(() => expect(removeTeamScheduleGuest).toHaveBeenCalledWith("church-1", "schedule-july", "guest-alex"));
    expect(screen.getByRole("button", { name: "Remove from schedule" })).toBeDisabled();
    await act(async () => { finishRemoval({ success: true, schedule: { ...schedule, guests: [], assignments: {} } }); });
    expect(removeTeamScheduleGuest).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Guest removed from this schedule.")).toBeInTheDocument();
  });

  it("cancels a guest confirmation when its schedule view unmounts", async () => {
    const user = userEvent.setup();
    const schedule = { ...scheduleBootstrap.schedules[0], guests: [{ guestId: "guest-alex", name: "Alex Rivera" }] };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({ ...scheduleBootstrap, schedules: [schedule] }));
    const { unmount } = renderTeams();
    await waitForScheduleGrid();
    await openVocalSlot(user);
    await user.click(screen.getByRole("button", { name: "Recent guests" }));
    await user.click(screen.getByRole("button", { name: "Edit Alex Rivera" }));
    await user.click(screen.getByRole("button", { name: "Remove from schedule" }));
    expect(screen.getByRole("dialog", { name: "Remove guest from schedule?" })).toBeInTheDocument();
    await act(async () => unmount());
    expect(removeTeamScheduleGuest).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows both sidebar domains and navigates between their sections", async () => {
    const user = userEvent.setup();
    renderTeams();

    await waitForTeamsBootstrap();
    await openTeamsNavigationIfNeeded(user);
    expect(sectionNavigation().getByRole("link", { name: /^Schedules$/i })).toBeInTheDocument();
    expect(sectionNavigation().getByRole("link", { name: /^Services$/i })).toBeInTheDocument();
    expect(
      sectionNavigation().getByRole("link", { name: /^Equipment$/i }),
    ).toBeInTheDocument();
    expect(
      sectionNavigation().getByRole("link", { name: /^Services$/i }),
    ).toBeInTheDocument();
    await user.click(sectionNavigation().getByRole("link", { name: /^Equipment$/i }));
    expect(
      await screen.findByRole(
        "button",
        { name: /Edit microphones/i },
        { timeout: 8_000 },
      ),
    ).toBeInTheDocument();
    expect(mockGetServicePlanMicrophones).toHaveBeenCalledWith("church-1");

    await openTeamsNavigationIfNeeded(user);
    expect(sectionNavigation().getByRole("link", { name: /^Schedules$/i })).toBeInTheDocument();
    await user.click(sectionNavigation().getByRole("link", { name: /^Schedules$/i }));
    await waitForTeamsBootstrap();
    expect(mockGetTeamsBootstrap).toHaveBeenCalledTimes(1);
  });

  it("keeps unrelated sections navigable when the church time zone request fails", async () => {
    const user = userEvent.setup();
    mockChurchServiceTimeZone.status = "error";
    mockChurchServiceTimeZone.timeZone = null;
    mockChurchServiceTimeZone.isConfigured = false;
    mockChurchServiceTimeZone.refreshIssue = { kind: "unavailable", since: Date.now() };
    mockChurchServiceTimeZone.refresh.mockRejectedValue(new Error("offline"));
    mockListServicePlans.mockResolvedValue({ success: true, servicePlans: [] });

    renderTeams("/teams-and-services/members");
    expect(
      await screen.findAllByRole("button", { name: /Create member/i }),
    ).not.toHaveLength(0);
    expect(screen.queryByText(/Could not load the church time zone/i)).not.toBeInTheDocument();

    await openTeamsNavigationIfNeeded(user);
    await user.click(sectionNavigation().getByRole("link", { name: /^Services$/i }));
    expect(await screen.findByRole("heading", { name: "Saved plans" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/date-based Service Plans actions are unavailable/i);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(mockChurchServiceTimeZone.refresh).toHaveBeenCalledTimes(1);

    await openTeamsNavigationIfNeeded(user);
    await user.click(sectionNavigation().getByRole("link", { name: /^Members$/i }));
    expect(
      await screen.findAllByRole("button", { name: /Create member/i }),
    ).not.toHaveLength(0);
  });

  it("shows the selected route shell while a lazy section import is pending", async () => {
    const user = userEvent.setup();
    renderTeamsWithHashRouter("/teams-and-services/members");
    expect((await screen.findAllByRole("button", { name: /Create member/i })).length).toBeGreaterThan(0);

    lazyRouteTestControl.delayNextImport = true;
    await user.click(sectionNavigation().getByRole("link", { name: "Qualifications" }));

    const contextualNavigation = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(contextualNavigation).getByRole("link", { name: "Teams" })).toHaveAttribute("aria-current", "page");
    expect(within(contextualNavigation).getByRole("link", { name: "Teams" })).toHaveAttribute("aria-busy", "true");

    expect(window.location.hash).toBe("#/teams-and-services/qualifications");
    expect(document.title).toBe("Qualifications | WorshipSync");
    expect(sectionNavigation().getByRole("link", { name: "Qualifications" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(sectionNavigation().getByRole("link", { name: "Qualifications" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    const pendingQualificationsLink = sectionNavigation().getByRole("link", { name: "Qualifications" });
    expect(within(pendingQualificationsLink).getByTestId("teams-navigation-loading-indicator")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Teams and Services" })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Loading qualifications" })).toBeInTheDocument();
    expect(lazyRouteTestControl.delayedImports).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Create area/i })).not.toBeInTheDocument();

    await act(async () => lazyRouteTestControl.delayedImports[0]());

    expect(await screen.findByRole("button", { name: /Create area/i })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Loading qualifications" })).not.toBeInTheDocument();
    expect(within(contextualNavigation).getByRole("link", { name: "Teams" })).not.toHaveAttribute("aria-busy");
    expect(sectionNavigation().getByRole("link", { name: "Qualifications" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(sectionNavigation().getByRole("link", { name: "Qualifications" })).not.toHaveAttribute(
      "aria-busy",
    );
    expect(within(sectionNavigation().getByRole("link", { name: "Qualifications" })).queryByTestId("teams-navigation-loading-indicator")).not.toBeInTheDocument();
    expect(mockGetTeamsBootstrap).toHaveBeenCalledTimes(1);
  });

  it("keeps rapid section changes on the latest destination while imports resolve", async () => {
    const user = userEvent.setup();
    renderTeamsWithHashRouter("/teams-and-services/members");
    expect((await screen.findAllByRole("button", { name: /Create member/i })).length).toBeGreaterThan(0);

    lazyRouteTestControl.delayNextImport = true;
    await user.click(sectionNavigation().getByRole("link", { name: "Templates" }));
    expect(window.location.hash).toBe("#/teams-and-services/templates");
    expect(lazyRouteTestControl.delayedImports).toHaveLength(1);
    expect(screen.getByRole("status", { name: "Loading templates" })).toBeInTheDocument();

    lazyRouteTestControl.delayNextImport = true;
    await user.click(sectionNavigation().getByRole("link", { name: "Team roles" }));
    expect(window.location.hash).toBe("#/teams-and-services/roles");
    expect(sectionNavigation().getByRole("link", { name: "Team roles" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("status", { name: "Loading team roles" })).toBeInTheDocument();
    expect(lazyRouteTestControl.delayedImports).toHaveLength(2);

    await act(async () => lazyRouteTestControl.delayedImports[0]());
    expect(window.location.hash).toBe("#/teams-and-services/roles");
    expect(screen.getByRole("status", { name: "Loading team roles" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Create role/i })).not.toBeInTheDocument();

    await act(async () => lazyRouteTestControl.delayedImports[1]());
    expect((await screen.findAllByRole("button", { name: /Create role/i })).length).toBeGreaterThan(0);
    expect(screen.queryByRole("status", { name: "Loading team roles" })).not.toBeInTheDocument();
    expect(sectionNavigation().getByRole("link", { name: "Team roles" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(mockGetTeamsBootstrap).toHaveBeenCalledTimes(1);
  });

  it("restores browser Back while a destination import is still pending", async () => {
    const user = userEvent.setup();
    renderTeamsWithHashRouter("/teams-and-services/members");
    expect((await screen.findAllByRole("button", { name: /Create member/i })).length).toBeGreaterThan(0);

    lazyRouteTestControl.delayNextImport = true;
    await user.click(sectionNavigation().getByRole("link", { name: "Teams" }));
    expect(screen.getByRole("status", { name: "Loading teams" })).toBeInTheDocument();

    await act(async () => {
      await new Promise<void>((resolve) => {
        window.addEventListener("popstate", () => resolve(), { once: true });
        window.history.back();
      });
    });

    expect(window.location.hash).toBe("#/teams-and-services/members");
    expect(sectionNavigation().getByRole("link", { name: "Members" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(screen.getByRole("navigation", { name: "Teams pages" })).getByRole("tab", { name: "Members" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("status", { name: "Loading teams" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Create member/i }).length).toBeGreaterThan(0);

    await act(async () => lazyRouteTestControl.delayedImports[0]());
    expect(screen.getAllByRole("button", { name: /Create member/i }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Create team/i })).not.toBeInTheDocument();
    expect(mockGetTeamsBootstrap).toHaveBeenCalledTimes(1);
    await act(async () => {
      await new Promise<void>((resolve) => {
        window.addEventListener("popstate", () => resolve(), { once: true });
        window.history.forward();
      });
    });
    expect(window.location.hash).toBe("#/teams-and-services/groups");
    expect(within(screen.getByRole("navigation", { name: "Primary navigation" })).getByRole("link", { name: "Teams" })).toHaveAttribute("aria-current", "page");
    expect(within(screen.getByRole("navigation", { name: "Teams pages" })).getByRole("tab", { name: "Teams" })).toHaveAttribute("aria-selected", "true");
    expect((await screen.findAllByRole("button", { name: /Create team/i })).length).toBeGreaterThan(0);
  });

  it("shows the pending destination in mobile navigation and closes its drawer", async () => {
    const user = userEvent.setup();
    window.matchMedia = makeMatchMedia(true);
    renderTeamsWithHashRouter("/teams-and-services/members");
    expect((await screen.findAllByRole("button", { name: /Create member/i })).length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: /Open menu/i }));
    const drawer = screen.getByRole("dialog", { name: "Menu" });
    lazyRouteTestControl.delayNextImport = true;
    await user.click(within(drawer).getByRole("link", { name: "Messages" }));

    expect(window.location.hash).toBe("#/teams-and-services/messages");
    expect(screen.queryByRole("dialog", { name: "Menu" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Primary navigation" })).getByRole("link", { name: "Scheduling" })).toHaveAttribute("aria-current", "page");
    expect(within(screen.getByRole("navigation", { name: "Scheduling pages" })).getByRole("tab", { name: "Messages" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("app-toolbar-title")).toHaveTextContent("Messages");
    expect(screen.getByRole("status", { name: "Loading messages" })).toBeInTheDocument();

    await act(async () => lazyRouteTestControl.delayedImports[0]());
    expect(screen.getByTestId("app-toolbar-title")).toHaveTextContent("Messages");
    expect(mockGetTeamsBootstrap).toHaveBeenCalledTimes(1);
  });

  it("combines app actions and workspace sections in the mobile menu drawer", async () => {
    const user = userEvent.setup();
    const onChangelog = jest.fn();

    render(
      <MemoryRouter>
        <TeamsLocationProbe />
        <GlobalInfoContext.Provider
          value={createMockGlobalContext() as ContextType<typeof GlobalInfoContext>}
        >
          <ToastProvider>
            <TeamsPageProvider>
              <TeamsNavigationGuardProvider>
                <TeamsMobileNavigation
                  menuItems={[
                    { text: "Home", to: "/" },
                    { text: "Changelog", onClick: onChangelog },
                  ]}
                />
              </TeamsNavigationGuardProvider>
            </TeamsPageProvider>
          </ToastProvider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: /Open menu/i }));

    const drawer = screen.getByRole("dialog", { name: /^Menu$/i });
    expect(within(drawer).getByRole("link", { name: /^Home$/i })).toBeInTheDocument();
    expect(within(drawer).getByRole("link", { name: /^Services$/i })).toBeInTheDocument();
    expect(within(drawer).getByRole("link", { name: /^Schedules$/i })).toBeInTheDocument();

    await user.click(within(drawer).getByRole("button", { name: /^Changelog$/i }));
    expect(onChangelog).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: /^Menu$/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Open menu/i }));
    await user.click(within(screen.getByRole("dialog", { name: /^Menu$/i })).getByRole("link", { name: /^Home$/i }));
    expect(screen.getByTestId("teams-location")).toHaveTextContent('"pathname":"/home"');
    expect(screen.queryByRole("dialog", { name: /^Menu$/i })).not.toBeInTheDocument();
  });

  it("filters the mobile navigation for membership-only access", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue({
      ...asTeamsBootstrapResponse(baseBootstrap),
      editableMemberIds: [],
    });

    render(
      <MemoryRouter>
        <GlobalInfoContext.Provider
          value={
            createMockGlobalContext({
              access: "member",
              role: "member",
              permissions: { teams: "none", services: "none", teamScopes: {} },
              canViewTeams: false,
              canEditTeams: false,
              canEditTeam: jest.fn(() => false),
              canViewTeam: jest.fn(() => false),
              canViewServices: false,
              hasBroadTeamsReadAccess: false,
              canUseTeamsLiveSync: false,
            }) as ContextType<typeof GlobalInfoContext>
          }
        >
          <ToastProvider>
            <TeamsPageProvider>
              <TeamsNavigationGuardProvider>
                <TeamsMobileNavigation menuItems={[]} />
              </TeamsNavigationGuardProvider>
            </TeamsPageProvider>
          </ToastProvider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: /Open menu/i }));
    const drawer = screen.getByRole("dialog", { name: /^Menu$/i });
    expect(within(drawer).getByRole("link", { name: "Schedules" })).toBeInTheDocument();
    expect(within(drawer).getByRole("link", { name: "Members" })).toBeInTheDocument();
    expect(within(drawer).queryByRole("link", { name: "Forms" })).not.toBeInTheDocument();
    expect(within(drawer).queryByRole("link", { name: "Messages" })).not.toBeInTheDocument();
    expect(within(drawer).queryByRole("link", { name: "Services" })).not.toBeInTheDocument();
  });

  it("redirects read-only users away from scheduling settings, including direct URLs", async () => {
    renderTeams("/teams-and-services/scheduling", {
      permissions: { teams: "view", services: "none", teamScopes: {} },
      canEditTeams: false,
      canEditTeam: jest.fn(() => false),
      canViewServices: false,
      hasBroadTeamsReadAccess: true,
    });

    await waitForTeamsBootstrap();
    await waitFor(() => expect(screen.getByTestId("teams-location")).toHaveTextContent(
      '"pathname":"/teams-and-services/schedules"',
    ));
    expect(jest.mocked(getSchedulingAutomation)).not.toHaveBeenCalled();
  });

  it("does not silently substitute another team for a scoped leader's unavailable team link", async () => {
    renderTeams("/teams-and-services/scheduling?teamId=team-hidden", {
      canEditTeams: false,
      canEditTeam: jest.fn((teamId: string) => teamId === "team-main"),
      canViewServices: false,
      hasBroadTeamsReadAccess: true,
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(/requested team is unavailable or you don’t have edit access/i);
    expect(jest.mocked(getSchedulingAutomation)).not.toHaveBeenCalled();
  });

  it("lets scoped leaders switch among only the teams they can edit", async () => {
    const user = userEvent.setup();
    const secondTeam = { teamId: "team-second", churchId: "church-1", name: "Second Team", memberIds: [] };
    const hiddenTeam = { teamId: "team-hidden", churchId: "church-1", name: "Hidden Team", memberIds: [] };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      teams: [...baseBootstrap.teams, secondTeam, hiddenTeam],
    }));
    mockGetSchedulingAutomation.mockImplementation(async (_churchId, options) =>
      schedulingAutomationResponse(options?.teamId || null));
    renderTeams("/teams-and-services/scheduling?teamId=team-main&period=2026-12", {
      canEditTeams: false,
      canEditTeam: jest.fn((teamId: string) => ["team-main", "team-second"].includes(teamId)),
      canViewServices: false,
      hasBroadTeamsReadAccess: true,
    });

    const teamSelect = await screen.findByRole("combobox", { name: /^Team/ });
    await user.click(teamSelect);
    expect(await screen.findByRole("option", { name: "Main Team" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Hidden Team" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "Second Team" }));
    await waitFor(() => expect(mockGetSchedulingAutomation).toHaveBeenCalledWith("church-1", {
      teamId: "team-second", periodId: "2026-12", includeActivity: false,
    }));
  });

  it("protects unsaved settings when changing the selected team", async () => {
    const user = userEvent.setup();
    const secondTeam = { teamId: "team-second", churchId: "church-1", name: "Second Team", memberIds: [] };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      teams: [...baseBootstrap.teams, secondTeam],
    }));
    mockGetSchedulingAutomation.mockImplementation(async (_churchId, options) =>
      schedulingAutomationResponse(options?.teamId || null));
    renderTeams("/teams-and-services/scheduling?teamId=team-main&period=2026-12", {
      canEditTeams: true,
      canEditTeam: jest.fn(() => true),
      canViewServices: true,
      hasBroadTeamsReadAccess: true,
    });

    const teamSelect = await screen.findByRole("combobox", { name: /^Team/ });
    const preparationDay = await screen.findByRole("spinbutton", { name: "Prepare the schedule by day" });
    await user.clear(preparationDay);
    await user.type(preparationDay, "20");
    await user.click(teamSelect);
    await user.click(await screen.findByRole("option", { name: "Second Team" }));

    const confirmSwitch = await screen.findByRole("dialog", { name: "Unsaved changes" });
    expect(confirmSwitch).toHaveTextContent(/discard them and leave/i);
    await user.click(within(confirmSwitch).getByRole("button", { name: "Stay" }));
    expect(mockGetSchedulingAutomation).not.toHaveBeenCalledWith("church-1", {
      teamId: "team-second", periodId: "2026-12", includeActivity: false,
    });
    expect(screen.getByRole("spinbutton", { name: "Prepare the schedule by day" })).toHaveValue(20);
  });

  it("does not show a team selector to a leader with one editable team", async () => {
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      teams: [
        ...baseBootstrap.teams,
        { teamId: "team-second", churchId: "church-1", name: "Second Team", memberIds: [] },
      ],
    }));
    mockGetSchedulingAutomation.mockResolvedValue(schedulingAutomationResponse("team-main"));
    renderTeams("/teams-and-services/scheduling", {
      canEditTeams: false,
      canEditTeam: jest.fn((teamId: string) => teamId === "team-main"),
      canViewServices: false,
      hasBroadTeamsReadAccess: true,
    });

    await waitFor(() => expect(mockGetSchedulingAutomation).toHaveBeenCalledWith("church-1", {
      teamId: "team-main", periodId: expect.any(String), includeActivity: false,
    }));
    expect(screen.queryByRole("combobox", { name: "Team" })).not.toBeInTheDocument();
  });

  it("keeps church defaults available to administrators before any teams exist", async () => {
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({ ...baseBootstrap, teams: [] }));
    mockGetSchedulingAutomation.mockResolvedValue(schedulingAutomationResponse(null));
    renderTeams("/teams-and-services/scheduling", {
      canEditTeams: true,
      canEditTeam: jest.fn(() => true),
      canViewServices: true,
      hasBroadTeamsReadAccess: true,
    });

    expect(await screen.findByText("Church defaults · no teams have been created yet")).toBeInTheDocument();
    expect(mockGetSchedulingAutomation).toHaveBeenCalledWith("church-1", {
      teamId: "", periodId: expect.any(String), includeActivity: false,
    });
    expect(await screen.findByText(/Select a team to calculate its cycle timing preview/)).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "Prepare the schedule by day" })).toBeEnabled();
  });

  it("rejects an administrator's stale team link instead of loading another team's settings", async () => {
    renderTeams("/teams-and-services/scheduling?teamId=team-deleted", {
      canEditTeams: true,
      canEditTeam: jest.fn(() => true),
      canViewServices: true,
      hasBroadTeamsReadAccess: true,
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(/requested team is unavailable/i);
    expect(mockGetSchedulingAutomation).not.toHaveBeenCalled();
  });

  it(
    "confirms before discarding unsaved microphone changes during sidebar navigation",
    async () => {
      const user = userEvent.setup({ delay: null });
      renderTeams("/teams-and-services/microphones");

      // Bootstrap must finish and the microphones outlet must mount before edit
      // controls exist; give CI enough time without relying on the suite default.
      const editMicrophones = await screen.findByRole(
        "button",
        { name: /Edit microphones/i },
        { timeout: 8_000 },
      );
      // The list is read-only until the operator explicitly enters edit mode.
      await user.click(editMicrophones);
      await user.click(
        await screen.findByRole("button", { name: /Add microphone/i }),
      );
      await openTeamsNavigationIfNeeded(user);

      await user.click(sectionNavigation().getByRole("link", { name: /^Services$/i }));
      expect(
        await screen.findByRole("dialog", { name: /Unsaved changes/i }),
      ).toBeInTheDocument();
      expect(sectionNavigation(true).getByRole("link", { name: /^Equipment$/i, hidden: true })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.queryByRole("status", { name: "Loading plans" })).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /^Stay$/i }));
      await waitFor(() => {
        expect(
          screen.queryByRole("dialog", { name: /Unsaved changes/i }),
        ).not.toBeInTheDocument();
      });

      await user.click(sectionNavigation().getByRole("link", { name: /^Services$/i }));
      await user.click(
        await screen.findByRole("button", { name: /Discard changes/i }),
      );
      expect(sectionNavigation().getByRole("link", { name: /^Services$/i })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(
        await screen.findByRole("heading", { name: /^Services$/i }),
      ).toBeInTheDocument();
    },
    30_000,
  );

  it.each([
    { access: "administrator", editorName: "Edit member", context: { role: "admin", canEditTeams: true } },
    { access: "scoped manager", editorName: "Avery Stone", context: {
      role: "member", permissions: { teams: "none", teamScopes: { "team-main": "edit" } },
      canViewTeams: true, hasBroadTeamsReadAccess: false, canEditTeams: false,
      canEditTeam: (teamId: string) => teamId === "team-main",
      canViewTeam: (teamId: string) => teamId === "team-main",
    } },
  ])("keeps Member Close local and explicitly restores the team through the consolidated member workflow for $access", async ({ editorName, context }) => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse(scheduleBootstrap));
    jest.mocked(getTeamRosterMemberProfile).mockImplementation(async (_churchId, _teamId, memberId) => ({
      member: scheduleBootstrap.members.find((candidate) => candidate.memberId === memberId),
      teamProfile: { teamId: "team-main", positionIds: [], desiredPositionIds: [],
        membership: { isTeamLead: false }, qualifications: [] },
    } as never));
    renderTeams("/teams-and-services/groups", context);
    await user.click(await screen.findByRole("button", { name: "Edit Main Team" }));
    await user.click(screen.getByRole("link", { name: "Manage members" }));
    await user.click(await screen.findByRole("button", { name: /Avery Stone/ }));
    const editor = await screen.findByRole("region", { name: editorName });
    await user.click(within(editor).getByRole("button", { name: /^(Close|Cancel)$/ }));
    expect(screen.getByTestId("teams-location")).toHaveTextContent('"pathname":"/teams-and-services/members"');
    expect(screen.getAllByRole("button", { name: "Back to Main Team" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /Morgan Lee/ }));
    await screen.findByRole("region", { name: editorName === "Edit member" ? "Edit member" : "Morgan Lee" });
    await user.click(screen.getByRole("button", { name: "Back to Main Team" }));
    expect(await screen.findByRole("heading", { name: "Edit team" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /^Name:?$/ })).toHaveValue("Main Team");
    expect(screen.getByTestId("teams-location")).toHaveTextContent('"pathname":"/teams-and-services/groups"');
    expect(sessionStorage.getItem("worship-sync:teams-return-to")).toBeNull();
  });

  it("renders the empty schedule state after bootstrap loads", async () => {
    renderTeams();

    expect(
      await screen.findByRole("heading", { name: /Teams and Services/i }),
    ).toBeInTheDocument();
    await waitForTeamsBootstrap();
    expect(
      await screen.findByText(/No service occurrences are configured for this period/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Schedule staffing summary" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Service Setup" })).toHaveAttribute(
      "href",
      "/teams-and-services/service-setup",
    );
  });

  it("keeps Back to plan in the schedule identity and returns to the originating plan", async () => {
    const user = userEvent.setup();
    const returnTo = {
      label: "Back to plan",
      pathname: "/teams-and-services/services",
      restore: {
        kind: "plans" as const,
        serviceId: "service-worship",
        occurrenceId: "service-worship@2026-10-04T10:00:00.000Z",
        date: "2026-10-04",
      },
    };
    renderTeams({
      pathname: "/teams-and-services/schedules",
      state: { teamsReturnTo: returnTo },
    });

    const identity = await screen.findByRole("group", { name: "Team schedule identity" });
    expect(within(identity).getByRole("heading", { name: "Team schedule" })).toBeInTheDocument();
    await user.click(within(identity).getByRole("button", { name: "Back to plan" }));

    expect(screen.getByTestId("teams-location")).toHaveTextContent(returnTo.pathname);
  });

  it("opens the current service occurrence workspace without a render loop", async () => {
    const serviceId = "service-current-weekly";
    const positionId = "position-vocal";
    mockState = {
      undoable: {
        present: {
          serviceTimes: {
            list: [
              {
                ...mockSharedServices[0],
                id: serviceId,
                name: "Weekly service",
                reccurence: "weekly",
                dayOfWeek: new Date().getDay(),
                time: "10:00",
                positionRequirements: [{ positionId, count: 1 }],
              },
            ],
          },
        },
      },
    };
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...baseBootstrap,
        positions: [
          {
            positionId,
            churchId: "church-1",
            teamId: "team-main",
            name: "Vocal",
            icon: "mic",
          },
        ],
      }),
    );
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => { });

    try {
      renderTeams();

      expect(
        await screen.findByRole(
          "group",
          { name: "Team schedule identity" },
          { timeout: 8_000 },
        ),
      ).toBeInTheDocument();
      expect(
        consoleError.mock.calls
          .flat()
          .some((value) => String(value).includes("Maximum update depth exceeded")),
      ).toBe(false);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("keeps a future period virtual until the first assignment and then uses the persisted id", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-12-28T12:00:00.000Z"));
    setServerTimeOffset(0);
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const serviceId = "service-next-period";
    const positionId = "position-vocal";
    mockState = {
      undoable: {
        present: {
          serviceTimes: {
            list: [{
              ...mockSharedServices[0],
              id: serviceId,
              serviceId,
              name: "Saturday service",
              reccurence: "weekly",
              dayOfWeek: 6,
              time: "10:00",
              positionRequirements: [{ positionId, count: 1 }],
            }],
          },
        },
      },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      positions: [{ positionId, churchId: "church-1", teamId: "team-main", name: "Vocal", icon: "mic" }],
      members: [{
        memberId: "member-morgan", churchId: "church-1", firstName: "Morgan", lastName: "Lee",
        positionIds: [positionId], blockoutDates: [], notes: "",
      }],
      teams: [{ ...baseBootstrap.teams[0], memberIds: ["member-morgan"] }],
      schedules: [],
    }));
    let ensuredSchedule: TeamSchedule | null = null;
    mockEnsureTeamScheduleForPeriod.mockImplementation(async (_churchId, body) => {
      ensuredSchedule = {
        scheduleId: `generated-period-${body.startDate}`,
        churchId: "church-1",
        name: body.name,
        teamId: body.teamId,
        startDate: body.startDate,
        endDate: body.endDate,
        serviceIds: body.serviceIds,
        occurrences: body.occurrences,
        source: "generated-period",
        generatedPeriodKey: "period-key",
        assignments: {},
      };
      return { success: true, created: true, schedule: ensuredSchedule };
    });
    // Upcoming finds the next Saturday in January across the December boundary;
    // Next period must therefore create February, then March.
    const januaryOccurrenceMonth = calendarMonthRange(new Date("2027-01-02T15:00:00.000Z"));
    const firstFuturePeriod = shiftRange("upcoming", januaryOccurrenceMonth, 1);
    const secondFuturePeriod = shiftRange("upcoming", firstFuturePeriod, 1);
    mockUpdateTeamScheduleAssignment.mockImplementation(async (_churchId, scheduleId, body) => ({
      success: true,
      schedule: {
        scheduleId,
        churchId: "church-1",
        name: "Future period",
        teamId: "team-main",
        startDate: firstFuturePeriod.start,
        endDate: firstFuturePeriod.end,
        serviceIds: [serviceId],
        occurrences: [{
          occurrenceId: body.serviceId,
          serviceId,
          name: "Saturday service",
          startsAt: `${firstFuturePeriod.start}T10:00:00.000Z`,
          positionRequirements: [{ positionId, count: 1 }],
        }],
        assignments: { [body.serviceId]: { [body.positionSlotKey]: body.memberId ? { primaryMemberId: body.memberId } : {} } },
      },
    }));

    renderTeams();
    await waitForTeamsBootstrap();
    await user.click(screen.getByRole("button", { name: "Range preset: Upcoming" }));
    expect(within(screen.getByTestId("range-preset-dropdown-options")).getByRole("button", { name: "Upcoming" })).toBeInTheDocument();
    await user.click(within(screen.getByTestId("range-preset-dropdown-options")).getByRole("button", { name: "Upcoming" }));
    await user.click(screen.getByRole("button", { name: "Next period" }));
    expect(await screen.findByRole("group", { name: "Team schedule identity" })).toBeInTheDocument();
    expect(mockEnsureTeamScheduleForPeriod).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Send schedule" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More schedule actions" }));
    expect(screen.queryByRole("menuitem", { name: "Copy view-only link" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(mockEnsureTeamScheduleForPeriod).not.toHaveBeenCalled();
    expect(mockGetTeamSchedulePublicLink).not.toHaveBeenCalled();
    const cell = (await screen.findAllByRole("button", { name: /Vocal, Unassigned/i }))[0];
    expect(cell).toBeDefined();
    await user.click(cell);
    await screen.findByRole("combobox", { name: /Vocal/i });
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));

    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1);
    });
    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1);
    expect(mockEnsureTeamScheduleForPeriod.mock.invocationCallOrder[0]).toBeLessThan(
      mockUpdateTeamScheduleAssignment.mock.invocationCallOrder[0],
    );
    expect(mockUpdateTeamScheduleAssignment.mock.calls[0][1]).toBe(
      `generated-period-${firstFuturePeriod.start}`,
    );

    mockAddTeamSchedulePositionSlot.mockImplementation(async (_churchId, _scheduleId, body) => ({
      success: true,
      schedule: {
        ...ensuredSchedule!,
        additionalPositionSlots: {
          ...(ensuredSchedule?.additionalPositionSlots || {}),
          [body.serviceId]: [body.positionSlotKey],
        },
      },
    }));
    await user.click(screen.getByRole("button", { name: "Next period" }));
    const addPositionButtons = await screen.findAllByRole("button", { name: "Add position" });
    await user.click(addPositionButtons[0]);
    await user.click(await screen.findByRole("menuitem", { name: /Add Vocal 2/i }));
    await waitFor(() => expect(mockAddTeamSchedulePositionSlot).toHaveBeenCalledTimes(1));
    // Adding a position slot must not create another assignment write. The
    // first assignment above already persisted once for the previous period.
    expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1);
    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(2);
    expect(mockEnsureTeamScheduleForPeriod.mock.invocationCallOrder[1]).toBeLessThan(
      mockAddTeamSchedulePositionSlot.mock.invocationCallOrder[0],
    );
    expect(mockAddTeamSchedulePositionSlot.mock.calls[0][1]).toBe(
      `generated-period-${secondFuturePeriod.start}`,
    );
  });

  it("keeps a pending virtual-period assignment visible and saves it after switching periods", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-12-28T12:00:00.000Z"));
    setServerTimeOffset(0);
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const serviceId = "service-next-period";
    const positionId = "position-vocal";
    mockState = {
      undoable: {
        present: {
          serviceTimes: {
            list: [{
              ...mockSharedServices[0],
              id: serviceId,
              serviceId,
              name: "Saturday service",
              reccurence: "weekly",
              dayOfWeek: 6,
              time: "10:00",
              positionRequirements: [{ positionId, count: 1 }],
            }],
          },
        },
      },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      positions: [{ positionId, churchId: "church-1", teamId: "team-main", name: "Vocal", icon: "mic" }],
      members: [{
        memberId: "member-morgan", churchId: "church-1", firstName: "Morgan", lastName: "Lee",
        positionIds: [positionId], blockoutDates: [], notes: "",
      }],
      teams: [{ ...baseBootstrap.teams[0], memberIds: ["member-morgan"] }],
      schedules: [],
    }));

    // Pin the upcoming service month to January so the first Next action crosses
    // into February and the second lands in March.
    const januaryOccurrenceMonth = calendarMonthRange(new Date("2027-01-02T15:00:00.000Z"));
    const firstFuturePeriod = shiftRange("upcoming", januaryOccurrenceMonth, 1);
    const secondFuturePeriod = shiftRange("upcoming", firstFuturePeriod, 1);
    const makeEnsuredSchedule = (
      body: Parameters<typeof ensureTeamScheduleForPeriod>[1],
    ): TeamSchedule => ({
      scheduleId: `generated-period-${body.startDate}`,
      churchId: "church-1",
      name: body.name,
      teamId: body.teamId,
      startDate: body.startDate,
      endDate: body.endDate,
      serviceIds: body.serviceIds,
      occurrences: body.occurrences,
      source: "generated-period",
      generatedPeriodKey: "period-key",
      assignments: {},
    });
    let resolveFirstEnsure: ((
      value: Awaited<ReturnType<typeof ensureTeamScheduleForPeriod>>,
    ) => void) | null = null;
    mockEnsureTeamScheduleForPeriod.mockImplementation(async (_churchId, body) => {
      const schedule = makeEnsuredSchedule(body);
      if (!resolveFirstEnsure) {
        return new Promise((resolve) => {
          resolveFirstEnsure = resolve;
        });
      }
      return { success: true, created: true, schedule };
    });
    let persistedFirstSchedule: TeamSchedule | null = null;
    mockUpdateTeamScheduleAssignment.mockImplementation(async (_churchId, scheduleId, body) => {
      const assignments = { ...(persistedFirstSchedule?.assignments || {}) };
      const row = { ...(assignments[body.serviceId] || {}) };
      if (body.memberId) row[body.positionSlotKey] = { primaryMemberId: body.memberId };
      else delete row[body.positionSlotKey];
      if (Object.keys(row).length) assignments[body.serviceId] = row;
      else delete assignments[body.serviceId];
      persistedFirstSchedule = {
        ...(persistedFirstSchedule || makeEnsuredSchedule(mockEnsureTeamScheduleForPeriod.mock.calls[0][1])),
        scheduleId,
        assignments,
      };
      return { success: true, schedule: persistedFirstSchedule };
    });
    mockAddTeamSchedulePositionSlot.mockImplementation(async (_churchId, scheduleId, body) => ({
      success: true,
      schedule: {
        ...makeEnsuredSchedule({
          name: "Next period",
          teamId: "team-main",
          startDate: secondFuturePeriod.start,
          endDate: secondFuturePeriod.end,
          serviceIds: [serviceId],
          occurrences: [],
          timeZone: "UTC",
        }),
        scheduleId,
        additionalPositionSlots: { [body.serviceId]: [body.positionSlotKey] },
      },
    }));

    renderTeams();
    await waitForTeamsBootstrap();
    await user.click(screen.getByRole("button", { name: "Range preset: Upcoming" }));
    await user.click(within(screen.getByTestId("range-preset-dropdown-options")).getByRole("button", { name: "Upcoming" }));
    await user.click(screen.getByRole("button", { name: "Next period" }));
    const cell = (await screen.findAllByRole("button", { name: /Vocal, Unassigned/i }))[0];
    await user.click(cell);
    await screen.findByRole("combobox", { name: /Vocal/i });
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));
    await waitFor(() => expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1));
    expect(screen.getAllByRole("button", { name: /Morgan/ }).length).toBeGreaterThan(0);
    const secondVirtualSlot = (await screen.findAllByRole("button", { name: /Vocal, Unassigned/i }))[0];
    await user.click(secondVirtualSlot);
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));
    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Next period" }));
    const nextPeriodCell = await screen.findByRole("group", { name: "Team schedule identity" });
    expect(nextPeriodCell).toBeInTheDocument();

    await act(async () => {
      resolveFirstEnsure?.({
        success: true,
        created: true,
        schedule: makeEnsuredSchedule(mockEnsureTeamScheduleForPeriod.mock.calls[0][1]),
      });
    });
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(2));
    expect(mockUpdateTeamScheduleAssignment.mock.calls[0][1]).toBe(
      `generated-period-${firstFuturePeriod.start}`,
    );
    expect(mockUpdateTeamScheduleAssignment.mock.calls[1][1]).toBe(
      `generated-period-${firstFuturePeriod.start}`,
    );

    const addPositionButtons = await screen.findAllByRole("button", { name: "Add position" });
    await user.click(addPositionButtons[0]);
    await user.click(await screen.findByRole("menuitem", { name: /Add Vocal 2/i }));
    await waitFor(() => expect(mockAddTeamSchedulePositionSlot).toHaveBeenCalledTimes(1));
    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(2);
    expect(mockEnsureTeamScheduleForPeriod.mock.calls[1][1].startDate).toBe(secondFuturePeriod.start);
    expect(mockAddTeamSchedulePositionSlot.mock.calls[0][1]).toBe(
      `generated-period-${secondFuturePeriod.start}`,
    );
  });

  it("defaults Schedules to Upcoming and ignores legacy saved range values", async () => {
    const user = userEvent.setup();
    window.matchMedia = makeMatchMedia(true);
    localStorage.setItem("worshipSync:teamsRange:schedules:church-1", JSON.stringify({ preset: "thisQuarter" }));
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );

    const view = renderTeams();
    await waitForTeamsBootstrap();
    expect(screen.getByRole("button", { name: "Upcoming" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "This quarter" }));
    view.unmount();

    renderTeams();
    await waitForTeamsBootstrap();
    expect(screen.getByRole("button", { name: "Upcoming" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("uses the exact October schedule by default while keeping Youth Sabbath and Q4 selectable", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-02T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const serviceId = "service-october-sabbath";
    const positionId = "position-vocal";
    const occurrences = octoberServiceOccurrences(serviceId, "Saturday service", positionId, [3, 10, 17, 24, 31]);
    mockState = {
      undoable: { present: { serviceTimes: { list: [octoberSaturdayService(serviceId, positionId)] } } },
    };
    const asSchedule = (
      scheduleId: string,
      name: string,
      startDate: string,
      endDate: string,
      scheduleOccurrences: typeof occurrences,
    ): TeamSchedule => ({
      scheduleId,
      churchId: "church-1",
      name,
      teamId: "team-main",
      startDate,
      endDate,
      serviceIds: [serviceId],
      occurrences: scheduleOccurrences,
      assignments: {},
    });
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      positions: [{ positionId, churchId: "church-1", teamId: "team-main", name: "Vocal" }],
      schedules: [
        asSchedule("october", "October 2026", "2026-10-01", "2026-10-31", occurrences),
        asSchedule("youth", "Youth Sabbath", "2026-10-10", "2026-10-10", [occurrences[1]]),
        asSchedule("q4", "Q4", "2026-10-01", "2026-12-31", [occurrences[2]]),
      ],
    }));

    renderTeams();
    await waitForTeamsBootstrap();
    expect(screen.getByText("Oct 1, 2026 – Oct 31, 2026")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Schedule: October 2026" })).toHaveTextContent("October 2026");
    expect(screen.getAllByRole("button", { name: /Saturday service Vocal/i })).toHaveLength(5);

    await user.click(screen.getByRole("button", { name: "Schedule: October 2026" }));
    const overlapping = within(screen.getByRole("group", { name: "Overlapping schedules" }));
    expect(overlapping.getByRole("button", { name: /Youth Sabbath/ })).toBeInTheDocument();
    expect(overlapping.getByRole("button", { name: /Q4/ })).toBeInTheDocument();
    await user.click(overlapping.getByRole("button", { name: /Q4/ }));

    expect(screen.getByText("Oct 1, 2026 – Oct 31, 2026")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Schedule: Q4" })).toHaveTextContent("Q4");
    expect(screen.getAllByRole("button", { name: /Saturday service Vocal/i })).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Saturday service on Oct 17/i })).toBeInTheDocument();
    jest.useRealTimers();
  });

  it("keeps the virtual month beside a partial event and edits the month after switching back", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-02T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const serviceId = "service-october-sabbath";
    const positionId = "position-vocal";
    const memberId = "member-morgan";
    const allOccurrences = octoberServiceOccurrences(serviceId, "Saturday service", positionId, [3, 10, 17, 24, 31]);
    const fallRevival: TeamSchedule = {
      scheduleId: "fall-revival",
      churchId: "church-1",
      name: "Fall Revival",
      teamId: "team-main",
      startDate: "2026-10-18",
      endDate: "2026-10-24",
      serviceIds: [serviceId],
      occurrences: [allOccurrences[3]],
      assignments: {},
    };
    mockState = {
      undoable: { present: { serviceTimes: { list: [octoberSaturdayService(serviceId, positionId)] } } },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      teams: [{ teamId: "team-main", churchId: "church-1", name: "Main Team", memberIds: [memberId] }],
      positions: [{ positionId, churchId: "church-1", teamId: "team-main", name: "Vocal" }],
      members: [{ memberId, churchId: "church-1", firstName: "Morgan", lastName: "Lee", positionIds: [positionId], blockoutDates: [], notes: "" }],
      schedules: [fallRevival],
    }));
    let generatedSchedule: TeamSchedule | null = null;
    mockEnsureTeamScheduleForPeriod.mockImplementation(async (_churchId, body) => {
      generatedSchedule = {
        scheduleId: "generated-october",
        churchId: "church-1",
        name: body.name,
        teamId: body.teamId,
        startDate: body.startDate,
        endDate: body.endDate,
        serviceIds: body.serviceIds,
        occurrences: body.occurrences,
        source: "generated-period",
        generatedPeriodKey: "october",
        assignments: {},
      };
      return { success: true, created: true, schedule: generatedSchedule };
    });
    mockUpdateTeamScheduleAssignment.mockImplementation(async (_churchId, scheduleId, body) => {
      generatedSchedule = {
        ...generatedSchedule!,
        scheduleId,
        assignments: {
          ...generatedSchedule!.assignments,
          [body.serviceId]: {
            [body.positionSlotKey]: { primaryMemberId: body.memberId || "" },
          },
        },
      };
      return { success: true, schedule: generatedSchedule };
    });

    renderTeams();
    await waitForTeamsBootstrap();
    expect(screen.getByRole("button", { name: "Schedule: October 2026" })).toHaveTextContent("October 2026");
    expect(screen.getAllByRole("button", { name: /Saturday service Vocal/i })).toHaveLength(5);
    expect(screen.getByText("Oct 1, 2026 – Oct 31, 2026")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Schedule: October 2026" }));
    expect(screen.getByRole("button", { name: /Current period.*Oct 1, 2026.*Oct 31, 2026/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Fall Revival/ }));
    expect(screen.getByText("Oct 1, 2026 – Oct 31, 2026")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Saturday service Vocal/i })).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Saturday service on Oct 24/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Schedule: Fall Revival" }));
    await user.click(screen.getByRole("button", { name: /Current period/ }));
    const octoberUnassignedSlots = await screen.findAllByRole("button", { name: /Saturday service Vocal, Unassigned/i });
    await user.click(octoberUnassignedSlots[0]);
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));
    await waitFor(() => expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1));
    expect(mockEnsureTeamScheduleForPeriod.mock.calls[0][1]).toMatchObject({
      startDate: "2026-10-01",
      endDate: "2026-10-31",
    });
    expect(mockUpdateTeamScheduleAssignment.mock.calls[0][1]).toBe("generated-october");
    jest.useRealTimers();
  });

  it("shows a history schedule's full saved bounds", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-02T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const serviceId = "service-october-sabbath";
    const positionId = "position-vocal";
    const eventOccurrence = octoberServiceOccurrences(serviceId, "Saturday service", positionId, [24])[0];
    mockState = {
      undoable: { present: { serviceTimes: { list: [octoberSaturdayService(serviceId, positionId)] } } },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      positions: [{ positionId, churchId: "church-1", teamId: "team-main", name: "Vocal" }],
      schedules: [{
        scheduleId: "fall-revival",
        churchId: "church-1",
        name: "Fall Revival",
        teamId: "team-main",
        startDate: "2026-10-18",
        endDate: "2026-10-24",
        serviceIds: [serviceId],
        occurrences: [eventOccurrence],
        assignments: {},
      }],
    }));

    renderTeams();
    await waitForTeamsBootstrap();
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(screen.getByRole("menuitem", { name: "Schedule history" }));
    await user.click(await screen.findByRole("button", { name: /Fall Revival/ }));
    expect(screen.getByText("Oct 18, 2026 – Oct 24, 2026")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Saturday service Vocal/i })).toHaveLength(1);
    jest.useRealTimers();
  });

  it("keeps an October 3 assignment visible after reopening Upcoming on September 30", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date(2026, 8, 29, 12));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const serviceId = "service-october-sabbath";
    const positionId = "position-vocal";
    mockState = {
      undoable: {
        present: {
          serviceTimes: {
            list: [{
              ...mockSharedServices[0],
              id: serviceId,
              serviceId,
              name: "Saturday service",
              reccurence: "weekly",
              dayOfWeek: 6,
              time: "10:00",
              positionRequirements: [{ positionId, count: 1 }],
            }],
          },
        },
      },
    };
    const bootstrap = {
      ...baseBootstrap,
      positions: [{ positionId, churchId: "church-1", teamId: "team-main", name: "Vocal", icon: "mic" }],
      members: [{
        memberId: "member-morgan", churchId: "church-1", firstName: "Morgan", lastName: "Lee",
        positionIds: [positionId], blockoutDates: [], notes: "",
      }],
      teams: [{ ...baseBootstrap.teams[0], memberIds: ["member-morgan"] }],
      schedules: [] as TeamSchedule[],
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse(bootstrap));
    let persistedSchedule: TeamSchedule | null = null;
    mockEnsureTeamScheduleForPeriod.mockImplementation(async (_churchId, body) => {
      const created = !persistedSchedule;
      persistedSchedule = {
        ...persistedSchedule,
        scheduleId: persistedSchedule?.scheduleId || "generated_october-continuity",
        churchId: "church-1",
        name: body.name,
        teamId: body.teamId,
        startDate: body.startDate,
        endDate: body.endDate,
        serviceIds: body.serviceIds,
        occurrences: body.occurrences,
        source: "generated-period",
        generatedPeriodKey: "october-continuity",
        assignments: persistedSchedule?.assignments || {},
      };
      return { success: true, created, schedule: persistedSchedule };
    });
    mockUpdateTeamScheduleAssignment.mockImplementation(async (_churchId, scheduleId, body) => {
      persistedSchedule = {
        ...persistedSchedule!,
        scheduleId,
        assignments: {
          ...persistedSchedule!.assignments,
          [body.serviceId]: {
            [body.positionSlotKey]: { primaryMemberId: body.memberId || "" },
          },
        },
      };
      return { success: true, schedule: persistedSchedule };
    });

    const { unmount } = renderTeams();
    await waitForTeamsBootstrap();
    const [slot] = await screen.findAllByRole("button", { name: /Saturday service Vocal, Unassigned/i });
    expect(slot).toBeDefined();
    await user.click(slot);
    await screen.findByRole("combobox", { name: /Saturday service Vocal/i });
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));

    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1);
    expect(mockEnsureTeamScheduleForPeriod.mock.calls[0][1]).toMatchObject({
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      visibleStartDate: "2026-10-01",
      visibleEndDate: "2026-10-31",
      visibleOccurrenceIds: expect.arrayContaining([expect.stringContaining("2026-10-03")]),
    });
    unmount();

    jest.setSystemTime(new Date(2026, 8, 30, 12));
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...bootstrap,
      schedules: [persistedSchedule!],
    }));
    renderTeams();

    expect(await screen.findByRole("button", { name: /Saturday service Vocal, Morgan/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Sep 29/i })).not.toBeInTheDocument();
    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      access: "administrator",
      context: { role: "admin" },
      shouldReconcile: true,
    },
    {
      access: "team-scoped editor",
      context: {
        role: "member",
        permissions: { teams: "none", teamScopes: { "team-main": "edit" } },
        canViewTeams: true,
        hasBroadTeamsReadAccess: false,
        canEditTeams: false,
        canEditTeam: (teamId: string) => teamId === "team-main",
        canViewTeam: (teamId: string) => teamId === "team-main",
      },
      shouldReconcile: true,
    },
    {
      access: "read-only viewer",
      context: {
        role: "member",
        permissions: { teams: "view" },
        canViewTeams: true,
        canEditTeams: false,
        canEditTeam: () => false,
      },
      shouldReconcile: false,
    },
  ])("automatically reconciles saved schedules only for $access", async ({ context, shouldReconcile }) => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date(2026, 9, 2, 12));
    const serviceId = "service-october-permissions";
    const positionId = "position-vocal";
    const service = octoberSaturdayService(serviceId, positionId);
    const savedSchedule: TeamSchedule = {
      scheduleId: "schedule-october-permissions",
      churchId: "church-1",
      name: "October",
      teamId: "team-main",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      serviceIds: [serviceId],
      occurrences: octoberServiceOccurrences(serviceId, "Saturday service", positionId, [3, 10, 17, 24, 31]),
      assignments: {},
    };
    mockState = {
      undoable: { present: { serviceTimes: { list: [service] } } },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      positions: [{ positionId, churchId: "church-1", teamId: "team-main", name: "Vocal" }],
      schedules: [savedSchedule],
    }));
    mockEnsureTeamScheduleForPeriod.mockResolvedValue({
      success: true,
      created: false,
      schedule: savedSchedule,
    });

    renderTeams("/teams-and-services/schedules", context);
    await screen.findAllByRole("button", { name: /Saturday service Vocal/i });
    await waitFor(() =>
      expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(shouldReconcile ? 1 : 0),
    );
    expect(mockEnsureTeamScheduleForPeriod.mock.calls[0]?.[1]?.teamId).toBe(
      shouldReconcile ? "team-main" : undefined,
    );
  });

  it.each([true, false])("reconciliation failure permits only already persisted assignment rows (persisted: %s)", async (persisted) => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-11-03T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const row = { occurrenceId: "existing-one-time@2026-11-07", serviceId: "existing-one-time", name: "Existing one-time", startsAt: "2026-11-07T15:00:00.000Z", serviceDate: "2026-11-07", positionRequirements: [{ positionId: "position-vocal", count: 1 }] };
    const schedule = { ...scheduleBootstrap.schedules[0], name: "November", startDate: "2026-11-01", endDate: "2026-11-30", serviceIds: [row.serviceId], occurrences: [row], assignments: {} };
    mockState = { undoable: { present: { serviceTimes: { list: [
      { ...mockSharedServices[0], id: row.serviceId, name: row.name, dateTimeISO: row.startsAt, positionRequirements: row.positionRequirements },
      { ...mockSharedServices[0], id: "new-one-time", name: "Book Launch 2026", dateTimeISO: "2026-11-07T21:30:00.000Z", positionRequirements: row.positionRequirements },
    ] } } } };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({ ...scheduleBootstrap, schedules: persisted ? [schedule] : [] }));
    const message = 'Service "Book Launch 2026" (new-one-time) does not match its current service recurrence. Check Service setup, then try again.';
    mockEnsureTeamScheduleForPeriod.mockRejectedValue(new Error(message));
    mockUpdateTeamScheduleAssignment.mockResolvedValue({ success: true, schedule });
    renderTeams("/teams-and-services/schedules");
    await user.click(await screen.findByRole("button", { name: /Existing one-time Vocal, Unassigned/i }));
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(persisted ? 1 : 0));
    await screen.findByText(persisted ? message : "Couldn't save this assignment. Your choice is still here. Retry the save when ready.");
    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalled();
  });

  it("reconciles an unrelated service beside historical Sabbath grouping and updates the staffing summary", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-11-03T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const requirements = [{ positionId: "position-vocal", count: 1 }];
    const existing = { occurrenceId: "power-up@2026-11-11", serviceId: "power-up", name: "Power Up", startsAt: "2026-11-11T18:00:00.000Z", positionRequirements: requirements };
    const combined = { occurrenceId: "group:sabbath@2026-11-07", groupId: "sabbath", serviceId: "worship", serviceIds: ["worship", "study"], serviceDate: "2026-11-07", name: "Worship & Study", startsAt: "2026-11-07T10:00:00.000Z", positionRequirements: requirements };
    const saved: TeamSchedule = {
      ...scheduleBootstrap.schedules[0], name: "Q4 2026", startDate: "2026-10-01", endDate: "2026-12-31",
      serviceIds: ["worship", "study", "power-up"], occurrences: [combined, existing],
      assignments: { [combined.occurrenceId]: { "position-vocal::0": { primaryMemberId: "member-avery" } } },
      microphoneAssignments: { [combined.occurrenceId]: { "position-vocal::0": ["mic-saved"] } },
      published: true, sentAt: "2026-10-30T12:00:00.000Z",
    };
    mockState = { undoable: { present: { serviceTimes: { list: [
      { ...mockSharedServices[0], id: "worship", name: "Worship", dateTimeISO: combined.startsAt, positionRequirements: requirements },
      { ...mockSharedServices[0], id: "study", name: "Study", dateTimeISO: combined.startsAt, positionRequirements: requirements },
      { ...mockSharedServices[0], id: existing.serviceId, name: existing.name, dateTimeISO: existing.startsAt, positionRequirements: requirements },
      { ...mockSharedServices[0], id: "book-launch", name: "Book Launch", dateTimeISO: "2026-11-07T21:30:00.000Z", positionRequirements: requirements },
    ] } } } };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({ ...scheduleBootstrap, schedules: [saved] }));
    let reconciledSchedule = saved;
    mockEnsureTeamScheduleForPeriod.mockImplementation(async (_churchId, body) => {
      const occurrences = body.occurrences || [];
      expect(occurrences.map((occurrence) => occurrence.serviceId)).not.toContain("worship");
      expect(occurrences.map((occurrence) => occurrence.serviceId)).not.toContain("study");
      const additions = occurrences.filter((occurrence) => occurrence.serviceId === "book-launch");
      expect(additions).toHaveLength(1);
      reconciledSchedule = {
        ...saved,
        serviceIds: [...saved.serviceIds, "book-launch"],
        occurrences: [...(saved.occurrences || []), ...additions],
      };
      return {
        success: true,
        created: false,
        updated: true,
        schedule: reconciledSchedule,
      };
    });
    mockUpdateTeamScheduleAssignment.mockImplementation(async (_churchId, scheduleId, body) => {
      const assignments = { ...(reconciledSchedule.assignments || {}) };
      const row = { ...(assignments[body.serviceId] || {}) };
      if (body.memberId) row[body.positionSlotKey] = { primaryMemberId: body.memberId };
      else delete row[body.positionSlotKey];
      if (Object.keys(row).length) assignments[body.serviceId] = row;
      else delete assignments[body.serviceId];
      reconciledSchedule = { ...reconciledSchedule, scheduleId, assignments };
      return { success: true, schedule: reconciledSchedule };
    });
    mockSendTeamSchedule.mockResolvedValue({ success: true, sentAt: "2026-11-03T18:00:00.000Z", notified: 1, alreadyNotified: 0, unreachableMemberIds: [] });
    const view = renderTeams("/teams-and-services/schedules");
    expect(await screen.findByRole("button", { name: /Worship & Study Vocal, Avery/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Book Launch Vocal, Unassigned/i })).toBeInTheDocument();
    await waitFor(() => expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1));
    expect(mockEnsureTeamScheduleForPeriod.mock.calls[0]?.[1]?.operatorSelectedScheduleId).toBe(saved.scheduleId);
    expect(screen.getByText("Nov 1, 2026 – Nov 30, 2026")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "New service addition" })).not.toBeInTheDocument();
    const staffingSummary = screen.getByRole("status", { name: "Schedule staffing summary" });
    expect(staffingSummary).toHaveTextContent(/3\s*Services/);
    expect(staffingSummary).toHaveTextContent("1 / 3");
    expect(staffingSummary).toHaveTextContent("2Positions open");
    expect(screen.queryByText("Compare service changes")).not.toBeInTheDocument();
    expect(screen.queryByText("Grouping changed")).not.toBeInTheDocument();
    expect(reconciledSchedule.occurrences).toEqual(expect.arrayContaining([
      expect.objectContaining({ serviceId: "book-launch" }),
    ]));
    expect(reconciledSchedule.assignments).toEqual(saved.assignments);
    expect(reconciledSchedule.microphoneAssignments).toEqual(saved.microphoneAssignments);
    expect(saved.assignments[combined.occurrenceId]).toEqual({ "position-vocal::0": { primaryMemberId: "member-avery" } });
    expect(saved.microphoneAssignments?.[combined.occurrenceId]).toEqual({ "position-vocal::0": ["mic-saved"] });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send schedule" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /Send schedule/i }));
    await user.click(await screen.findByRole("button", { name: "Email" }));
    const initialEmailScope = screen.getByRole("status", { name: "Schedule message scope" });
    expect(initialEmailScope).toHaveTextContent(/Only assignments saved in this schedule are included/);
    expect(initialEmailScope).toHaveTextContent(/Sending won’t reconcile services, create assignments, or resolve conflicts/);
    expect(initialEmailScope).toHaveTextContent("Saved assignments remain eligible to send.");
    const excludedDates = screen.getByRole("list", { name: "Service dates not included" });
    expect(excludedDates).not.toHaveTextContent("Book Launch");
    expect(excludedDates).toHaveTextContent("Worship");
    expect(excludedDates).toHaveTextContent("Study");
    await user.click(screen.getByRole("button", { name: /Change channel/i }));
    await user.click(screen.getByRole("button", { name: "Close drawer" }));
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(screen.getByRole("menuitem", { name: "Schedule history" }));
    const scheduleBrowser = await screen.findByRole("dialog", { name: "All schedules" });
    await user.click(within(scheduleBrowser).getByRole("button", { name: /Q4 2026/ }));
    await waitForScheduleGrid();
    await waitFor(() => expect(screen.getByRole("button", { name: "Send schedule" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /Send schedule/i }));
    await user.click(await screen.findByRole("button", { name: "Email" }));
    const historySendScope = screen.getByRole("status", { name: "Schedule message scope" });
    expect(historySendScope).toHaveTextContent(/current service preview/i);
    expect(screen.getByRole("list", { name: "Service dates not included" })).toHaveTextContent("Worship");
    expect(screen.getByRole("list", { name: "Service dates not included" })).toHaveTextContent("Study");
    await user.click(screen.getByRole("button", { name: /Change channel/i }));
    await user.click(screen.getByRole("button", { name: "Close drawer" }));
    await user.click(screen.getByRole("button", { name: /Power Up Vocal, Unassigned/i }));
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));
    expect(staffingSummary).toHaveTextContent("2 / 3");
    expect(staffingSummary).toHaveTextContent("1Position open");
    expect(mockUpdateTeamScheduleAssignment.mock.calls[0][1]).toBe(saved.scheduleId);
    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1);
    view.unmount();
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({ ...scheduleBootstrap, schedules: [reconciledSchedule] }));
    renderTeams("/teams-and-services/schedules");
    await screen.findByRole("button", { name: /Book Launch Vocal, Unassigned/i });
    await waitFor(() => expect(mockGetTeamsBootstrap).toHaveBeenCalled());
    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status", { name: "Schedule staffing summary" })).toHaveTextContent("2 / 3");
  });

  it("compares duplicate ownership and permits editing an unrelated uniquely owned row", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-11-03T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const requirements = [{ positionId: "position-vocal", count: 1 }];
    const duplicated = { occurrenceId: "worship@2026-11-07", serviceId: "worship", name: "Worship", startsAt: "2026-11-07T10:00:00.000Z", positionRequirements: requirements };
    const unrelated = { ...duplicated, occurrenceId: "power-up@2026-11-11", serviceId: "power-up", name: "Power Up", startsAt: "2026-11-11T18:00:00.000Z" };
    const saved: TeamSchedule = {
      ...scheduleBootstrap.schedules[0], scheduleId: "owner-a", name: "November A", startDate: "2026-11-01", endDate: "2026-11-30",
      serviceIds: [duplicated.serviceId, unrelated.serviceId], occurrences: [duplicated, unrelated],
      assignments: { [duplicated.occurrenceId]: { "position-vocal::0": { primaryMemberId: "member-avery" } } },
      microphoneAssignments: { [duplicated.occurrenceId]: { "position-vocal::0": ["saved-mic"] } },
    };
    const other = { ...saved, scheduleId: "owner-b", name: "November B", occurrences: [duplicated] };
    mockState = { undoable: { present: { serviceTimes: { list: [duplicated, unrelated].map((row) => ({
      ...mockSharedServices[0], id: row.serviceId, name: row.name, dateTimeISO: row.startsAt, positionRequirements: requirements,
    })) } } } };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({ ...scheduleBootstrap, schedules: [saved, other] }));
    mockUpdateTeamScheduleAssignment.mockResolvedValue({ success: true, schedule: saved });
    mockSendTeamSchedule.mockResolvedValue({ success: true, sentAt: "2026-11-03T18:00:00.000Z", notified: 1, alreadyNotified: 0, unreachableMemberIds: [] });
    mockEnsureTeamScheduleForPeriod.mockRejectedValue(new Error("Resolve duplicate ownership before adding services."));
    renderTeams("/teams-and-services/schedules");
    expect(await screen.findByRole("button", { name: /Worship Vocal, Avery/i })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/Worship are owned by multiple schedules/i);
    expect(screen.getByRole("button", { name: "Manage schedules" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Power Up Vocal, Unassigned/i }));
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));
    expect(mockUpdateTeamScheduleAssignment.mock.calls[0][1]).toBe(saved.scheduleId);
    expect(mockEnsureTeamScheduleForPeriod).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Send schedule" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /Send schedule/i }));
    await user.click(await screen.findByRole("button", { name: "Email" }));
    const sendScope = screen.getByRole("status", { name: "Schedule message scope" });
    expect(sendScope).toHaveTextContent(/current service preview/i);
    expect(sendScope).toHaveTextContent("Saved assignments remain eligible to send.");
    expect(screen.getByRole("list", { name: "Service dates not included" })).toHaveTextContent("Worship");
    await user.click(await screen.findByRole("button", { name: "Review email" }));
    await user.click(await screen.findByRole("button", { name: "Confirm and queue email" }));
    await waitFor(() => expect(mockAuthorizeTeamScheduleEmail).toHaveBeenCalledWith("church-1", saved.scheduleId, "review-token"));
    expect(mockSendTeamSchedule).not.toHaveBeenCalled();
    expect(mockEnsureTeamScheduleForPeriod).not.toHaveBeenCalled();
  });

  it.each(["another date", "same date", "same instant"])("auto-reuses the populated five-row schedule and persists independent services on %s", async (placement) => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-02T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    setServerTimeOffset(36 * 60 * 60 * 1000);
    const serviceId = "sabbath-service";
    const cameraId = "position-camera";
    const memberId = "member-media";
    const savedOccurrences = [3, 10, 17, 24, 31].map((day) => {
      const startsAt = new Date(2026, 9, day, 10).toISOString();
      return {
        occurrenceId: `${serviceId}@${startsAt}`,
        serviceId,
        name: "Sabbath Service",
        startsAt,
        positionRequirements: [{ positionId: cameraId, count: 1 }],
      };
    });
    mockState = {
      undoable: { present: { serviceTimes: { list: [
        {
          ...mockSharedServices[0], id: serviceId, serviceId, name: "Sabbath Service",
          reccurence: "weekly", dayOfWeek: 6, time: "10:00",
          positionRequirements: [{ positionId: cameraId, count: 1 }],
        },
        ...["media-special-a", "media-special-b"].map((id, index) => ({
          id, serviceId: id, name: `Media Special ${index + 1}`,
          reccurence: "one_time", dateTimeISO: placement === "another date"
            ? `2026-10-${index ? "18" : "04"}T10:00:00.000Z`
            : new Date(Date.parse(savedOccurrences[index + 1].startsAt) + (placement === "same date" ? 2 * 60 * 60 * 1000 : 0)).toISOString(),
          positionRequirements: [{ positionId: cameraId, count: 1 }],
        })),
      ] } } },
    };
    const savedSchedule: TeamSchedule = {
      scheduleId: "custom-saved-media-october",
      source: "custom",
      churchId: "church-1",
      name: "October 2026",
      teamId: "team-main",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      serviceIds: [serviceId],
      occurrences: savedOccurrences,
      assignments: {
        [savedOccurrences[0].occurrenceId]: {
          [`${cameraId}::0`]: { primaryMemberId: memberId, shadows: [] },
        },
      },
      microphoneAssignments: { [savedOccurrences[0].occurrenceId]: { [`${cameraId}::0`]: ["saved-mic"] } },
      iemAssignments: { [savedOccurrences[0].occurrenceId]: { [`${cameraId}::0`]: ["saved-iem"] } },
      published: true,
      sentAt: "2026-09-25T12:00:00.000Z",
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      teams: [{ teamId: "team-main", churchId: "church-1", name: "Media", memberIds: [memberId] }],
      positions: [{ positionId: cameraId, churchId: "church-1", teamId: "team-main", name: "Camera" }],
      members: [{ memberId, churchId: "church-1", firstName: "Morgan", lastName: "Lee", positionIds: [cameraId], blockoutDates: [], notes: "" }],
      schedules: [savedSchedule],
    }));
    let reconciledSchedule: TeamSchedule | null = null;
    mockEnsureTeamScheduleForPeriod.mockImplementation(async (_churchId, body) => {
      const additional = (body.occurrences || []).filter((item) =>
        item.serviceId === "media-special-a" || item.serviceId === "media-special-b",
      );
      reconciledSchedule = {
        ...savedSchedule,
        serviceIds: body.serviceIds,
        occurrences: [...savedOccurrences, ...additional].sort((left, right) => left.startsAt.localeCompare(right.startsAt)),
      };
      return {
        success: true,
        created: false,
        updated: true,
        schedule: reconciledSchedule,
      };
    });
    mockUpdateTeamScheduleAssignment.mockImplementation(async (_churchId, scheduleId, body) => {
      const assignments = { ...(reconciledSchedule?.assignments || {}) };
      const row = { ...(assignments[body.serviceId] || {}) };
      if (body.memberId) row[body.positionSlotKey] = { primaryMemberId: body.memberId };
      else delete row[body.positionSlotKey];
      if (Object.keys(row).length) assignments[body.serviceId] = row;
      else delete assignments[body.serviceId];
      reconciledSchedule = { ...reconciledSchedule!, scheduleId, assignments };
      return { success: true, schedule: reconciledSchedule };
    });

    renderTeams();
    await waitForTeamsBootstrap();

    expect(await screen.findByRole("button", { name: /Media Special 1 Camera, Unassigned/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Media Special 2 Camera, Unassigned/i })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Camera, (?:Morgan|Unassigned)/i })).toHaveLength(7);
    expect(screen.getByText("Oct 1, 2026 – Oct 31, 2026")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sabbath Service on Oct 10/i })).toBeInTheDocument();
    expect(screen.getAllByText("Up next")).toHaveLength(1);
    await waitFor(() => expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1));
    expect(mockEnsureTeamScheduleForPeriod.mock.calls[0][1]).toMatchObject({
      occurrences: expect.arrayContaining([
        expect.objectContaining({ serviceId: "media-special-a" }),
        expect.objectContaining({ serviceId: "media-special-b" }),
      ]),
    });
    expect(mockEnsureTeamScheduleForPeriod.mock.calls[0][1].operatorSelectedScheduleId).toBe(savedSchedule.scheduleId);
    expect(await screen.findByRole("button", { name: /Sabbath Service Camera, Morgan/i })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "New service addition" })).not.toBeInTheDocument();
    const staffingSummary = screen.getByRole("status", { name: "Schedule staffing summary" });
    expect(staffingSummary).toHaveTextContent(/7\s*Services/);
    expect(staffingSummary).toHaveTextContent("1 / 7");
    expect(staffingSummary).toHaveTextContent("6Positions open");
    expect(screen.getAllByRole("button", { name: /Camera, (?:Morgan|Unassigned)/i })).toHaveLength(7);
    expect(screen.getByRole("button", { name: /Media Special 1 Camera, Unassigned/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Media Special 2 Camera, Unassigned/i })).toBeInTheDocument();

    const openCameraSlots = await screen.findAllByRole("button", { name: /Sabbath Service Camera, Unassigned/i });
    await user.click(openCameraSlots[0]);
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));
    expect(staffingSummary).toHaveTextContent("2 / 7");
    expect(staffingSummary).toHaveTextContent("5Positions open");
    const anotherOpenCameraSlot = (await screen.findAllByRole("button", { name: /Sabbath Service Camera, Unassigned/i }))[0];
    await user.click(anotherOpenCameraSlot);
    await user.click(await screen.findByRole("button", { name: "Assign Morgan" }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(2));
    expect(staffingSummary).toHaveTextContent("3 / 7");
    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1);
  });

  it("counts recurring occurrences in the staffing summary after reconciliation", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-02T12:00:00.000Z"));
    setServerTimeOffset(36 * 60 * 60 * 1000);
    const existingServiceId = "sabbath-service-count";
    const newServiceId = "midweek-gathering";
    const positionId = "position-camera-count";
    const savedOccurrences = octoberServiceOccurrences(existingServiceId, "Sabbath Service", positionId, [3, 10, 17, 24, 31]);
    const savedSchedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      scheduleId: "saved-october-count",
      name: "October 2026",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      serviceIds: [existingServiceId],
      occurrences: savedOccurrences,
      assignments: {},
    };
    mockState = { undoable: { present: { serviceTimes: { list: [
      octoberSaturdayService(existingServiceId, positionId),
      {
        ...octoberSaturdayService(newServiceId, positionId),
        name: "Midweek Gathering",
        dayOfWeek: 2,
      },
    ] } } } };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      positions: [{ positionId, churchId: "church-1", teamId: "team-main", name: "Camera" }],
      schedules: [savedSchedule],
    }));
    mockEnsureTeamScheduleForPeriod.mockImplementation(async (_churchId, body) => {
      const additions = (body.occurrences || []).filter((occurrence) => occurrence.serviceId === newServiceId);
      return {
        success: true,
        created: false,
        updated: true,
        schedule: {
          ...savedSchedule,
          serviceIds: body.serviceIds,
          occurrences: [...savedOccurrences, ...additions],
        },
      };
    });

    renderTeams();
    await waitFor(() => expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1));
    const generated = mockEnsureTeamScheduleForPeriod.mock.calls[0]?.[1]?.occurrences || [];
    expect(generated.filter((occurrence) => occurrence.serviceId === newServiceId)).toHaveLength(4);
    const staffingSummary = screen.getByRole("status", { name: "Schedule staffing summary" });
    expect(staffingSummary).toHaveTextContent(/9\s*Services/);
    expect(staffingSummary).toHaveTextContent("0 / 9");
    expect(staffingSummary).toHaveTextContent("9Positions open");
  });

  it("keeps the newly selected period active when saved-period reconciliation finishes late", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-02T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const serviceId = "sabbath-service";
    const positionId = "position-camera";
    const memberId = "member-media";
    const savedOccurrences = octoberServiceOccurrences(serviceId, "Sabbath Service", positionId, [3, 10, 17, 24, 31]);
    const savedSchedule: TeamSchedule = {
      scheduleId: "custom-saved-media-october",
      churchId: "church-1",
      name: "October 2026",
      teamId: "team-main",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      serviceIds: [serviceId],
      occurrences: savedOccurrences,
      assignments: {},
    };
    mockState = {
      undoable: { present: { serviceTimes: { list: [
        octoberSaturdayService(serviceId, positionId),
        {
          ...mockSharedServices[0],
          id: "power-up",
          serviceId: "power-up",
          name: "Power Up",
          reccurence: "one_time",
          dateTimeISO: "2026-10-07T18:00:00.000Z",
          positionRequirements: [{ positionId, count: 1 }],
        },
      ] } } },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      teams: [{ teamId: "team-main", churchId: "church-1", name: "Media", memberIds: [memberId] }],
      positions: [{ positionId, churchId: "church-1", teamId: "team-main", name: "Camera" }],
      members: [{ memberId, churchId: "church-1", firstName: "Morgan", lastName: "Lee", positionIds: [positionId], blockoutDates: [], notes: "" }],
      schedules: [savedSchedule],
    }));

    let resolveEnsure: (() => void) | null = null;
    mockEnsureTeamScheduleForPeriod.mockImplementation(async (_churchId, body) => new Promise((resolve) => {
      resolveEnsure = () => resolve({
        success: true,
        created: false,
        schedule: {
          ...savedSchedule,
          serviceIds: body.serviceIds,
          occurrences: [...savedOccurrences, ...(body.occurrences || []).filter((occurrence) => occurrence.serviceId === "power-up")],
        },
      });
    }));

    renderTeams();
    await waitForTeamsBootstrap();
    await waitFor(() => expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1));
    expect(mockEnsureTeamScheduleForPeriod.mock.calls[0][1].occurrences).toEqual(
      expect.arrayContaining([expect.objectContaining({ serviceId: "power-up" })]),
    );

    await user.click(screen.getByRole("button", { name: "Next period" }));
    expect(screen.getByText("Nov 7, 2026")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Power Up Camera/i })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Schedule staffing summary" })).toHaveTextContent(/4\s*Services/);
    expect(screen.getByRole("status", { name: "Schedule staffing summary" })).toHaveTextContent("Staffing not started");

    await act(async () => { resolveEnsure?.(); });
    expect(screen.getByText("Nov 7, 2026")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Power Up Camera/i })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Schedule staffing summary" })).toHaveTextContent(/4\s*Services/);
    expect(screen.getByRole("status", { name: "Schedule staffing summary" })).toHaveTextContent("Staffing not started");
    jest.useRealTimers();
  });

  it("counts an enabled occurrence-added slot while refreshing a changed service time and retaining legacy data", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-11-03T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const row = { occurrenceId: "worship@2026-11-07T10:00:00.000Z", serviceId: "worship", name: "Worship", startsAt: "2026-11-07T10:00:00.000Z", positionRequirements: [{ positionId: "position-vocal", count: 1 }] };
    const saved: TeamSchedule = {
      ...scheduleBootstrap.schedules[0], name: "November 2026", startDate: "2026-11-01", endDate: "2026-11-30",
      serviceIds: [row.serviceId], occurrences: [row],
      assignments: { [row.occurrenceId]: { "position-vocal::0": { primaryMemberId: "member-avery" } } },
      microphoneAssignments: { [row.occurrenceId]: { "position-vocal::0": ["saved-mic"] } },
      iemAssignments: { [row.occurrenceId]: { "position-vocal::0": ["saved-iem"] } },
      additionalPositionSlots: { [row.occurrenceId]: ["position-vocal::1"] },
      published: true, sentAt: "2026-10-30T12:00:00.000Z",
    };
    const newStartsAt = "2026-11-07T11:00:00.000Z";
    mockState = { undoable: { present: { serviceTimes: { list: [
      { ...mockSharedServices[0], id: row.serviceId, name: row.name, dateTimeISO: newStartsAt, positionRequirements: row.positionRequirements },
    ] } } } };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({ ...scheduleBootstrap, schedules: [saved] }));
    mockEnsureTeamScheduleForPeriod.mockResolvedValue({ success: true, created: false, updated: false, schedule: saved });
    mockUpdateTeamSchedule.mockImplementation(async (_churchId, _id, payload) => ({ success: true, schedule: { ...saved, ...payload } as TeamSchedule }));
    renderTeams("/teams-and-services/schedules");
    await screen.findByRole("button", { name: /Worship Vocal 1, Avery/i });
    const staffingSummary = screen.getByRole("status", { name: "Schedule staffing summary" });
    expect(staffingSummary).toHaveTextContent("1 / 2");
    expect(staffingSummary).toHaveTextContent("1Position open");
    expect(staffingSummary).toHaveTextContent("1 unassigned");
    expect(staffingSummary).toHaveTextContent("1 awaiting response");
    await user.click(screen.getByRole("button", { name: "Assignment filter: All assignments" }));
    await user.click(await screen.findByRole("menuitem", { name: /Open positions/ }));
    const additionalVocalSlot = () => screen.getAllByRole("cell").find((cell) =>
      cell.querySelector(`[data-cell-key='${row.occurrenceId}|position-vocal::1']`),
    );
    expect(additionalVocalSlot()).toHaveAttribute("data-assignment-filter-match", "true");
    expect(screen.queryByText("Compare service changes")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh schedule" }));
    await waitFor(() => expect(mockUpdateTeamSchedule).toHaveBeenCalledTimes(1));
    expect(mockUpdateTeamSchedule.mock.calls[0][1]).toBe(saved.scheduleId);
    expect(mockUpdateTeamSchedule.mock.calls[0][2]).toMatchObject({
      occurrences: [expect.objectContaining({ occurrenceId: row.occurrenceId, startsAt: newStartsAt })],
      assignments: saved.assignments, microphoneAssignments: saved.microphoneAssignments,
      iemAssignments: saved.iemAssignments, additionalPositionSlots: saved.additionalPositionSlots,
    });
    expect(await screen.findByText("Schedule updated to match its services.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Worship Vocal 1, Avery/i })).toBeInTheDocument();
    expect(staffingSummary).toHaveTextContent("1 / 2");
    expect(staffingSummary).toHaveTextContent("1Position open");
    expect(additionalVocalSlot()).toHaveAttribute("data-assignment-filter-match", "true");
    expect(saved.occurrences?.[0]).toEqual(row);
  });

  it("blocks refreshing unresolved service IDs while keeping all saved rows and maps", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-02T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const positionId = "position-camera";
    const savedOccurrences = octoberServiceOccurrences("old-service", "Saturday service", positionId, [3, 10, 17, 24, 31]);
    const savedSchedule: TeamSchedule = {
      scheduleId: "saved-old-ids", churchId: "church-1", name: "October 2026", teamId: "team-main", source: "custom",
      startDate: "2026-10-01", endDate: "2026-10-31", serviceIds: ["old-service"], occurrences: savedOccurrences,
      assignments: { [savedOccurrences[0].occurrenceId]: { [positionId + "::0"]: { primaryMemberId: "member-avery" } } },
      microphoneAssignments: { [savedOccurrences[0].occurrenceId]: { [positionId + "::0"]: ["mic-1"] } },
      iemAssignments: { [savedOccurrences[0].occurrenceId]: { [positionId + "::0"]: ["iem-1"] } },
      additionalPositionSlots: { [savedOccurrences[0].occurrenceId]: [positionId] },
    };
    const snapshot = JSON.parse(JSON.stringify(savedSchedule));
    mockState = { undoable: { present: { serviceTimes: { list: [octoberSaturdayService("new-service", positionId)] } } } };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      positions: [{ positionId, churchId: "church-1", teamId: "team-main", name: "Camera" }],
      members: [{ ...scheduleBootstrap.members[0], positionIds: [positionId] }],
      schedules: [savedSchedule],
    }));
    renderTeams();
    await waitForTeamsBootstrap();
    await user.click(screen.getByRole("button", { name: "Schedule: October 2026" }));
    await user.click(screen.getByRole("button", { name: /^October 2026 Oct 1/i }));
    const refresh = await screen.findByRole("button", { name: "Refresh schedule" });
    expect(refresh).toBeDisabled();
    expect(screen.getByText(/These saved occurrence rows cannot be matched one-to-one to current services/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Saturday service Camera, Avery/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Saturday service on Oct 31/i })).toBeInTheDocument();
    await user.click(refresh);
    expect(mockUpdateTeamSchedule).not.toHaveBeenCalled();
    expect(savedSchedule).toEqual(snapshot);
  });

  it("keeps the saved Praise Team 11 AM Worship Experience schedule across Setup drift", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const worshipId = "worship-experience";
    const vocalId = "position-vocal";
    const memberId = "member-praise";
    const savedOccurrences = [3, 10, 17, 24, 31].map((day) => {
      const startsAt = newYorkOctoberStart(day, "11:00");
      return {
        occurrenceId: `${worshipId}@${startsAt}`,
        serviceId: worshipId,
        name: "Worship Experience",
        startsAt,
        positionRequirements: [{ positionId: vocalId, count: 1 }],
      };
    });
    mockState = {
      undoable: { present: { serviceTimes: { list: [
        {
          ...mockSharedServices[0], id: "sabbath-school", serviceId: "sabbath-school",
          name: "Sabbath School", serviceGroupId: "sabbath-morning",
          reccurence: "weekly", dayOfWeek: 6, time: "10:00", positionRequirements: [],
        },
        {
          ...mockSharedServices[0], id: worshipId, serviceId: worshipId,
          name: "Worship Experience", serviceGroupId: "sabbath-morning",
          reccurence: "weekly", dayOfWeek: 6, time: "11:00",
          positionRequirements: [{ positionId: vocalId, count: 1 }],
        },
      ] } } },
    };
    const savedSchedule: TeamSchedule = {
      scheduleId: "custom-saved-praise-october",
      source: "custom",
      churchId: "church-1",
      name: "October 2026",
      teamId: "team-main",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      serviceIds: [worshipId],
      occurrences: savedOccurrences,
      assignments: {
        [savedOccurrences[0].occurrenceId]: {
          [`${vocalId}::0`]: { primaryMemberId: memberId, shadows: [] },
        },
      },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      teams: [{ teamId: "team-main", churchId: "church-1", name: "Praise Team", memberIds: [memberId] }],
      positions: [{ positionId: vocalId, churchId: "church-1", teamId: "team-main", name: "Vocal" }],
      members: [{ memberId, churchId: "church-1", firstName: "Morgan", lastName: "Lee", positionIds: [vocalId], blockoutDates: [], notes: "" }],
      schedules: [savedSchedule],
    }));

    renderTeams();
    await waitForTeamsBootstrap();

    await user.click(screen.getByRole("button", { name: "Schedule: October 2026" }));
    await user.click(screen.getByRole("button", { name: /^October 2026 Oct 1/i }));

    expect(await screen.findByRole("button", { name: /Worship Experience Vocal, Morgan/i })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Vocal, (?:Morgan|Unassigned)/i })).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /Sabbath School & Worship Experience/i })).not.toBeInTheDocument();
    expect(mockEnsureTeamScheduleForPeriod).not.toHaveBeenCalled();
  });

  it("creates a new period with shared grouped services and only the team's staffing needs", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const worshipId = "worship-experience";
    const vocalId = "position-vocal";
    const memberId = "member-praise";
    mockState = {
      undoable: { present: { serviceTimes: { list: [
        {
          ...mockSharedServices[0], id: "sabbath-school", serviceId: "sabbath-school",
          name: "Sabbath School", serviceGroupId: "sabbath-morning",
          reccurence: "weekly", dayOfWeek: 6, time: "10:00", positionRequirements: [],
        },
        {
          ...mockSharedServices[0], id: worshipId, serviceId: worshipId,
          name: "Worship Experience", serviceGroupId: "sabbath-morning",
          reccurence: "weekly", dayOfWeek: 6, time: "11:00",
          positionRequirements: [{ positionId: vocalId, count: 1 }],
        },
      ] } } },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...baseBootstrap,
      teams: [{ teamId: "team-main", churchId: "church-1", name: "Praise Team", memberIds: [memberId] }],
      positions: [{ positionId: vocalId, churchId: "church-1", teamId: "team-main", name: "Vocal" }],
      members: [{ memberId, churchId: "church-1", firstName: "Morgan", lastName: "Lee", positionIds: [vocalId], blockoutDates: [], notes: "" }],
      schedules: [],
    }));
    let generatedSchedule: TeamSchedule | null = null;
    mockEnsureTeamScheduleForPeriod.mockImplementation(async (_churchId, body) => {
      generatedSchedule = {
        scheduleId: "generated_new-praise-period",
        generatedPeriodKey: "new-praise-period",
        source: "generated-period",
        churchId: "church-1",
        name: body.name,
        teamId: body.teamId,
        startDate: body.startDate,
        endDate: body.endDate,
        serviceIds: body.serviceIds,
        occurrences: body.occurrences,
        assignments: {},
      };
      return { success: true, created: true, schedule: generatedSchedule };
    });
    mockUpdateTeamScheduleAssignment.mockImplementation(async (_churchId, scheduleId, body) => {
      generatedSchedule = {
        ...generatedSchedule!,
        scheduleId,
        assignments: {
          [body.serviceId]: {
            [body.positionSlotKey]: { primaryMemberId: body.memberId || "", shadows: [] },
          },
        },
      };
      return { success: true, schedule: generatedSchedule };
    });

    renderTeams();
    await waitForTeamsBootstrap();
    const emptyCells = await screen.findAllByRole("button", { name: /Worship Experience Vocal, Unassigned/i });
    expect(emptyCells).toHaveLength(5);
    await user.click(emptyCells[0]);
    await screen.findByRole("combobox", { name: /Worship Experience Vocal/i });
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));

    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));
    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1);
    const ensureBody = mockEnsureTeamScheduleForPeriod.mock.calls[0]?.[1];
    if (!ensureBody) throw new Error("The new schedule period was not requested.");
    expect(ensureBody.serviceIds).toEqual(["sabbath-school", worshipId]);
    const generatedOccurrences = ensureBody.occurrences;
    if (!generatedOccurrences) throw new Error("The schedule period had no generated occurrences.");
    expect(generatedOccurrences).toHaveLength(5);
    expect(generatedOccurrences.map((occurrence) => occurrence.name)).toEqual(
      Array(5).fill("Sabbath School & Worship Experience"),
    );
    expect(generatedOccurrences.every((occurrence) =>
      occurrence.positionRequirements?.every(({ positionId: requirementPositionId }) => requirementPositionId === vocalId),
    )).toBe(true);
    expect(generatedOccurrences.map((occurrence) => occurrence.startsAt)).toEqual(
      [3, 10, 17, 24, 31].map((day) => newYorkOctoberStart(day, "10:00")),
    );
  });

  it("assigns a microphone from the selected team's schedule", async () => {
    const user = userEvent.setup();
    const microphoneSchedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      microphoneAssignments: {},
    };
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        teams: scheduleBootstrap.teams.map((team) => ({
          ...team,
          usesMicrophoneAssignments: true,
        })),
        schedules: [microphoneSchedule],
      }),
    );
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [
        { id: "mic-lead", name: "Lead vocal", type: "Handheld", color: "#22d3ee" },
      ],
      audiences: [],
    });
    mockUpdateTeamScheduleAssignmentMicrophones.mockResolvedValue({
      success: true,
      schedule: {
        ...microphoneSchedule,
        microphoneAssignments: {
          [sundayOccurrenceId]: { "position-keys::0": ["mic-lead"] },
        },
      },
    } satisfies UpdateTeamScheduleAssignmentMicrophonesResponse);

    renderTeams();
    await waitForScheduleGrid();

    const microphoneSelect = await screen.findByRole("combobox", {
      name: /Microphone for Avery \(Keys\)/i,
    });
    await user.click(microphoneSelect);
    await user.click(await screen.findByRole("option", { name: /Lead vocal/i }));

    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignmentMicrophones).toHaveBeenCalledWith(
        "church-1",
        "schedule-july",
        {
          serviceId: sundayOccurrenceId,
          positionSlotKey: "position-keys::0",
          microphoneIds: ["mic-lead"],
        },
      );
    });
  });

  it("reuses one ownership confirmation across member, microphone, and IEM edits with a light same-team summary", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
    mockChurchServiceTimeZone.timeZone = "UTC";
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const serviceId = "schedule-hardening-sabbath";
    const startsAt = "2026-10-03T10:00:00.000Z";
    const occurrenceId = `${serviceId}@${startsAt}`;
    const requirements = [
      { positionId: "position-vocal", count: 1 },
      { positionId: "position-keys", count: 1 },
    ];
    const schedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      scheduleId: "schedule-october-hardening",
      name: "October 2026",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      serviceIds: [serviceId],
      occurrences: [{
        occurrenceId,
        serviceId,
        name: "Saturday service",
        startsAt,
        positionRequirements: requirements,
      }],
      assignments: {},
      microphoneAssignments: {},
      iemAssignments: {},
    };
    const lightweightSummary = {
      scheduleId: "schedule-july-light-summary",
      churchId: "church-1",
      name: "Another October schedule",
      teamId: "team-main",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      serviceIds: ["another-service"],
      occurrences: [{
        occurrenceId: "another-service@2026-10-10T10:00:00.000Z",
        serviceId: "another-service",
        name: "Another service",
        startsAt: "2026-10-10T10:00:00.000Z",
      }],
      assignmentsOmitted: true,
      hasScheduleData: true,
    } as unknown as TeamSchedule;
    mockState = {
      undoable: { present: { serviceTimes: { list: [{
        ...octoberSaturdayService(serviceId, "position-vocal"),
        positionRequirements: requirements,
      }] } } },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      teams: scheduleBootstrap.teams.map((team) => ({
        ...team,
        usesMicrophoneAssignments: true,
        usesIemAssignments: true,
      })),
      schedules: [schedule, lightweightSummary],
    }));
    mockEnsureTeamScheduleForPeriod.mockResolvedValue({
      success: true,
      created: false,
      schedule,
    });
    let persistedSchedule = schedule;
    mockUpdateTeamScheduleAssignment.mockImplementation(async (_churchId, scheduleId, body) => {
      const row = { ...(persistedSchedule.assignments?.[body.serviceId] || {}) };
      row[body.positionSlotKey] = body.memberId ? { primaryMemberId: body.memberId } : {};
      persistedSchedule = {
        ...persistedSchedule,
        scheduleId,
        assignments: { ...(persistedSchedule.assignments || {}), [body.serviceId]: row },
      };
      return { success: true, schedule: persistedSchedule };
    });
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [{ id: "mic-lead", name: "Lead vocal", type: "Handheld", color: "#22d3ee" }],
      audiences: [],
    });
    mockGetServiceEquipment.mockResolvedValue({
      success: true,
      equipment: [{ id: "iem-pack", category: "iem", name: "Stage pack", subtype: "wireless-beltpack" }],
    });
    mockUpdateTeamScheduleAssignmentMicrophones.mockImplementation(async (_churchId, scheduleId, body) => {
      persistedSchedule = {
        ...persistedSchedule,
        scheduleId,
        microphoneAssignments: {
          ...(persistedSchedule.microphoneAssignments || {}),
          [body.serviceId]: {
            ...(persistedSchedule.microphoneAssignments?.[body.serviceId] || {}),
            [body.positionSlotKey]: body.microphoneIds,
          },
        },
      };
      return { success: true, schedule: persistedSchedule };
    });
    mockUpdateTeamScheduleAssignmentIems.mockImplementation(async (_churchId, scheduleId, body) => {
      persistedSchedule = {
        ...persistedSchedule,
        scheduleId,
        iemAssignments: {
          ...(persistedSchedule.iemAssignments || {}),
          [body.serviceId]: {
            ...(persistedSchedule.iemAssignments?.[body.serviceId] || {}),
            [body.positionSlotKey]: body.iemIds,
          },
        },
      };
      return { success: true, schedule: persistedSchedule };
    });

    renderTeams();
    await waitForTeamsBootstrap();
    await screen.findAllByRole("button", { name: /Saturday service Vocal, Unassigned/i });
    await waitFor(() => expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1));

    await user.click((await screen.findAllByRole("button", { name: /Saturday service Vocal, Unassigned/i }))[0]);
    await user.click(await screen.findByRole("button", { name: "Assign Morgan" }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));

    await user.click((await screen.findAllByRole("button", { name: /Saturday service Keys, Unassigned/i }))[0]);
    await user.click(await screen.findByRole("button", { name: "Assign Avery" }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(2));

    const microphoneSelect = (await screen.findAllByRole("combobox", { name: /Microphone for Morgan \(Vocal\)$/i }))[0];
    await user.click(microphoneSelect);
    await user.click(await screen.findByRole("option", { name: "Lead vocal" }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentMicrophones).toHaveBeenCalledTimes(1));

    const iemSelect = (await screen.findAllByRole("combobox", { name: /Microphone for Morgan \(Vocal\) IEM$/i }))[0];
    await user.click(iemSelect);
    await user.click(await screen.findByRole("option", { name: /Stage pack/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentIems).toHaveBeenCalledTimes(1));

    expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1);
    expect(mockGetTeamScheduleDetail).not.toHaveBeenCalled();
    expect(mockGetTeamsBootstrap).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it("reconciles again when service timing, requirements, and period membership change", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date(2026, 6, 1, 12));
    mockChurchServiceTimeZone.timeZone = "UTC";
    const savedSchedule = scheduleBootstrap.schedules[0];
    const originalService = {
      ...mockSharedServices[0],
      dateTimeISO: "2026-07-05T10:00:00.000Z",
      positionRequirements: [{ positionId: "position-vocal", count: 1 }],
    };
    mockState = { undoable: { present: { serviceTimes: { list: [originalService] } } } };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [savedSchedule],
    }));
    mockEnsureTeamScheduleForPeriod.mockImplementation(async (_churchId, body) => ({
      success: true,
      created: false,
      schedule: {
        ...savedSchedule,
        serviceIds: body.serviceIds,
        occurrences: body.occurrences,
      },
    }));

    const view = renderTeams();
    await waitForTeamsBootstrap();
    await screen.findByRole("button", { name: /Sunday Vocal/i });
    await waitFor(() => expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(1));

    mockState = { undoable: { present: { serviceTimes: { list: [
      {
        ...originalService,
        time: "11:00",
        dateTimeISO: "2026-07-05T11:00:00.000Z",
        positionRequirements: [{ positionId: "position-vocal", count: 2 }],
      },
      {
        ...mockSharedServices[0],
        id: "service-power-up",
        serviceId: "service-power-up",
        name: "Power Up",
        reccurence: "one_time",
        dateTimeISO: "2026-07-12T15:00:00.000Z",
        positionRequirements: [{ positionId: "position-vocal", count: 1 }],
      },
    ] } } } };
    view.rerenderWithCurrentTestState();

    await waitFor(() => expect(mockEnsureTeamScheduleForPeriod).toHaveBeenCalledTimes(2));
    expect(mockEnsureTeamScheduleForPeriod.mock.calls[1][1].occurrences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ serviceId: "service-power-up" }),
        expect.objectContaining({ serviceId: "service-sunday", positionRequirements: [{ positionId: "position-vocal", count: 2 }] }),
      ]),
    );
    expect(mockEnsureTeamScheduleForPeriod.mock.calls[1][1].occurrences?.find(
      (occurrence) => occurrence.serviceId === "service-sunday",
    )?.startsAt).toBe("2026-07-05T11:00:00.000Z");
    expect(mockGetTeamsBootstrap).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it.each(["microphone", "IEM"] as const)("keeps the latest rapid %s choice while the first save is pending", async (equipmentType) => {
    const user = userEvent.setup();
    const isMicrophone = equipmentType === "microphone";
    const equipmentSchedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      microphoneAssignments: {},
      iemAssignments: {},
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      teams: scheduleBootstrap.teams.map((team) => ({
        ...team,
        usesMicrophoneAssignments: isMicrophone,
        usesIemAssignments: !isMicrophone,
      })),
      schedules: [equipmentSchedule],
    }));
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [
        { id: "mic-one", name: "Wireless One", type: "Handheld", color: "#22d3ee" },
        { id: "mic-two", name: "Wireless Two", type: "Handheld", color: "#f59e0b" },
      ],
      audiences: [],
    });
    mockGetServiceEquipment.mockResolvedValue({
      success: true,
      equipment: [
        { id: "iem-one", category: "iem", name: "IEM One", subtype: "wireless-beltpack" },
        { id: "iem-two", category: "iem", name: "IEM Two", subtype: "wireless-beltpack" },
      ],
    });
    const firstResponse: TeamSchedule = {
      ...equipmentSchedule,
      ...(isMicrophone
        ? { microphoneAssignments: { [sundayOccurrenceId]: { "position-keys::0": ["mic-one"] } } }
        : { iemAssignments: { [sundayOccurrenceId]: { "position-keys::0": ["iem-one"] } } }),
    };
    const latestResponse: TeamSchedule = {
      ...equipmentSchedule,
      ...(isMicrophone
        ? { microphoneAssignments: { [sundayOccurrenceId]: { "position-keys::0": ["mic-two"] } } }
        : { iemAssignments: { [sundayOccurrenceId]: { "position-keys::0": ["iem-two"] } } }),
    };
    let resolveFirstMicrophone!: (response: UpdateTeamScheduleAssignmentMicrophonesResponse) => void;
    let resolveSecondMicrophone!: (response: UpdateTeamScheduleAssignmentMicrophonesResponse) => void;
    let resolveFirstIem!: (response: UpdateTeamScheduleAssignmentIemsResponse) => void;
    let resolveSecondIem!: (response: UpdateTeamScheduleAssignmentIemsResponse) => void;
    if (isMicrophone) {
      mockUpdateTeamScheduleAssignmentMicrophones
        .mockImplementationOnce(() => new Promise((resolve) => { resolveFirstMicrophone = resolve; }))
        .mockImplementationOnce(() => new Promise((resolve) => { resolveSecondMicrophone = resolve; }));
    } else {
      mockUpdateTeamScheduleAssignmentIems
        .mockImplementationOnce(() => new Promise((resolve) => { resolveFirstIem = resolve; }))
        .mockImplementationOnce(() => new Promise((resolve) => { resolveSecondIem = resolve; }));
    }

    renderTeams();
    await waitForScheduleGrid();
    const label = isMicrophone ? /Microphone for Avery \(Keys\)$/i : /Microphone for Avery \(Keys\) IEM$/i;
    const selector = await screen.findByRole("combobox", { name: label });
    await user.click(selector);
    await user.click(await screen.findByRole("option", { name: isMicrophone ? "Wireless One" : /IEM One/ }));
    await waitFor(() => expect(isMicrophone ? mockUpdateTeamScheduleAssignmentMicrophones : mockUpdateTeamScheduleAssignmentIems).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("combobox", { name: label }));
    await user.click(await screen.findByRole("option", { name: isMicrophone ? "Wireless Two" : /IEM Two/ }));
    expect(screen.getByRole("combobox", { name: label })).toHaveTextContent(isMicrophone ? "Wireless Two" : "IEM Two");
    expect(isMicrophone ? mockUpdateTeamScheduleAssignmentMicrophones : mockUpdateTeamScheduleAssignmentIems).toHaveBeenCalledTimes(1);

    await act(async () => {
      const response = { success: true, schedule: firstResponse };
      if (isMicrophone) resolveFirstMicrophone(response);
      else resolveFirstIem(response);
    });
    await waitFor(() => expect(isMicrophone ? mockUpdateTeamScheduleAssignmentMicrophones : mockUpdateTeamScheduleAssignmentIems).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("combobox", { name: label })).toHaveTextContent(isMicrophone ? "Wireless Two" : "IEM Two");
    await act(async () => {
      const response = { success: true, schedule: latestResponse };
      if (isMicrophone) resolveSecondMicrophone(response);
      else resolveSecondIem(response);
    });
    await waitFor(() => expect(screen.getByRole("combobox", { name: label })).toHaveTextContent(isMicrophone ? "Wireless Two" : "IEM Two"));
  });

  it("queues microphone assignment after a newly added schedule slot is saved", async () => {
    const user = userEvent.setup();
    const microphoneSchedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      microphoneAssignments: {},
    };
    const addedSchedule = {
      ...microphoneSchedule,
      additionalPositionSlots: { [sundayOccurrenceId]: ["position-vocal::1"] },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      teams: scheduleBootstrap.teams.map((team) => ({ ...team, usesMicrophoneAssignments: true })),
      schedules: [microphoneSchedule],
    }));
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [{ id: "mic-lead", name: "Lead vocal", type: "Handheld", color: "#22d3ee" }],
      audiences: [],
    });
    let resolveAddSlot!: (value: Awaited<ReturnType<typeof addTeamSchedulePositionSlot>>) => void;
    mockAddTeamSchedulePositionSlot.mockImplementationOnce(() => new Promise((resolve) => { resolveAddSlot = resolve; }));
    mockUpdateTeamScheduleAssignmentMicrophones.mockResolvedValue({
      success: true,
      schedule: { ...addedSchedule, microphoneAssignments: { [sundayOccurrenceId]: { "position-vocal::1": ["mic-lead"] } } },
    } satisfies UpdateTeamScheduleAssignmentMicrophonesResponse);

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: /Add position/i }));
    await user.click(await screen.findByRole("menuitem", { name: /Add Vocal 2/i }));
    await waitFor(() => expect(mockAddTeamSchedulePositionSlot).toHaveBeenCalledTimes(1));

    const microphoneSelect = await screen.findByRole("combobox", { name: /Microphone for Unassigned \(Vocal 2\)/i });
    await user.click(microphoneSelect);
    await user.click(await screen.findByRole("option", { name: /Lead vocal/i }));
    expect(mockUpdateTeamScheduleAssignmentMicrophones).not.toHaveBeenCalled();

    await act(async () => resolveAddSlot({ success: true, schedule: addedSchedule }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentMicrophones).toHaveBeenCalledWith(
      "church-1",
      "schedule-july",
      { serviceId: sundayOccurrenceId, positionSlotKey: "position-vocal::1", microphoneIds: ["mic-lead"] },
    ));
  });

  it("queues IEM assignment after a newly added schedule slot is saved", async () => {
    const user = userEvent.setup();
    const iemSchedule: TeamSchedule = { ...scheduleBootstrap.schedules[0], iemAssignments: {} };
    const addedSchedule = {
      ...iemSchedule,
      additionalPositionSlots: { [sundayOccurrenceId]: ["position-vocal::1"] },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      teams: scheduleBootstrap.teams.map((team) => ({ ...team, usesIemAssignments: true })),
      schedules: [iemSchedule],
    }));
    mockGetServiceEquipment.mockResolvedValue({
      success: true,
      equipment: [{ id: "iem-pack", category: "iem", name: "Stage pack", subtype: "wireless-beltpack" }],
    });
    let resolveAddSlot!: (value: Awaited<ReturnType<typeof addTeamSchedulePositionSlot>>) => void;
    mockAddTeamSchedulePositionSlot.mockImplementationOnce(() => new Promise((resolve) => { resolveAddSlot = resolve; }));
    mockUpdateTeamScheduleAssignmentIems.mockResolvedValue({
      success: true,
      schedule: { ...addedSchedule, iemAssignments: { [sundayOccurrenceId]: { "position-vocal::1": ["iem-pack"] } } },
    } satisfies UpdateTeamScheduleAssignmentIemsResponse);

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: /Add position/i }));
    await user.click(await screen.findByRole("menuitem", { name: /Add Vocal 2/i }));
    await waitFor(() => expect(mockAddTeamSchedulePositionSlot).toHaveBeenCalledTimes(1));

    const iemSelect = await screen.findByRole("combobox", { name: /Microphone for Unassigned \(Vocal 2\) IEM/i });
    await user.click(iemSelect);
    await user.click(await screen.findByRole("option", { name: /Stage pack/i }));
    expect(mockUpdateTeamScheduleAssignmentIems).not.toHaveBeenCalled();

    await act(async () => resolveAddSlot({ success: true, schedule: addedSchedule }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentIems).toHaveBeenCalledWith(
      "church-1",
      "schedule-july",
      { serviceId: sundayOccurrenceId, positionSlotKey: "position-vocal::1", iemIds: ["iem-pack"] },
    ));
  });

  it.each(["microphone", "IEM"] as const)("recovers a dependent %s choice after an added position save fails", async (equipmentType) => {
    const user = userEvent.setup();
    const isMicrophone = equipmentType === "microphone";
    mockAddTeamSchedulePositionSlot.mockReset();
    mockGetServiceEquipment.mockReset();
    const schedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      assignments: {},
      microphoneAssignments: {},
      iemAssignments: {},
    };
    const addedSchedule: TeamSchedule = {
      ...schedule,
      additionalPositionSlots: { [sundayOccurrenceId]: ["position-vocal::1"] },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      teams: scheduleBootstrap.teams.map((team) => ({
        ...team,
        usesMicrophoneAssignments: isMicrophone,
        usesIemAssignments: !isMicrophone,
      })),
      schedules: [schedule],
    }));
    mockEnsureTeamScheduleForPeriod.mockResolvedValue({
      success: true,
      created: false,
      schedule,
    });
    mockUpdateTeamScheduleAssignment.mockResolvedValue({
      success: true,
      schedule: { ...schedule, assignments: { [sundayOccurrenceId]: { "position-keys::0": { primaryMemberId: "member-avery" } } } },
    });
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [{ id: "mic-lead", name: "Lead vocal", type: "Handheld", color: "#22d3ee" }],
      audiences: [],
    });
    mockGetServiceEquipment.mockResolvedValue({
      success: true,
      equipment: [{ id: "iem-pack", category: "iem", name: "Stage pack", subtype: "wireless-beltpack" }],
    });
    let rejectFirstAdd!: (error: Error) => void;
    let resolveRetryAdd!: (result: Awaited<ReturnType<typeof addTeamSchedulePositionSlot>>) => void;
    mockAddTeamSchedulePositionSlot
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirstAdd = reject; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRetryAdd = resolve; }));
    if (isMicrophone) {
      mockUpdateTeamScheduleAssignmentMicrophones.mockResolvedValue({
        success: true,
        schedule: { ...addedSchedule, microphoneAssignments: { [sundayOccurrenceId]: { "position-vocal::1": ["mic-lead"] } } },
      });
    } else {
      mockUpdateTeamScheduleAssignmentIems.mockResolvedValue({
        success: true,
        schedule: { ...addedSchedule, iemAssignments: { [sundayOccurrenceId]: { "position-vocal::1": ["iem-pack"] } } },
      });
    }

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: /Add position/i }));
    await user.click(await screen.findByRole("menuitem", { name: /Add Vocal 2/i }));
    await waitFor(() => expect(mockAddTeamSchedulePositionSlot).toHaveBeenCalledTimes(1));

    const label = isMicrophone
      ? /Microphone for Unassigned \(Vocal 2\)$/i
      : /Microphone for Unassigned \(Vocal 2\) IEM$/i;
    const selector = await screen.findByRole("combobox", { name: label });
    await user.click(selector);
    await waitFor(() => expect(mockGetServiceEquipment).toHaveBeenCalledTimes(isMicrophone ? 0 : 1));
    await user.click(await screen.findByRole("option", { name: isMicrophone ? "Lead vocal" : /Stage pack/i }));
    expect(selector).toHaveTextContent(isMicrophone ? "Lead vocal" : "Stage pack");

    await act(async () => rejectFirstAdd(new Error("Position write failed.")));
    await screen.findByText("Couldn't save this position. It stays visible while you retry.");
    expect(await screen.findByText(/because its position hasn't been saved/i)).toBeInTheDocument();
    expect(isMicrophone
      ? mockUpdateTeamScheduleAssignmentMicrophones
      : mockUpdateTeamScheduleAssignmentIems).not.toHaveBeenCalled();
    expect(screen.getByRole("combobox", { name: label })).toHaveTextContent(isMicrophone ? "Lead vocal" : "Stage pack");

    await user.click(await screen.findByRole("button", { name: /Sunday Keys, Unassigned/i }));
    await user.click(await screen.findByRole("button", { name: "Assign Avery" }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));

    const retryButtons = await screen.findAllByRole("button", { name: "Retry save" });
    await user.click(retryButtons[0]);
    await waitFor(() => expect(mockAddTeamSchedulePositionSlot).toHaveBeenCalledTimes(2));
    expect(isMicrophone
      ? mockUpdateTeamScheduleAssignmentMicrophones
      : mockUpdateTeamScheduleAssignmentIems).not.toHaveBeenCalled();

    await act(async () => resolveRetryAdd({ success: true, schedule: addedSchedule }));
    await waitFor(() => expect(isMicrophone
      ? mockUpdateTeamScheduleAssignmentMicrophones
      : mockUpdateTeamScheduleAssignmentIems).toHaveBeenCalledTimes(1));
    const addRetryCall = mockAddTeamSchedulePositionSlot.mock.invocationCallOrder[1];
    const equipmentCall = (isMicrophone
      ? mockUpdateTeamScheduleAssignmentMicrophones
      : mockUpdateTeamScheduleAssignmentIems).mock.invocationCallOrder[0];
    expect(addRetryCall).toBeLessThan(equipmentCall);
    expect((isMicrophone
      ? mockUpdateTeamScheduleAssignmentMicrophones
      : mockUpdateTeamScheduleAssignmentIems).mock.calls[0][2]).toMatchObject({
      serviceId: sundayOccurrenceId,
      positionSlotKey: "position-vocal::1",
      ...(isMicrophone ? { microphoneIds: ["mic-lead"] } : { iemIds: ["iem-pack"] }),
    });
  });

  it("cancels a pending dependent equipment choice when its added position is removed", async () => {
    const user = userEvent.setup();
    mockAddTeamSchedulePositionSlot.mockReset();
    mockGetServiceEquipment.mockReset();
    const schedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      assignments: {},
      microphoneAssignments: {},
      iemAssignments: {},
    };
    const addedSchedule: TeamSchedule = {
      ...schedule,
      additionalPositionSlots: { [sundayOccurrenceId]: ["position-vocal::1"] },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      teams: scheduleBootstrap.teams.map((team) => ({ ...team, usesMicrophoneAssignments: true })),
      schedules: [schedule],
    }));
    mockEnsureTeamScheduleForPeriod.mockResolvedValue({
      success: true,
      created: false,
      schedule,
    });
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [{ id: "mic-lead", name: "Lead vocal", type: "Handheld", color: "#22d3ee" }],
      audiences: [],
    });
    let resolveAdd!: (result: Awaited<ReturnType<typeof addTeamSchedulePositionSlot>>) => void;
    mockAddTeamSchedulePositionSlot.mockImplementationOnce(() => new Promise((resolve) => { resolveAdd = resolve; }));
    mockRemoveTeamSchedulePositionSlot.mockResolvedValue({
      success: true,
      schedule: { ...schedule, additionalPositionSlots: {} },
    });

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: /Add position/i }));
    await user.click(await screen.findByRole("menuitem", { name: /Add Vocal 2/i }));
    await waitFor(() => expect(mockAddTeamSchedulePositionSlot).toHaveBeenCalledTimes(1));
    const microphoneSelect = await screen.findByRole("combobox", { name: /Microphone for Unassigned \(Vocal 2\)/i });
    await user.click(microphoneSelect);
    await user.click(await screen.findByRole("option", { name: "Lead vocal" }));
    expect(mockUpdateTeamScheduleAssignmentMicrophones).not.toHaveBeenCalled();

    await user.click(await screen.findByRole("button", { name: "Remove Vocal 2 from this date" }));
    expect(await screen.findByRole("heading", { name: "Remove added position" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove position" }));
    expect(mockRemoveTeamSchedulePositionSlot).not.toHaveBeenCalled();

    await act(async () => resolveAdd({ success: true, schedule: addedSchedule }));
    await waitFor(() => expect(mockRemoveTeamSchedulePositionSlot).toHaveBeenCalledWith(
      "church-1",
      "schedule-july",
      { serviceId: sundayOccurrenceId, positionSlotKey: "position-vocal::1" },
    ));
    expect(mockUpdateTeamScheduleAssignmentMicrophones).not.toHaveBeenCalled();
    expect(screen.queryByText("Position added for this date.")).not.toBeInTheDocument();
  });

  it("keeps independent microphone edits when responses arrive out of order", async () => {
    const user = userEvent.setup();
    const microphoneSchedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      microphoneAssignments: {
        [sundayOccurrenceId]: {
          "position-vocal::0": ["mic-vocal"],
          "position-keys::0": ["mic-keys"],
        },
      },
    };
    const afterKeysCleared: TeamSchedule = {
      ...microphoneSchedule,
      microphoneAssignments: {
        [sundayOccurrenceId]: {
          "position-vocal::0": ["mic-vocal"],
        },
      },
    };
    const afterVocalChanged: TeamSchedule = {
      ...afterKeysCleared,
      microphoneAssignments: {
        [sundayOccurrenceId]: {
          "position-vocal::0": ["mic-lead"],
        },
      },
    };
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        teams: scheduleBootstrap.teams.map((team) => ({
          ...team,
          usesMicrophoneAssignments: true,
        })),
        schedules: [microphoneSchedule],
      }),
    );
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [
        { id: "mic-vocal", name: "Vocal mic", type: "Handheld", color: "#22d3ee" },
        { id: "mic-keys", name: "Keys mic", type: "Handheld", color: "#f59e0b" },
        { id: "mic-lead", name: "Lead vocal", type: "Lapel", color: "#a855f7" },
      ],
      audiences: [],
    });
    let resolveFirstSave: (value: UpdateTeamScheduleAssignmentMicrophonesResponse) => void =
      () => undefined;
    let resolveSecondSave: (value: UpdateTeamScheduleAssignmentMicrophonesResponse) => void =
      () => undefined;
    mockUpdateTeamScheduleAssignmentMicrophones
      .mockImplementationOnce(
        () =>
          new Promise<UpdateTeamScheduleAssignmentMicrophonesResponse>((resolve) => {
            resolveFirstSave = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<UpdateTeamScheduleAssignmentMicrophonesResponse>((resolve) => {
            resolveSecondSave = resolve;
          }),
      );

    renderTeams();
    await waitForScheduleGrid();

    const keysMicrophone = await screen.findByRole("combobox", {
      name: /Microphone for Avery \(Keys\)/i,
    });
    await user.click(keysMicrophone);
    await user.click(await screen.findByRole("option", { name: /^No microphone$/i }));
    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignmentMicrophones).toHaveBeenCalledTimes(1);
    });

    const vocalMicrophone = await screen.findByRole("combobox", {
      name: /Microphone for Unassigned \(Vocal\)/i,
    });
    await user.click(vocalMicrophone);
    await user.click(await screen.findByRole("option", { name: /^Lead vocal$/i }));

    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignmentMicrophones).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      resolveSecondSave({ success: true, schedule: afterVocalChanged });
    });
    expect(
      screen.getByRole("combobox", {
        name: /Microphone for Unassigned \(Vocal\)/i,
      }),
    ).toHaveTextContent("Lead vocal");

    await act(async () => {
      resolveFirstSave({ success: true, schedule: afterKeysCleared });
    });
    expect(screen.getByRole("combobox", { name: /Microphone for Unassigned \(Vocal\)/i })).toHaveTextContent("Lead vocal");
    expect(screen.getByRole("combobox", { name: /Microphone for Avery \(Keys\)/i })).toHaveTextContent("No microphone");
  });

  it("keeps a cleared microphone cleared after a bootstrap summary refresh", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const microphoneSchedule: TeamSchedule = {
        ...scheduleBootstrap.schedules[0],
        microphoneAssignments: {
          [sundayOccurrenceId]: {
            "position-keys::0": ["mic-lead"],
          },
        },
      };
      const afterCleared: TeamSchedule = {
        ...microphoneSchedule,
        microphoneAssignments: {},
      };
      const {
        assignments: _assignments,
        microphoneAssignments: _mics,
        additionalPositionSlots: _slots,
        ...summaryBase
      } = afterCleared;
      const summaryRefresh = {
        ...scheduleBootstrap,
        teams: scheduleBootstrap.teams.map((team) => ({
          ...team,
          usesMicrophoneAssignments: true,
        })),
        schedules: [
          {
            ...summaryBase,
            assignmentsOmitted: true,
          },
        ],
      };
      mockGetTeamsBootstrap.mockResolvedValue(
        asTeamsBootstrapResponse({
          ...scheduleBootstrap,
          teams: scheduleBootstrap.teams.map((team) => ({
            ...team,
            usesMicrophoneAssignments: true,
          })),
          schedules: [microphoneSchedule],
        }),
      );
      mockGetServicePlanMicrophones.mockResolvedValue({
        success: true,
        microphones: [
          {
            id: "mic-lead",
            name: "Lead vocal",
            type: "Handheld",
            color: "#22d3ee",
          },
        ],
        audiences: [],
      });
      mockUpdateTeamScheduleAssignmentMicrophones.mockResolvedValue({
        success: true,
        schedule: afterCleared,
      } satisfies UpdateTeamScheduleAssignmentMicrophonesResponse);

      renderTeams();
      await waitForScheduleGrid();

      const microphoneSelect = await screen.findByRole("combobox", {
        name: /Microphone for Avery \(Keys\)/i,
      });
      await user.click(microphoneSelect);
      await user.click(
        await screen.findByRole("option", { name: /^No microphone$/i }),
      );

      await waitFor(() => {
        expect(mockUpdateTeamScheduleAssignmentMicrophones).toHaveBeenCalledWith(
          "church-1",
          "schedule-july",
          {
            serviceId: sundayOccurrenceId,
            positionSlotKey: "position-keys::0",
            microphoneIds: [],
          },
        );
      });
      await waitFor(() => {
        expect(
          screen.getByRole("combobox", {
            name: /Microphone for Avery \(Keys\)/i,
          }),
        ).toHaveTextContent("No microphone");
      });

      // A stale-on-focus bootstrap often returns this schedule as a summary (maps omitted).
      // Retained hydration must reuse the cleared maps from the local save — not
      // the pre-clear snapshot that was retained when the grid first opened.
      mockGetTeamsBootstrap.mockResolvedValue(
        asTeamsBootstrapResponse(summaryRefresh as unknown as TestTeamsBootstrap),
      );
      await act(async () => {
        jest.advanceTimersByTime(5 * 60 * 1000 + 3500);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await waitFor(() => {
        expect(mockGetTeamsBootstrap).toHaveBeenCalledTimes(2);
      });
      expect(
        screen.getByRole("combobox", {
          name: /Microphone for Avery \(Keys\)/i,
        }),
      ).toHaveTextContent("No microphone");
    } finally {
      jest.useRealTimers();
    }
  });

  it("hydrates a schedule explicitly opened from history after its summary arrives", async () => {
    const { assignments: _assignments, ...summaryBase } = scheduleBootstrap.schedules[0];
    const scheduleId = "schedule-june";
    const summary = {
      ...summaryBase,
      scheduleId,
      name: "June",
      assignmentsOmitted: true,
    };
    const hydrated = {
      ...scheduleBootstrap.schedules[0],
      scheduleId,
      name: "June",
    };
    mockGetTeamsBootstrap.mockResolvedValue({
      ...scheduleBootstrap,
      schedules: [summary],
    } as TeamsBootstrapResponse);
    let resolveDetail!: (value: Awaited<ReturnType<typeof getTeamScheduleDetail>>) => void;
    mockGetTeamScheduleDetail.mockImplementationOnce(() => new Promise((resolve) => {
      resolveDetail = resolve;
    }));

    const user = userEvent.setup();
    renderTeams();
    await waitForTeamsBootstrap();
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(screen.getByRole("menuitem", { name: "Schedule history" }));
    const historySchedule = await screen.findByRole("button", { name: /June/i });
    expect(historySchedule).toHaveClass("cursor-pointer");
    await user.click(historySchedule);

    await waitFor(() => {
      expect(mockGetTeamScheduleDetail).toHaveBeenCalledWith("church-1", scheduleId);
    });
    expect(await screen.findByText("Loading this schedule's assignments…")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Schedule staffing summary" })).not.toBeInTheDocument();
    await act(async () => {
      resolveDetail({ success: true, schedule: hydrated, relatedSchedules: [] });
    });
    expect(
      await screen.findByRole("button", { name: /Sunday Vocal/i }, { timeout: 8_000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Schedule staffing summary" })).toHaveTextContent("1 / 2");
  });

  it("saves custom-schedule auto-fill as one targeted assignment batch", async () => {
    const user = userEvent.setup();
    const autoFillSchedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      assignments: {},
      occurrences: [
        {
          occurrenceId: sundayOccurrenceId,
          serviceId: "service-sunday",
          name: "Sunday",
          startsAt: "2026-07-05T10:00:00.000Z",
          positionRequirements: [
            { positionId: "position-vocal", count: 1 },
            { positionId: "position-keys", count: 1 },
          ],
        },
      ],
    };
    let resolveSave: (value: UpdateTeamScheduleAssignmentsBatchResponse) => void = () => undefined;
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        members: scheduleBootstrap.members.map((member) => ({
          ...member,
          blockoutDates: [],
        })),
        schedules: [autoFillSchedule],
      }),
    );
    mockUpdateTeamScheduleAssignmentsBatch.mockImplementationOnce(
      () =>
        new Promise<UpdateTeamScheduleAssignmentsBatchResponse>((resolve) => {
          resolveSave = resolve;
        }),
    );

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(await screen.findByRole("menuitem", { name: /^Auto-fill$/i }));
    await user.click(await screen.findByRole("button", { name: /^Continue$/i }));

    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenCalledTimes(1);
    });
    expect(mockUpdateTeamScheduleAssignment).not.toHaveBeenCalled();
    expect(mockUpdateTeamSchedule).not.toHaveBeenCalled();
    expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenCalledWith(
      "church-1",
      "schedule-july",
      expect.objectContaining({
        changes: expect.arrayContaining([
          expect.objectContaining({
            serviceId: sundayOccurrenceId,
            positionSlotKey: "position-vocal::0",
            expectedCell: "",
            assignment: { primaryMemberId: expect.any(String) },
          }),
          expect.objectContaining({
            serviceId: sundayOccurrenceId,
            positionSlotKey: "position-keys::0",
            expectedCell: "",
            assignment: { primaryMemberId: expect.any(String) },
          }),
        ]),
      }),
    );

    await user.click(sectionNavigation().getByRole("link", { name: /^Members$/i }));
    expect(
      await screen.findByRole("dialog", { name: /Unsaved changes/i }),
    ).toBeInTheDocument();

    resolveSave({
      success: true,
      schedule: {
        ...autoFillSchedule,
        assignments: {
          [sundayOccurrenceId]: Object.fromEntries(
            mockUpdateTeamScheduleAssignmentsBatch.mock.calls[0][2].changes.map(
              (change) => [change.positionSlotKey, change.assignment],
            ),
          ) as NonNullable<TeamSchedule["assignments"]>[string],
        },
      },
      accepted: [
        { serviceId: sundayOccurrenceId, positionSlotKey: "position-vocal::0" },
        { serviceId: sundayOccurrenceId, positionSlotKey: "position-keys::0" },
      ],
      skipped: [],
    });
    await user.click(screen.getByRole("button", { name: /^Stay$/i }));
    await waitFor(() => {
      expect(screen.getByText(/Auto-filled 2 of 2 open slots/i)).toBeInTheDocument();
    });

  });

  it("keeps Auto Fill as one undo and redo assignment operation", async () => {
    const user = userEvent.setup();
    const autoFillSchedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      assignments: {},
      occurrences: [
        {
          ...scheduleBootstrap.schedules[0].occurrences![0],
          positionRequirements: [
            { positionId: "position-vocal", count: 1 },
            { positionId: "position-keys", count: 1 },
          ],
        },
      ],
    };
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        members: scheduleBootstrap.members.map((member) => ({
          ...member,
          blockoutDates: [],
        })),
        schedules: [autoFillSchedule],
      }),
    );
    let persistedSchedule = autoFillSchedule;
    mockUpdateTeamScheduleAssignmentsBatch.mockImplementation(async (_churchId, _scheduleId, body) => {
      const assignments = { ...(persistedSchedule.assignments || {}) };
      body.changes.forEach((change) => {
        const row = { ...(assignments[change.serviceId] || {}) };
        if (change.assignment) row[change.positionSlotKey] = change.assignment;
        else delete row[change.positionSlotKey];
        if (Object.keys(row).length) assignments[change.serviceId] = row;
        else delete assignments[change.serviceId];
      });
      persistedSchedule = { ...persistedSchedule, assignments };
      return {
        success: true,
        schedule: persistedSchedule,
        accepted: body.changes.map(({ serviceId, positionSlotKey }) => ({ serviceId, positionSlotKey })),
        skipped: [],
      };
    });

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(await screen.findByRole("menuitem", { name: /^Auto-fill$/i }));
    await user.click(await screen.findByRole("button", { name: /^Continue$/i }));
    await screen.findByText(/Auto-filled 2 of 2 open slots/i);

    const undoButton = screen.getByRole("button", { name: /Undo auto-fill 2 slots/i });
    await waitFor(() => expect(undoButton).toBeEnabled());
    await user.click(undoButton);
    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenCalledTimes(2));
    expect(mockUpdateTeamScheduleAssignmentsBatch.mock.calls[1][2].changes).toHaveLength(2);

    const redoButton = screen.getByRole("button", { name: /Redo auto-fill 2 slots/i });
    await waitFor(() => expect(redoButton).toBeEnabled());
    await user.click(redoButton);
    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenCalledTimes(3));
    expect(mockUpdateTeamScheduleAssignmentsBatch.mock.calls[2][2].changes).toHaveLength(2);
  });

  it("auto-fills generated schedules without changing hidden occurrence identity or assignments", async () => {
    const user = userEvent.setup();
    const hiddenOccurrenceId = "service-hidden@2026-07-12T10:00:00.000Z";
    const hiddenAssignments = {
      [hiddenOccurrenceId]: {
        "position-vocal::0": { primaryMemberId: "member-avery" },
      },
    };
    const generatedSchedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      scheduleId: "generated_0123456789abcdef",
      source: "generated-period",
      generatedPeriodKey: "july-2026-key",
      assignments: hiddenAssignments,
      occurrences: [
        {
          ...scheduleBootstrap.schedules[0].occurrences![0],
          positionRequirements: [
            { positionId: "position-vocal", count: 1 },
            { positionId: "position-keys", count: 1 },
          ],
        },
        {
          occurrenceId: hiddenOccurrenceId,
          serviceId: "service-hidden",
          name: "Hidden service",
          startsAt: "2026-07-12T10:00:00.000Z",
          // This persisted service has no position on the selected team, so it
          // has no assignment cells in the Auto Fill plan.
          positionRequirements: [{ positionId: "position-hidden", count: 1 }],
        },
      ],
    };
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        members: scheduleBootstrap.members.map((member) => ({
          ...member,
          blockoutDates: [],
        })),
        schedules: [generatedSchedule],
      }),
    );
    mockUpdateTeamScheduleAssignmentsBatch.mockImplementationOnce(async (_churchId, _scheduleId, body) => {
      const assignments = { ...generatedSchedule.assignments };
      body.changes.forEach((change) => {
        assignments[change.serviceId] = {
          ...(assignments[change.serviceId] || {}),
          ...(change.assignment
            ? { [change.positionSlotKey]: change.assignment }
            : {}),
        };
      });
      return {
        success: true,
        schedule: {
          ...generatedSchedule,
          assignments: assignments as NonNullable<TeamSchedule["assignments"]>,
        },
        accepted: body.changes.map(({ serviceId, positionSlotKey }) => ({ serviceId, positionSlotKey })),
        skipped: [],
      };
    });

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(await screen.findByRole("menuitem", { name: /^Auto-fill$/i }));
    await user.click(await screen.findByRole("button", { name: /^Continue$/i }));

    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/Auto-filled 2 of 2 open slots/i)).toBeInTheDocument();
    const [, scheduleId, body] = mockUpdateTeamScheduleAssignmentsBatch.mock.calls[0];
    expect(scheduleId).toBe("generated_0123456789abcdef");
    expect(body.changes).toHaveLength(2);
    expect(body.changes.every((change) => change.serviceId === sundayOccurrenceId)).toBe(true);
    expect(body).not.toHaveProperty("occurrences");
    expect(body).not.toHaveProperty("assignments");
    expect(mockUpdateTeamSchedule).not.toHaveBeenCalled();
    expect(mockUpdateTeamScheduleAssignment).not.toHaveBeenCalled();
  });

  it("retries Auto Fill after cross-team conflict confirmation with the server fingerprint", async () => {
    const user = userEvent.setup();
    const autoFillSchedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      assignments: {},
      occurrences: [
        {
          ...scheduleBootstrap.schedules[0].occurrences![0],
          positionRequirements: [
            { positionId: "position-vocal", count: 1 },
            { positionId: "position-keys", count: 1 },
          ],
        },
      ],
    };
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        members: scheduleBootstrap.members.map((member) => ({
          ...member,
          blockoutDates: [],
        })),
        schedules: [autoFillSchedule],
      }),
    );
    mockUpdateTeamScheduleAssignmentsBatch.mockRejectedValueOnce(
      Object.assign(new Error("Schedule conflict"), {
        status: 409,
        details: {
          conflictFingerprint: "auto-fill-conflict-v1",
          occurrenceConflicts: [{
            memberId: "member-avery",
            scheduleId: "other-schedule",
            scheduleName: "Production",
            teamId: "team-production",
            occurrenceId: sundayOccurrenceId,
            conflictingOccurrenceId: sundayOccurrenceId,
            cellKeys: ["position-camera::0"],
          }],
        },
      }),
    );

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(await screen.findByRole("menuitem", { name: /^Auto-fill$/i }));
    await user.click(await screen.findByRole("button", { name: /^Continue$/i }));

    expect(
      await screen.findByRole("heading", { name: /Schedule conflict/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Schedule anyway/i }));
    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenCalledTimes(2);
    });
    expect(mockUpdateTeamScheduleAssignmentsBatch.mock.calls[1][2]).toEqual(
      expect.objectContaining({
        confirmedOccurrenceConflictFingerprint: "auto-fill-conflict-v1",
      }),
    );
    expect(await screen.findByText(/Auto-filled 2 of 2 open slots/i)).toBeInTheDocument();
  });

  it("keeps auto-fill choices for retry and clears highlights when saving fails", async () => {
    const user = userEvent.setup();
    const autoFillSchedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      assignments: {},
      occurrences: [
        {
          occurrenceId: sundayOccurrenceId,
          serviceId: "service-sunday",
          name: "Sunday",
          startsAt: "2026-07-05T10:00:00.000Z",
          positionRequirements: [
            { positionId: "position-vocal", count: 1 },
            { positionId: "position-keys", count: 1 },
          ],
        },
      ],
    };
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        members: scheduleBootstrap.members.map((member) => ({
          ...member,
          blockoutDates: [],
        })),
        schedules: [autoFillSchedule],
      }),
    );
    // Reject after the first reveal step has painted so the failure path must
    // clear just-filled highlights rather than relying on them never appearing.
    mockUpdateTeamScheduleAssignmentsBatch.mockImplementationOnce(
      () =>
        new Promise<UpdateTeamScheduleAssignmentsBatchResponse>((_resolve, reject) => {
          setTimeout(() => reject(new Error("Save failed")), 80);
        }),
    );

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(await screen.findByRole("menuitem", { name: /^Auto-fill$/i }));
    await user.click(await screen.findByRole("button", { name: /^Continue$/i }));

    expect(
      await screen.findByText(/Your picks are still here/i, {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Retry save/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Sunday Vocal, Unassigned/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Sunday Keys, Unassigned/i }),
    ).not.toBeInTheDocument();
    // outline-cyan-300/40 is only applied while justFilled is true.
    const justFilledCells = screen
      .getAllByRole("cell")
      .filter((cell) => cell.className.includes("outline-cyan-300/40"));
    expect(justFilledCells).toHaveLength(0);
  });

  it("refreshes other-team schedules before auto-fill considers their members", async () => {
    const user = userEvent.setup();
    const openSchedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      assignments: {},
      occurrences: [
        {
          ...scheduleBootstrap.schedules[0].occurrences![0],
          positionRequirements: [{ positionId: "position-vocal", count: 1 }],
        },
      ],
    };
    const otherTeamSchedule: TeamSchedule = {
      ...openSchedule,
      scheduleId: "schedule-production",
      name: "Production July",
      teamId: "team-production",
      assignments: {
        [sundayOccurrenceId]: {
          "position-camera::0": { primaryMemberId: "member-avery" },
        },
      },
    };
    const staleOtherTeamSchedule: TeamScheduleSummary = {
      ...otherTeamSchedule,
    };
    mockGetTeamsBootstrap.mockResolvedValue({
      ...scheduleBootstrap,
      teams: [
        ...scheduleBootstrap.teams,
        {
          teamId: "team-production",
          churchId: "church-1",
          name: "Production",
          memberIds: [],
        },
      ],
      schedules: [openSchedule, staleOtherTeamSchedule],
    });
    mockGetTeamScheduleDetail.mockResolvedValue({
      success: true,
      schedule: openSchedule,
      relatedSchedules: [otherTeamSchedule],
    });

    renderTeams();
    await waitForScheduleGrid();

    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(await screen.findByRole("menuitem", { name: /^Auto-fill$/i }));
    await user.click(await screen.findByRole("button", { name: /^Continue$/i }));

    await waitFor(() => {
      expect(mockGetTeamScheduleDetail).toHaveBeenCalledWith(
        "church-1",
        "schedule-july",
      );
    });
    expect(
      await screen.findByText(/No eligible person was available for the open slots/i),
    ).toBeInTheDocument();
    expect(mockUpdateTeamSchedule).not.toHaveBeenCalled();
  });

  it("routes the admin sections through sidebar links without using public link paths", async () => {
    const user = userEvent.setup();
    renderTeams();

    expect(await screen.findByRole("heading", { name: /^Schedules$/i })).toBeInTheDocument();

    await openTeamsNavigationIfNeeded(user);

    expect(sectionNavigation().getByRole("link", { name: /^Schedules$/i })).toHaveAttribute(
      "href",
      "/teams-and-services/schedules",
    );
    expect(sectionNavigation().getByRole("link", { name: /^Forms$/i })).toHaveAttribute(
      "href",
      "/teams-and-services/forms",
    );
    expect(sectionNavigation().getByRole("link", { name: /^Forms$/i })).not.toHaveAttribute(
      "href",
      "/teams/intake",
    );

    await openTeamsNavigationIfNeeded(user);
    const membersLink = sectionNavigation().getByRole("link", { name: /^Members$/i });
    await user.click(membersLink);
    await waitFor(() => {
      expect(membersLink).toHaveAttribute("aria-current", "page");
    }, { timeout: 8_000 });
    expect(
      (await screen.findAllByRole("button", { name: /Create member/i }, { timeout: 8_000 }))[0],
    ).toBeInTheDocument();

    await openTeamsNavigationIfNeeded(user);
    const positionsLink = sectionNavigation().getByRole("link", { name: /^Positions$/i });
    await user.click(positionsLink);
    await waitFor(() => {
      expect(positionsLink).toHaveAttribute("aria-current", "page");
    }, { timeout: 8_000 });
    expect(
      (await screen.findAllByRole("button", { name: /Create position/i }, { timeout: 8_000 }))[0],
    ).toBeInTheDocument();

    await openTeamsNavigationIfNeeded(user);
    const teamsLink = sectionNavigation().getByRole("link", { name: /^Teams$/i });
    await user.click(teamsLink);
    await waitFor(() => {
      expect(teamsLink).toHaveAttribute("aria-current", "page");
    }, { timeout: 8_000 });
    expect(
      (await screen.findAllByRole("button", { name: /Create team/i }, { timeout: 8_000 }))[0],
    ).toBeInTheDocument();

    await openTeamsNavigationIfNeeded(user);
    const schedulesLink = sectionNavigation().getByRole("link", { name: /^Schedules$/i });
    await user.click(schedulesLink);
    await waitFor(() => {
      expect(schedulesLink).toHaveAttribute("aria-current", "page");
    }, { timeout: 8_000 });
    expect(
      await screen.findByRole("heading", { name: /^Schedules$/i }, { timeout: 8_000 }),
    ).toBeInTheDocument();
  });

  it("contains a crash inside the active Teams section", async () => {
    const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);

    renderTeams("/teams-and-services/forms");

    expect(
      await screen.findByRole("heading", { name: /Teams and Services/i }),
    ).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /This section could not load/i,
    );
    expect(sectionNavigation().getByRole("link", { name: /^Schedules$/i })).toBeInTheDocument();

    consoleErrorSpy.mockRestore();
  });

  it("creates a position with a Tabler icon and its selected color", async () => {
    const user = userEvent.setup();
    mockCreateTeamPosition.mockResolvedValue({
      success: true,
      position: {
        positionId: "position-vocal",
        churchId: "church-1",
        teamId: "team-main",
        name: "Vocal",
        description: "",
        icon: "Mic",
      },
    } satisfies CreateTeamPositionResponse);

    renderTeams("/teams-and-services/positions");
    await screen.findAllByRole("button", { name: /Create position/i });

    // Create form is gated: it is rendered but inert until "Create position" is clicked.
    const createRolePanel = screen.getByRole("region", {
      name: /Create position/i,
      hidden: true,
    });
    expect(createRolePanel).toHaveAttribute("inert");
    await user.click(screen.getAllByRole("button", { name: /Create position/i })[0]);
    expect(createRolePanel).not.toHaveAttribute("inert");

    await user.type(screen.getByLabelText(/^Name/i), "Vocal");
    await user.click(screen.getByRole("button", { name: /Icon picker/i }));
    await user.click(screen.getByRole("tab", { name: /^All icons$/i }));
    await user.type(screen.getByPlaceholderText("Search icons…"), "video");
    const videoButtons = await screen.findAllByRole("button", { name: "Video" });
    await user.click(videoButtons[videoButtons.length - 1]);
    await user.click(screen.getByRole("button", { name: "Choose custom icon color" }));
    await user.click(screen.getByRole("button", { name: "Color #22C55E" }));
    // Wait for the existing color debounce to commit to the draft before saving.
    await waitFor(() => expect(within(screen.getByRole("button", { name: /Icon picker/i })).getByTestId("selected-entity-icon")).toHaveStyle({ backgroundColor: "#22C55E" }));
    await user.click(screen.getAllByRole("button", { name: /Create position/i })[1]);

    await waitFor(() => {
      expect(mockCreateTeamPosition).toHaveBeenCalledWith("church-1", {
        name: "Vocal",
        description: "",
        icon: { source: "tabler", name: "video", color: "#22C55E" },
        teamId: "team-main",
      });
    });
  });

  it("sets a default microphone for a mic-enabled position", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        teams: scheduleBootstrap.teams.map((team) => ({
          ...team,
          usesMicrophoneAssignments: true,
        })),
      }),
    );
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [
        { id: "mic-lead", name: "Lead vocal", type: "Handheld", color: "#22d3ee" },
      ],
      audiences: [],
    });
    mockCreateTeamPosition.mockResolvedValue({
      success: true,
      position: {
        positionId: "position-lead",
        churchId: "church-1",
        teamId: "team-main",
        name: "Lead",
        defaultMicrophoneId: "mic-lead",
      },
    } satisfies CreateTeamPositionResponse);

    renderTeams("/teams-and-services/positions");
    await screen.findAllByRole("button", { name: /Create position/i });
    await user.click(screen.getAllByRole("button", { name: /Create position/i })[0]);
    await user.type(screen.getByLabelText(/^Name/i), "Lead");
    await user.click(await screen.findByLabelText(/^Default microphone/i));
    await user.click(await screen.findByRole("option", { name: "Lead vocal" }));
    await user.click(screen.getAllByRole("button", { name: /Create position/i })[1]);

    await waitFor(() => {
      expect(mockCreateTeamPosition).toHaveBeenCalledWith(
        "church-1",
        expect.objectContaining({
          name: "Lead",
          defaultMicrophoneId: "mic-lead",
          teamId: "team-main",
        }),
      );
    });
  });

  it("keeps the team editor open after saving so teams can be edited back-to-back", async () => {
    const user = userEvent.setup();
    mockUpdateTeam.mockResolvedValue({
      success: true,
      team: {
        teamId: "team-main",
        churchId: "church-1",
        name: "Main Team Renamed",
        memberIds: [],
      },
    } satisfies UpdateTeamResponse);

    renderTeams("/teams-and-services/groups");
    await screen.findByRole("button", { name: /Edit Main Team/i });
    await user.click(screen.getByRole("button", { name: /Edit Main Team/i }));
    expect(
      await screen.findByRole("heading", { name: /Edit team/i }),
    ).toBeInTheDocument();

    const nameInput = screen.getByLabelText(/^Name/i);
    await user.clear(nameInput);
    await user.type(nameInput, "Main Team Renamed");
    await user.click(screen.getByRole("button", { name: /Save team/i }));

    await waitFor(() => {
      expect(mockUpdateTeam).toHaveBeenCalledWith(
        "church-1",
        "team-main",
        expect.objectContaining({ name: "Main Team Renamed" }),
      );
    });
    // On desktop the panel stays open on save so the next team can be edited
    // without reopening it.
    expect(screen.getByRole("heading", { name: /Edit team/i })).toBeInTheDocument();
  });

  it("keeps the team editor open after saving on narrow screens", async () => {
    window.matchMedia = makeMatchMedia(true);
    const user = userEvent.setup();
    mockUpdateTeam.mockResolvedValue({
      success: true,
      team: {
        teamId: "team-main",
        churchId: "church-1",
        name: "Main Team Renamed",
        memberIds: [],
      },
    } satisfies UpdateTeamResponse);

    renderTeams("/teams-and-services/groups");
    await screen.findByRole("button", { name: /Edit Main Team/i });
    await user.click(screen.getByRole("button", { name: /Edit Main Team/i }));
    expect(
      await screen.findByRole("heading", { name: /Edit team/i }),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText(/^Name/i), " Updated");
    await user.click(screen.getByRole("button", { name: /Save team/i }));

    await waitFor(() => {
      expect(mockUpdateTeam).toHaveBeenCalled();
    });
    // Saving commits the team and leaves the editor open on every width.
    // Back or Cancel is what returns to the list.
    expect(screen.getByRole("heading", { name: /Edit team/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Saved" })).toBeDisabled();
  });

  it("shows Close for an unchanged team and Cancel after an edit", async () => {
    const user = userEvent.setup();

    renderTeams("/teams-and-services/groups");
    await user.click(await screen.findByRole("button", { name: /Edit Main Team/i }));

    expect(
      within(screen.getByRole("region", { name: "Edit team" })).getByRole(
        "button",
        { name: "Close" },
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: /Use microphone assignments/i }));

    expect(
      within(screen.getByRole("region", { name: "Edit team" })).getByRole(
        "button",
        { name: "Cancel" },
      ),
    ).toBeInTheDocument();
  });

  it("confirms before leaving a team with unsaved changes", async () => {
    const user = userEvent.setup();
    window.matchMedia = makeMatchMedia(true);

    renderTeams("/teams-and-services/groups");
    await user.click(await screen.findByRole("button", { name: /Edit Main Team/i }));
    await user.type(screen.getByLabelText(/^Name/i), " updated");

    const bottomNavigation = () => screen.getByRole("navigation", { name: "Primary navigation" });
    await user.click(within(bottomNavigation()).getByRole("link", { name: "Services" }));
    expect(
      await screen.findByRole("dialog", { name: /Unsaved changes/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stay" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /Unsaved changes/i })).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("teams-location")).toHaveTextContent("/teams-and-services/groups");
    expect(within(bottomNavigation()).getByRole("link", { name: "Teams" })).toHaveAttribute("aria-current", "page");

    await user.click(within(bottomNavigation()).getByRole("link", { name: "Services" }));
    await screen.findByRole("dialog", { name: /Unsaved changes/i });
    await user.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(await screen.findByTestId("service-plan-results-header")).toBeInTheDocument();

    await user.click(within(bottomNavigation()).getByRole("link", { name: "Teams" }));
    await user.click(await screen.findByRole("button", { name: /Edit Main Team/i }));
    await user.type(screen.getByLabelText(/^Name/i), " again");
    await user.click(screen.getByRole("button", { name: /Open menu/i }));
    const menu = screen.getByRole("dialog", { name: "Menu" });
    await user.click(within(menu).getByRole("link", { name: "Home" }));
    await screen.findByRole("dialog", { name: /Unsaved changes/i });
    await user.click(screen.getByRole("button", { name: "Stay" }));
    await user.keyboard("{Escape}");
    expect(within(bottomNavigation()).getByRole("link", { name: "Teams" })).toHaveAttribute("aria-current", "page");
    await user.click(screen.getByRole("button", { name: /Open menu/i }));
    await user.click(within(screen.getByRole("dialog", { name: "Menu" })).getByRole("link", { name: "Home" }));
    await user.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(await screen.findByTestId("home-route")).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Primary navigation" })).getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  });

  it("confirms before replacing an edited member", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse(scheduleBootstrap));

    renderTeams("/teams-and-services/members");
    await user.click(
      await screen.findByRole("button", { name: "Edit Avery Stone" }),
    );
    await user.type(await screen.findByDisplayValue("Avery"), " updated");
    await user.click(screen.getByRole("button", { name: "Edit Morgan Lee" }));

    expect(
      await screen.findByRole("dialog", { name: /Unsaved changes/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Discard changes" }));

    expect(await screen.findByDisplayValue("Morgan")).toBeInTheDocument();
  });

  it("does not create duplicate positions when Save is double-clicked", async () => {
    const user = userEvent.setup();
    let resolveCreate: (value: CreateTeamPositionResponse) => void = () => { };
    mockCreateTeamPosition.mockImplementation(
      () =>
        new Promise<CreateTeamPositionResponse>((resolve) => {
          resolveCreate = resolve;
        }),
    );

    renderTeams("/teams-and-services/positions");
    await screen.findAllByRole("button", { name: /Create position/i });
    await user.click(screen.getAllByRole("button", { name: /Create position/i })[0]);
    await user.type(screen.getByLabelText(/^Name/i), "Vocal");

    const saveButton = screen.getAllByRole("button", { name: /Create position/i })[1];
    await user.click(saveButton);
    // A second Save while the create is still in flight must be ignored so the
    // panel staying open can't spawn duplicate positions.
    await user.click(saveButton);
    expect(mockCreateTeamPosition).toHaveBeenCalledTimes(1);

    resolveCreate({
      success: true,
      position: {
        positionId: "position-vocal",
        churchId: "church-1",
        teamId: "team-main",
        name: "Vocal",
        description: "",
        icon: "",
      },
    } satisfies CreateTeamPositionResponse);

    await waitFor(() => {
      expect(mockCreateTeamPosition).toHaveBeenCalledTimes(1);
    });
  });

  it("does not rebind the panel to a stale position when an in-flight save resolves after switching", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...baseBootstrap,
        positions: [
          {
            positionId: "position-vocal",
            churchId: "church-1",
            teamId: "team-main",
            name: "Vocal",
            icon: "mic",
          },
          {
            positionId: "position-keys",
            churchId: "church-1",
            teamId: "team-main",
            name: "Keys",
            icon: "keys",
          },
        ],
      }),
    );
    let resolveVocalSave: (value: UpdateTeamPositionResponse) => void = () => { };
    mockUpdateTeamPosition.mockImplementation(
      () =>
        new Promise<UpdateTeamPositionResponse>((resolve) => {
          resolveVocalSave = resolve;
        }),
    );

    renderTeams("/teams-and-services/positions");
    await screen.findByRole("button", { name: /Edit Vocal/i });

    // Edit Vocal, save, and leave the save in flight.
    await user.click(screen.getByRole("button", { name: /Edit Vocal/i }));
    const vocalNameInput = screen.getByLabelText(/^Name/i);
    await user.clear(vocalNameInput);
    await user.type(vocalNameInput, "Lead Vocal");
    await user.click(screen.getByRole("button", { name: /Save position/i }));
    await waitFor(() => {
      expect(mockUpdateTeamPosition).toHaveBeenCalledWith(
        "church-1",
        "position-vocal",
        expect.objectContaining({ name: "Lead Vocal" }),
      );
    });

    // Switch to another position while the first save is still pending.
    await user.click(screen.getByRole("button", { name: /Edit Keys/i }));
    expect(screen.getByLabelText(/^Name/i)).toHaveValue("Keys");

    // The in-flight Vocal save resolves; the panel must stay on Keys.
    resolveVocalSave({
      success: true,
      position: {
        positionId: "position-vocal",
        churchId: "church-1",
        teamId: "team-main",
        name: "Lead Vocal",
        icon: "mic",
      },
    } satisfies UpdateTeamPositionResponse);
    await waitFor(() => {
      expect(screen.getByLabelText(/^Name/i)).toHaveValue("Keys");
    });

    // Editing and saving now must target Keys, never overwrite Vocal.
    const keysNameInput = screen.getByLabelText(/^Name/i);
    await user.clear(keysNameInput);
    await user.type(keysNameInput, "Grand Piano");
    await user.click(screen.getByRole("button", { name: /Save position/i }));

    await waitFor(() => {
      expect(mockUpdateTeamPosition).toHaveBeenLastCalledWith(
        "church-1",
        "position-keys",
        expect.objectContaining({ name: "Grand Piano" }),
      );
    });
    const vocalSaves = mockUpdateTeamPosition.mock.calls.filter(
      ([, positionId]) => positionId === "position-vocal",
    );
    expect(vocalSaves).toHaveLength(1);
  });

  it("permanently deletes a position after confirmation", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...baseBootstrap,
        positions: [
          {
            positionId: "position-vocal",
            churchId: "church-1",
            teamId: "team-main",
            name: "Vocal",
            icon: "Mic",
          },
        ],
      }),
    );
    mockDeleteTeamPosition.mockResolvedValue({
      success: true,
    } satisfies DeleteTeamPositionResponse);

    renderTeams("/teams-and-services/positions");
    await screen.findByRole("button", { name: /Edit Vocal/i });

    await user.click(screen.getByRole("button", { name: /Edit Vocal/i }));
    expect(await screen.findByRole("heading", { name: /Edit position/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Position actions/i }));
    await user.click(screen.getByRole("menuitem", { name: /Delete position/i }));
    await user.click(screen.getByRole("button", { name: /Delete Forever/i }));

    await waitFor(() => {
      expect(mockDeleteTeamPosition).toHaveBeenCalledWith("church-1", "position-vocal");
    });
  });

  it("allows moving an already scheduled member into an empty slot", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );
    let resolveAssignment:
      | ((value: UpdateTeamScheduleAssignmentResponse) => void)
      | undefined;
    mockUpdateTeamScheduleAssignment.mockImplementation(
      () =>
        new Promise<UpdateTeamScheduleAssignmentResponse>((resolve) => {
          resolveAssignment = resolve;
        }),
    );

    renderTeams();
    await openVocalSlot(user);
    await waitFor(() => expect(mockGetNotificationIntents).toHaveBeenCalledTimes(1));

    expect(await screen.findByRole("button", { name: /Assign Morgan/i })).toBeEnabled();
    expect(
      screen.queryByRole("group", { name: /^Recommended$/i }),
    ).not.toBeInTheDocument();
    const averyOption = await screen.findByRole("option", {
      name: /Avery.*Will move from Keys/i,
    });
    expect(averyOption).not.toBeDisabled();

    await user.click(averyOption);
    await user.click(await screen.findByRole("button", { name: /Move anyway/i }));
    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledWith(
        "church-1",
        "schedule-july",
        {
          serviceId: sundayOccurrenceId,
          positionSlotKey: "position-vocal::0",
          memberId: "member-avery",
          serviceDate: "2026-07-05",
          sourceServiceId: sundayOccurrenceId,
          sourcePositionSlotKey: "position-keys::0",
        },
      );
    });
    resolveAssignment?.({
      success: true,
      schedule: {
        ...scheduleBootstrap.schedules[0],
        assignments: {
          [sundayOccurrenceId]: {
            "position-vocal::0": { primaryMemberId: "member-avery" },
          },
        },
      },
    });
    expect(
      await screen.findByRole("button", { name: /Sunday Vocal, Avery/i }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /Sunday Keys, Unassigned/i }),
    ).toBeInTheDocument();
  });

  it("keeps the latest member choice visible while assignment saves are pending", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [{ ...scheduleBootstrap.schedules[0], assignments: {} }],
      members: scheduleBootstrap.members.map((member) => ({
        ...member,
        blockoutDates: [],
      })),
    }));
    let resolveFirst!: (value: UpdateTeamScheduleAssignmentResponse) => void;
    let resolveSecond!: (value: UpdateTeamScheduleAssignmentResponse) => void;
    mockUpdateTeamScheduleAssignment
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));

    renderTeams();
    await openVocalSlot(user);
    await user.click(await screen.findByRole("button", { name: /Assign Avery/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: /Sunday Vocal, Avery/i })).toBeInTheDocument();

    await openVocalSlot(user, /Sunday Vocal, Avery/i);
    const morganOption = await screen.findByRole("option", { name: /Morgan/i });
    await user.click(morganOption);
    expect(await screen.findByRole("button", { name: /Sunday Vocal, Morgan/i })).toBeInTheDocument();
    expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst({
        success: true,
        schedule: {
          ...scheduleBootstrap.schedules[0],
          assignments: { [sundayOccurrenceId]: { "position-vocal::0": { primaryMemberId: "member-avery" } } },
        },
      });
    });
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: /Sunday Vocal, Morgan/i })).toBeInTheDocument();
    await act(async () => {
      resolveSecond({
        success: true,
        schedule: {
          ...scheduleBootstrap.schedules[0],
          assignments: { [sundayOccurrenceId]: { "position-vocal::0": { primaryMemberId: "member-morgan" } } },
        },
      });
    });
    expect(await screen.findByRole("button", { name: /Sunday Vocal, Morgan/i })).toBeInTheDocument();
  });

  it("keeps two independent slot edits visible through delayed assignment responses", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [{ ...scheduleBootstrap.schedules[0], assignments: {} }],
      members: scheduleBootstrap.members.map((member) => ({ ...member, blockoutDates: [] })),
    }));
    let resolveFirst!: (value: UpdateTeamScheduleAssignmentResponse) => void;
    let resolveSecond!: (value: UpdateTeamScheduleAssignmentResponse) => void;
    mockUpdateTeamScheduleAssignment
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));

    renderTeams();
    await openVocalSlot(user);
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: /Sunday Vocal, Morgan/i })).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: /Sunday Keys, Unassigned/i }));
    await user.click(await screen.findByRole("button", { name: /Assign Avery/i }));
    expect(await screen.findByRole("button", { name: /Sunday Keys, Avery/i })).toBeInTheDocument();
    expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst({
        success: true,
        schedule: {
          ...scheduleBootstrap.schedules[0],
          assignments: { [sundayOccurrenceId]: { "position-vocal::0": { primaryMemberId: "member-morgan" } } },
        },
      });
    });
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: /Sunday Vocal, Morgan/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sunday Keys, Avery/i })).toBeInTheDocument();
    await act(async () => {
      resolveSecond({
        success: true,
        schedule: {
          ...scheduleBootstrap.schedules[0],
          assignments: { [sundayOccurrenceId]: {
            "position-vocal::0": { primaryMemberId: "member-morgan" },
            "position-keys::0": { primaryMemberId: "member-avery" },
          } },
        },
      });
    });
    expect(await screen.findByRole("button", { name: /Sunday Vocal, Morgan/i })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Sunday Keys, Avery/i })).toBeInTheDocument();
  });

  it("keeps a failed assignment visible and retries only that edit", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [{ ...scheduleBootstrap.schedules[0], assignments: {} }],
      members: scheduleBootstrap.members.map((member) => ({ ...member, blockoutDates: [] })),
    }));
    const savedSchedule = {
      ...scheduleBootstrap.schedules[0],
      assignments: { [sundayOccurrenceId]: { "position-vocal::0": { primaryMemberId: "member-morgan" } } },
    };
    mockUpdateTeamScheduleAssignment
      .mockRejectedValueOnce(new Error("Network unavailable"))
      .mockResolvedValueOnce({ success: true, schedule: savedSchedule });

    renderTeams();
    await openVocalSlot(user);
    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));
    expect(await screen.findByRole("button", { name: /Sunday Vocal, Morgan/i })).toBeInTheDocument();
    expect(await screen.findByText(/Your choice is still here/i)).toBeInTheDocument();
    expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Retry save/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: /Sunday Vocal, Morgan/i })).toBeInTheDocument();
  });

  it("keeps an undo entry after conflict cancellation and retries the whole move atomically", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse(scheduleBootstrap));
    mockUpdateTeamScheduleAssignment.mockResolvedValue({
      success: true,
      schedule: {
        ...scheduleBootstrap.schedules[0],
        assignments: { [sundayOccurrenceId]: { "position-vocal::0": { primaryMemberId: "member-avery" } } },
      },
    } satisfies UpdateTeamScheduleAssignmentResponse);
    mockUpdateTeamScheduleAssignmentsBatch.mockRejectedValueOnce(
      Object.assign(new Error("Schedule conflict"), {
        status: 409,
        details: {
          conflictFingerprint: "undo-conflict-v1",
          occurrenceConflicts: [{
            memberId: "member-avery",
            scheduleId: "other-schedule",
            scheduleName: "Production",
            teamId: "team-production",
            occurrenceId: sundayOccurrenceId,
            conflictingOccurrenceId: sundayOccurrenceId,
            cellKeys: ["position-camera::0"],
          }],
        },
      }),
    );

    renderTeams();
    await openVocalSlot(user);
    await user.click(await screen.findByRole("option", { name: /Avery.*Will move from Keys/i }));
    await user.click(await screen.findByRole("button", { name: /Move anyway/i }));
    await user.click(await screen.findByRole("button", { name: /Undo move Avery/i }));

    expect(await screen.findByRole("heading", { name: /Schedule conflict/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Cancel$/i }));
    expect(await screen.findByRole("button", { name: /Sunday Vocal, Avery/i })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Sunday Keys, Unassigned/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Undo move Avery/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenCalledTimes(2));
    expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenLastCalledWith(
      "church-1",
      "schedule-july",
      expect.objectContaining({ skipChangedCells: true }),
    );
  });

  it("retries a conflicting undo once with the server fingerprint", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse(scheduleBootstrap));
    mockUpdateTeamScheduleAssignment.mockResolvedValue({
      success: true,
      schedule: {
        ...scheduleBootstrap.schedules[0],
        assignments: { [sundayOccurrenceId]: { "position-vocal::0": { primaryMemberId: "member-avery" } } },
      },
    } satisfies UpdateTeamScheduleAssignmentResponse);
    mockUpdateTeamScheduleAssignmentsBatch.mockRejectedValueOnce(
      Object.assign(new Error("Schedule conflict"), {
        status: 409,
        details: {
          conflictFingerprint: "undo-confirmed-v1",
          occurrenceConflicts: [{
            memberId: "member-avery",
            scheduleId: "other-schedule",
            scheduleName: "Production",
            teamId: "team-production",
            occurrenceId: sundayOccurrenceId,
            conflictingOccurrenceId: sundayOccurrenceId,
            cellKeys: ["position-camera::0"],
          }],
        },
      }),
    );

    renderTeams();
    await openVocalSlot(user);
    await user.click(await screen.findByRole("option", { name: /Avery/i }));
    await user.click(await screen.findByRole("button", { name: /Move anyway/i }));
    await user.click(await screen.findByRole("button", { name: /Undo move Avery/i }));
    await user.click(await screen.findByRole("button", { name: /Schedule anyway/i }));

    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenCalledTimes(2));
    expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenLastCalledWith(
      "church-1",
      "schedule-july",
      expect.objectContaining({
        skipChangedCells: true,
        confirmedOccurrenceConflictFingerprint: "undo-confirmed-v1",
      }),
    );
    expect(screen.queryByRole("heading", { name: /Schedule conflict/i })).not.toBeInTheDocument();
  });

  it("retries a conflicting redo atomically with the server fingerprint", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse(scheduleBootstrap));
    mockUpdateTeamScheduleAssignment.mockResolvedValue({
      success: true,
      schedule: {
        ...scheduleBootstrap.schedules[0],
        assignments: { [sundayOccurrenceId]: { "position-vocal::0": { primaryMemberId: "member-avery" } } },
      },
    } satisfies UpdateTeamScheduleAssignmentResponse);
    mockUpdateTeamScheduleAssignmentsBatch.mockImplementationOnce(async (_churchId, _scheduleId, body) => ({
      success: true,
      schedule: {
        ...scheduleBootstrap.schedules[0],
        assignments: Object.fromEntries(body.changes.reduce((rows, change) => {
          const row = rows.get(change.serviceId) || {};
          if (change.assignment) row[change.positionSlotKey] = change.assignment;
          else delete row[change.positionSlotKey];
          rows.set(change.serviceId, row);
          return rows;
        }, new Map<string, Record<string, unknown>>())) as TeamSchedule["assignments"],
      },
      accepted: body.changes.map(({ serviceId, positionSlotKey }) => ({ serviceId, positionSlotKey })),
      skipped: [],
    }));
    mockUpdateTeamScheduleAssignmentsBatch.mockRejectedValueOnce(
      Object.assign(new Error("Schedule conflict"), {
        status: 409,
        details: {
          conflictFingerprint: "redo-confirmed-v1",
          occurrenceConflicts: [{
            memberId: "member-avery",
            scheduleId: "other-schedule",
            scheduleName: "Production",
            teamId: "team-production",
            occurrenceId: sundayOccurrenceId,
            conflictingOccurrenceId: sundayOccurrenceId,
            cellKeys: ["position-camera::0"],
          }],
        },
      }),
    );

    renderTeams();
    await openVocalSlot(user);
    await user.click(await screen.findByRole("option", { name: /Avery.*Will move from Keys/i }));
    await user.click(await screen.findByRole("button", { name: /Move anyway/i }));
    await user.click(await screen.findByRole("button", { name: /Undo move Avery/i }));
    await user.click(await screen.findByRole("button", { name: /Redo move Avery/i }));

    expect(await screen.findByRole("heading", { name: /Schedule conflict/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Schedule anyway/i }));

    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenCalledTimes(3));
    expect(mockUpdateTeamScheduleAssignmentsBatch).toHaveBeenLastCalledWith(
      "church-1",
      "schedule-july",
      expect.objectContaining({
        skipChangedCells: true,
        confirmedOccurrenceConflictFingerprint: "redo-confirmed-v1",
        changes: expect.arrayContaining([
          expect.objectContaining({ serviceId: sundayOccurrenceId, positionSlotKey: "position-vocal::0" }),
          expect.objectContaining({ serviceId: sundayOccurrenceId, positionSlotKey: "position-keys::0" }),
        ]),
      }),
    );
    expect(screen.queryByRole("heading", { name: /Schedule conflict/i })).not.toBeInTheDocument();
  });

  it("confirms before scheduling a member with a blocked-out date", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );
    mockUpdateTeamScheduleAssignment.mockResolvedValue({
      success: true,
      schedule: {
        ...scheduleBootstrap.schedules[0],
        assignments: {
          [sundayOccurrenceId]: {
            "position-vocal::0": { primaryMemberId: "member-morgan" },
            "position-keys::0": { primaryMemberId: "member-avery" },
          },
        },
      },
    });

    renderTeams();
    await openVocalSlot(user);

    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));

    expect(
      await screen.findByRole("heading", { name: /Blocked-out date/i }),
    ).toBeInTheDocument();
    expect(mockUpdateTeamScheduleAssignment).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Schedule anyway/i }));

    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledWith(
        "church-1",
        "schedule-july",
        {
          serviceId: sundayOccurrenceId,
          positionSlotKey: "position-vocal::0",
          memberId: "member-morgan",
          serviceDate: "2026-07-05",
          allowBlockout: true,
        },
      );
    });
    expect(mockGetNotificationIntents).toHaveBeenCalledTimes(1);
  });

  it("does not focus the assignment search when opening a schedule cell", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );

    renderTeams();
    const vocalCombo = await openVocalSlot(user);

    expect(vocalCombo).not.toHaveFocus();
  });

  it("shows other eligible members when opening an occupied slot", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        members: [
          ...scheduleBootstrap.members,
          {
            memberId: "member-jordan",
            churchId: "church-1",
            firstName: "Jordan",
            lastName: "Ray",
            positionIds: ["position-vocal"],
            blockoutDates: [],
            notes: "",
          },
        ],
        teams: [
          {
            ...scheduleBootstrap.teams[0],
            memberIds: [
              ...scheduleBootstrap.teams[0].memberIds,
              "member-jordan",
            ],
          },
        ],
        schedules: [
          {
            ...scheduleBootstrap.schedules[0],
            assignments: {
              [sundayOccurrenceId]: {
                "position-vocal::0": { primaryMemberId: "member-avery" },
              },
            },
          },
        ],
      }),
    );

    renderTeams();
    // Open the occupied slot without clearing the input: the other eligible
    // member must still appear (the query must not be pre-filled with the
    // current assignee's name, which would hide everyone else).
    await openVocalSlot(user, /Sunday Vocal, Avery/i);

    expect(
      await screen.findByRole("option", { name: /^Jordan$/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Clear assignment/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("Recommended")).toBeInTheDocument();
  });

  it("does not recommend members who can only be assigned as shadows", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        members: [
          ...scheduleBootstrap.members,
          {
            memberId: "member-jordan",
            churchId: "church-1",
            firstName: "Jordan",
            lastName: "Ray",
            positionIds: ["position-vocal"],
            blockoutDates: [],
            notes: "",
          },
          {
            memberId: "member-casey",
            churchId: "church-1",
            firstName: "Casey",
            lastName: "Poe",
            positionIds: ["position-keys"],
            blockoutDates: [],
            notes: "",
          },
        ],
        teams: [
          {
            ...scheduleBootstrap.teams[0],
            memberIds: [
              ...scheduleBootstrap.teams[0].memberIds,
              "member-jordan",
              "member-casey",
            ],
          },
        ],
        schedules: [
          {
            ...scheduleBootstrap.schedules[0],
            assignments: {
              [sundayOccurrenceId]: {
                "position-vocal::0": { primaryMemberId: "member-avery" },
              },
            },
          },
        ],
      }),
    );

    renderTeams();
    // More options keeps shadow-only candidates in the list (Find a sub would
    // hide them). Recommendations still exclude anyone who cannot take the seat.
    await openVocalSlot(user, /Sunday Vocal, Avery/i, "More options");

    const recommendedGroup = await screen.findByRole("group", {
      name: /^Recommended$/i,
    });
    expect(
      within(recommendedGroup).getByRole("option", { name: /^Jordan$/i }),
    ).toBeInTheDocument();
    expect(
      within(recommendedGroup).queryByRole("option", { name: /^Casey$/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /^Casey$/i })).toBeInTheDocument();
  });

  it("applies a recommended swap from the assignment popover", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        members: [
          ...scheduleBootstrap.members,
          {
            memberId: "member-jordan",
            churchId: "church-1",
            firstName: "Jordan",
            lastName: "Ray",
            positionIds: ["position-vocal", "position-keys"],
            blockoutDates: [],
            notes: "",
          },
        ],
        teams: [
          {
            ...scheduleBootstrap.teams[0],
            memberIds: [
              ...scheduleBootstrap.teams[0].memberIds,
              "member-jordan",
            ],
          },
        ],
        schedules: [
          {
            ...scheduleBootstrap.schedules[0],
            assignments: {
              [sundayOccurrenceId]: {
                "position-vocal::0": { primaryMemberId: "member-avery" },
                "position-keys::0": { primaryMemberId: "member-jordan" },
              },
            },
          },
        ],
      }),
    );
    mockUpdateTeamScheduleAssignmentSwap
      .mockRejectedValueOnce(
        Object.assign(new Error("Schedule conflict"), {
          status: 409,
          details: {
            conflictFingerprint: "swap-conflict-v1",
            occurrenceConflicts: [{
              memberId: "member-jordan",
              scheduleId: "other-schedule",
              scheduleName: "Production July",
              teamId: "team-production",
              occurrenceId: sundayOccurrenceId,
              conflictingOccurrenceId: sundayOccurrenceId,
              cellKeys: ["position-camera::0"],
            }],
          },
        }),
      )
      .mockResolvedValueOnce({
        success: true,
        schedule: {
          ...scheduleBootstrap.schedules[0],
          assignments: {
            [sundayOccurrenceId]: {
              "position-vocal::0": { primaryMemberId: "member-jordan" },
              "position-keys::0": { primaryMemberId: "member-avery" },
            },
          },
        },
      } satisfies UpdateTeamScheduleAssignmentSwapResponse);

    renderTeams();
    await openVocalSlot(user, /Sunday Vocal, Avery/i);

    expect(await screen.findByText("Possible swaps")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /Move Avery to Keys.*Assign Jordan here/i }),
    );

    expect(await screen.findByText("Recommended swap")).toBeInTheDocument();
    const [moveStep, assignStep] = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(moveStep).toHaveTextContent(/Move Avery from Vocal to Keys/i);
    expect(assignStep).toHaveTextContent(/Assign Jordan to Vocal/i);
    await user.click(screen.getByRole("button", { name: /Apply swap/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentSwap).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("heading", { name: /Schedule conflict/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Move anyway/i }));

    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignmentSwap).toHaveBeenCalledTimes(2);
    });
    expect(mockUpdateTeamScheduleAssignmentSwap).toHaveBeenCalledWith(
      "church-1",
      "schedule-july",
      {
        serviceId: sundayOccurrenceId,
        targetPositionSlotKey: "position-vocal::0",
        sourcePositionSlotKey: "position-keys::0",
        currentMemberId: "member-avery",
        candidateMemberId: "member-jordan",
        serviceDate: "2026-07-05",
        confirmedOccurrenceConflictFingerprint: "swap-conflict-v1",
      },
    );
    expect(mockUpdateTeamScheduleAssignment).not.toHaveBeenCalled();
  });

  it("opens a readable service summary dialog from a schedule date", async () => {
    const user = userEvent.setup();
    window.matchMedia = makeMatchMedia(true);
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );

    renderTeams();
    await waitForScheduleGrid();
    await user.click(
      await screen.findByRole("button", {
        name: /View and copy assignments for Sunday/i,
      }),
    );

    const dialog = await screen.findByRole("dialog", { name: "Sunday" });
    expect(within(dialog).getByText("Keys:")).toBeInTheDocument();
    expect(within(dialog).getByText(/Avery/i)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Copy" })).toBeEnabled();
    expect(
      within(dialog).getByRole("button", { name: "Close modal" }),
    ).toBeInTheDocument();
  });

  it("omits members who are not eligible for the position from assignment suggestions", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        members: [
          ...scheduleBootstrap.members,
          {
            memberId: "member-jordan",
            churchId: "church-1",
            firstName: "Jordan",
            lastName: "Ray",
            positionIds: ["position-keys"],
            blockoutDates: [],
            notes: "",
          },
        ],
        teams: [
          {
            ...scheduleBootstrap.teams[0],
            memberIds: [
              ...scheduleBootstrap.teams[0].memberIds,
              "member-jordan",
            ],
          },
        ],
      }),
    );

    renderTeams();
    await openVocalSlot(user);

    expect(screen.queryByRole("option", { name: /Jordan/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Jordan/i)).not.toBeInTheDocument();
  });

  it("loads the saved schedule name when editing a schedule", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(screen.getByRole("menuitem", { name: /Edit schedule/i }));

    expect(screen.getByRole("textbox", { name: /^Name:?$/i })).toHaveValue("July");
  });

  it("carries assignments into a nonconflicting period when copying", async () => {
    const user = userEvent.setup();
    const weeklySundayService = {
      ...mockSharedServices[0],
      serviceId: "service-sunday",
      reccurence: "weekly",
      dayOfWeek: 0,
      time: "10:00",
    };
    mockState = {
      undoable: { present: { serviceTimes: { list: [weeklySundayService] } } },
    };
    // A weekly service gives the copy a later occurrence while leaving the
    // source occurrence owned by its original schedule.
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        services: [
          {
            ...weeklySundayService,
            churchId: "church-1",
          } as TeamService,
        ],
      }),
    );
    mockCreateTeamSchedule.mockResolvedValue({
      success: true,
      schedule: { ...scheduleBootstrap.schedules[0], scheduleId: "schedule-copy" },
    } satisfies CreateTeamScheduleResponse);

    renderTeams();
    await waitForScheduleGrid();

    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(screen.getByRole("menuitem", { name: /Copy schedule/i }));

    // The copy seeds a "create" form that must already hold the copied data.
    expect(
      await screen.findByRole("textbox", { name: /^Name:?$/i }),
    ).toHaveValue("Copy of July");

    const selectDate = async (label: "Start date" | "End date", dayName: string) => {
      await user.click(screen.getByRole("textbox", { name: label }));
      const calendar = screen.getByRole("dialog");
      await user.selectOptions(within(calendar).getByRole("combobox", { name: "Choose the Month" }), "7");
      await user.selectOptions(within(calendar).getByRole("combobox", { name: "Choose the Year" }), "2026");
      await user.click(within(calendar).getByRole("button", { name: dayName }));
    };
    await selectDate("Start date", "Saturday, August 1st, 2026");
    await selectDate("End date", "Monday, August 31st, 2026");
    expect(screen.getByRole("textbox", { name: "Start date" })).toHaveValue("08/01/2026");
    expect(screen.getByRole("textbox", { name: "End date" })).toHaveValue("08/31/2026");
    expect(screen.getByRole("button", { name: /Create schedule/i })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: /Create schedule/i }));

    await waitFor(() => {
      expect(mockCreateTeamSchedule).toHaveBeenCalled();
    });
    const payload = mockCreateTeamSchedule.mock.calls[0][1] as TeamSchedulePayload;
    expect(payload.startDate).toBe("2026-08-01");
    expect(payload.endDate).toBe("2026-08-31");
    expect(screen.queryByRole("dialog", { name: /Schedule conflict/i })).not.toBeInTheDocument();
    // The copy remaps assignments onto August's generated occurrence, so assert
    // on the carried-over content rather than a timezone-dependent key.
    expect(Object.values(payload.assignments || {})).toEqual([
      { "position-keys::0": { primaryMemberId: "member-avery" } },
    ]);
  });

  it.each([320, 375, 390, 768, 1023])("integrates Teams and Services mobile navigation at %ipx", async (width) => {
    window.matchMedia = makeViewportMatchMedia(width);
    mockListServicePlans.mockResolvedValue({ success: true, servicePlans: [] });

    renderTeams("/teams-and-services/services");

    const toolbar = await screen.findByTestId("app-toolbar");
    const appHeader = screen.getByTestId("workspace-header-region");
    const tabs = screen.getByRole("navigation", { name: "Services pages" });
    const bottomNavigation = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(bottomNavigation).getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Home",
      "Services",
      "Scheduling",
      "Teams",
    ]);
    expect(within(bottomNavigation).getByRole("link", { name: "Services" })).toHaveAttribute("aria-current", "page");
    expect(within(bottomNavigation).queryByRole("link", { name: "Plans" })).not.toBeInTheDocument();
    expect(within(bottomNavigation).queryByRole("link", { name: "My Schedule" })).not.toBeInTheDocument();
    await screen.findByTestId("service-plan-filter-controls");
    await screen.findByTestId("service-plan-results-header");

    expect(toolbar.className).toContain("h-[calc(48px+var(--app-safe-area-top))]");
    expect(toolbar.className).toContain("min-h-[calc(48px+var(--app-safe-area-top))]");
    expect(appHeader.className).toContain("contents");
    expect(appHeader.className).not.toContain("transition-[grid-template-rows]");
    expect(tabs.className).toContain("lg:hidden");
    expect(bottomNavigation.className).toContain("fixed");
    expect(bottomNavigation.className).toContain("lg:hidden");
    const filterControls = screen.getByTestId("service-plan-filter-controls");
    expect(filterControls.className).toContain("max-lg:grid-cols-2");
    expect(filterControls.className).toContain("lg:grid-cols-[minmax(12rem,14rem)_minmax(0,1fr)]");
    expect(screen.getByTestId("service-plan-results-header").className).toContain("lg:flex");
    expect(window.matchMedia("(min-width: 1024px)").matches).toBe(false);
  });

  it("moves between contextual groups and returns Home to global navigation", async () => {
    const user = userEvent.setup();
    mockListServicePlans.mockResolvedValue({ success: true, servicePlans: [] });
    renderTeams("/teams-and-services/services");
    await screen.findByTestId("service-plan-results-header");

    const bottomNavigation = () => screen.getByRole("navigation", { name: "Primary navigation" });
    await user.click(within(bottomNavigation()).getByRole("link", { name: "Scheduling" }));
    expect(await screen.findByRole("heading", { name: "Schedules" })).toBeInTheDocument();
    expect(within(bottomNavigation()).getByRole("link", { name: "Scheduling" })).toHaveAttribute("aria-current", "page");

    await user.click(within(bottomNavigation()).getByRole("link", { name: "Teams" }));
    expect(await screen.findByTestId("teams-create-panel-list")).toBeInTheDocument();
    await user.click(within(bottomNavigation()).getByRole("link", { name: "Services" }));
    expect(await screen.findByTestId("service-plan-results-header")).toBeInTheDocument();

    await user.click(within(bottomNavigation()).getByRole("link", { name: "Home" }));
    expect(await screen.findByTestId("home-route")).toBeInTheDocument();
    const globalNavigation = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(globalNavigation).getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Home",
        "Services",
      "Songs",
      "My Schedule",
      "More",
    ]);
  });

  it("loads Teams in view-only mode without schedule edit actions", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );

    renderTeams("/teams-and-services", {
      role: "member",
      permissions: { teams: "view" },
      canViewTeams: true,
      canEditTeams: false,
      canEditTeam: jest.fn(() => false),
    });
    await waitForScheduleGrid();

    expect(
      screen.queryByRole("button", { name: /Create schedule/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /More schedule actions/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    expect(screen.getByRole("menuitem", { name: "Schedule history" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Create schedule" })).not.toBeInTheDocument();
  });

  it("lets a membership-only reader view safe Teams sections without edit or Services navigation", async () => {
    mockGetTeamsBootstrap.mockResolvedValue({
      ...asTeamsBootstrapResponse(scheduleBootstrap),
      editableMemberIds: [],
    });
    renderTeams("/teams-and-services/forms", {
      access: "member",
      role: "member",
      permissions: { teams: "none", services: "none", teamScopes: {} },
      canViewTeams: false,
      canEditTeams: false,
      canEditTeam: jest.fn(() => false),
      canViewTeam: jest.fn(() => false),
      canViewServices: false,
      hasBroadTeamsReadAccess: false,
      canUseTeamsLiveSync: false,
    });
    await waitForScheduleGrid();

    expect(sectionNavigation().getByRole("link", { name: "Members" })).toBeInTheDocument();
    expect(sectionNavigation().getByRole("link", { name: "Positions" })).toBeInTheDocument();
    expect(sectionNavigation().getByRole("link", { name: "Teams" })).toBeInTheDocument();
    expect(sectionNavigation().getByRole("link", { name: "Team roles" })).toBeInTheDocument();
    expect(sectionNavigation().getByRole("link", { name: "Qualifications" })).toBeInTheDocument();
    expect(sectionNavigation().queryByRole("link", { name: "Forms" })).not.toBeInTheDocument();
    expect(sectionNavigation().queryByRole("link", { name: "Messages" })).not.toBeInTheDocument();
    expect(sectionNavigation().queryByRole("link", { name: "Services" })).not.toBeInTheDocument();
    expect(sectionNavigation().queryByRole("link", { name: "Templates" })).not.toBeInTheDocument();
    const contextualNavigation = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(contextualNavigation).getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Home",
      "Scheduling",
      "Teams",
    ]);
    expect(screen.queryByRole("button", { name: /Create schedule/i })).not.toBeInTheDocument();

    await screen.findByRole("button", { name: /More schedule actions/i });
    await userEvent.setup().click(screen.getByRole("button", { name: /More schedule actions/i }));
    expect(screen.queryByRole("menuitem", { name: /Create schedule/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Send schedule/i })).not.toBeInTheDocument();
  });

  it("shows only Home and Services for a service-only account", async () => {
    mockGetTeamsBootstrap.mockRejectedValueOnce(
      Object.assign(new Error("Forbidden"), { status: 403 }),
    );
    mockListServicePlans.mockResolvedValue({ success: true, servicePlans: [] });
    renderTeams("/teams-and-services/services", {
      role: "member",
      permissions: { teams: "none", services: "view", teamScopes: {} },
      canViewTeams: false,
      canEditTeams: false,
      canEditTeam: jest.fn(() => false),
      canViewTeam: jest.fn(() => false),
      canViewServices: true,
      hasBroadTeamsReadAccess: false,
      canUseTeamsLiveSync: false,
    });

    await screen.findByTestId("service-plan-results-header");
    const contextualNavigation = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(contextualNavigation).getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Home",
      "Services",
    ]);
    expect(within(contextualNavigation).getByRole("link", { name: "Services" })).toHaveAttribute("aria-current", "page");
  });

  it.each([
    "forms",
    "messages",
    "services",
    "templates",
    "microphones",
    "service-setup",
  ])("redirects a membership-only deep link to %s", async (section) => {
    renderTeams(`/teams-and-services/${section}`, {
      access: "member",
      role: "member",
      permissions: { teams: "none", services: "none", teamScopes: {} },
      canViewTeams: false,
      canEditTeams: false,
      canEditTeam: jest.fn(() => false),
      canViewTeam: jest.fn(() => false),
      canViewServices: false,
      hasBroadTeamsReadAccess: false,
      canUseTeamsLiveSync: false,
    });

    expect(await screen.findByRole("heading", { name: "Schedules" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("teams-location")).toHaveTextContent(
        "/teams-and-services/schedules",
      ),
    );
  });

  it("ignores a persisted Forms route for a membership-only reader", async () => {
    window.localStorage.setItem(
      "worshipSync:teamsAndServices:lastRoute",
      "/teams-and-services/forms",
    );
    renderTeams("/teams-and-services", {
      access: "member",
      role: "member",
      permissions: { teams: "none", services: "none", teamScopes: {} },
      canViewTeams: false,
      canEditTeams: false,
      canEditTeam: jest.fn(() => false),
      canViewTeam: jest.fn(() => false),
      canViewServices: false,
      hasBroadTeamsReadAccess: false,
      canUseTeamsLiveSync: false,
    });

    await waitForTeamsBootstrap();
    await waitFor(() =>
      expect(screen.getByTestId("teams-location")).toHaveTextContent(
        "/teams-and-services/schedules",
      ),
    );
    expect(sectionNavigation().queryByRole("link", { name: "Forms" })).not.toBeInTheDocument();
  });

  it.each(["member", "full"] as const)(
    "shows a no-team-access state for a %s human after the authoritative bootstrap 403",
    async (access) => {
      mockGetTeamsBootstrap.mockRejectedValueOnce(
        Object.assign(new Error("Forbidden"), { status: 403 }),
      );
      renderTeams("/teams-and-services", {
        access,
        role: access === "member" ? "member" : "volunteer",
        permissions: { teams: "none", services: "none", teamScopes: {} },
        canViewTeams: false,
        canEditTeams: false,
        canEditTeam: jest.fn(() => false),
        canViewTeam: jest.fn(() => false),
        canViewServices: false,
        hasBroadTeamsReadAccess: false,
        canUseTeamsLiveSync: false,
      });

      expect(
        await screen.findByRole("heading", { name: "No team access" }),
      ).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute(
        "href",
        "/home",
      );
      expect(
        screen.queryByRole("link", { name: "Schedules" }),
      ).not.toBeInTheDocument();
      expect(mockGetTeamsBootstrap).toHaveBeenCalledTimes(1);
    },
  );

  it("starts the Members drawer closed when mobile navigation opens Schedules", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );
    window.matchMedia = makeMatchMedia(true);

    renderTeams("/teams-and-services/members");
    await screen.findAllByRole("button", { name: /Create member/i });
    await user.click(screen.getByRole("button", { name: /Open menu/i }));
    const mobileMenu = screen.getByRole("dialog", { name: "Menu" });
    await user.click(within(mobileMenu).getByRole("link", { name: "Schedules" }));
    await waitForTeamsBootstrap();
    await waitForScheduleGrid();

    expect(screen.getByRole("button", { name: "Members" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByRole("dialog", { name: "Members" })).not.toBeInTheDocument();
  });

  it("does not animate a Members drawer restored open during initial mounting", async () => {
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );
    window.matchMedia = makeMatchMedia(true);
    renderTeams({
      pathname: "/teams-and-services/schedules",
      state: buildTeamsRestoreNavigationState({
        kind: "schedule",
        scheduleId: "schedule-july",
        membersPanelOpen: true,
      }),
    });

    const membersDrawer = await screen.findByRole("dialog", { name: "Members" });
    expect(membersDrawer).not.toHaveClass("data-[state=open]:animate-in");
    expect(membersDrawer).not.toHaveClass("data-[state=open]:slide-in-from-right");
  });

  it("preserves the Members choice across workspace resizing and animates deliberate opens", async () => {
    const user = userEvent.setup();
    const resizeWorkspace = installScheduleResizeObserver();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );

    renderTeams();
    await waitForScheduleGrid();
    act(() => resizeWorkspace(1300));
    const inlinePanel = screen.getByRole("complementary", { name: "Members" });
    const hideMembers = within(inlinePanel).getByRole("button", { name: "Hide members" });
    expect(hideMembers).toHaveAttribute("aria-expanded", "true");

    await user.click(hideMembers);
    expect(within(inlinePanel).getByRole("button", { name: "Show members" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    act(() => resizeWorkspace(900));
    expect(screen.getByRole("button", { name: "Members" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    act(() => resizeWorkspace(1300));
    expect(within(screen.getByRole("complementary", { name: "Members" })).getByRole(
      "button",
      { name: "Show members" },
    )).toHaveAttribute("aria-expanded", "false");

    await user.click(within(screen.getByRole("complementary", { name: "Members" })).getByRole(
      "button",
      { name: "Show members" },
    ));
    act(() => resizeWorkspace(900));
    const membersDrawer = await screen.findByRole("dialog", { name: "Members" });
    expect(membersDrawer).toHaveClass("data-[state=open]:animate-in");
    expect(screen.getByRole("button", { name: "Members", hidden: true })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("keeps Messages in schedule overflow and opens Members beside the workspace on narrow layouts", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );
    window.matchMedia = makeMatchMedia(true);

    renderTeams();
    await waitForScheduleGrid();

    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    expect(screen.getByRole("menuitem", { name: "Create schedule" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Schedule history" }));
    await user.click(await screen.findByRole("button", { name: /July/i }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "All schedules" })).not.toBeInTheDocument());
    await waitForScheduleGrid();

    await screen.findByRole("button", { name: /Sunday Vocal/i });
    expect(screen.queryByRole("heading", { name: "Schedule messages" })).not.toBeInTheDocument();
    const identity = screen.getByRole("group", { name: "Team schedule identity" });
    const controls = screen.getByRole("group", { name: "Schedule actions" });
    expect(within(identity).getByRole("heading", { name: "Team schedule" })).toBeInTheDocument();
    expect(screen.getByText("Main Team")).toBeInTheDocument();
    expect(within(identity).queryByRole("button", { name: "Members" })).not.toBeInTheDocument();
    expect(within(controls).getByRole("button", { name: "Members" })).toHaveAttribute("aria-expanded", "false");
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(screen.getByRole("menuitem", { name: /Messages/i }));
    expect(await screen.findByText("No assignment messages for this schedule.")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Schedule messages" })).toHaveClass(
      "data-[state=open]:animate-in",
    );
    expect(screen.getByRole("button", { name: /Sunday Vocal/i, hidden: true })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("No assignment messages for this schedule.")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /More schedule actions/i })).toHaveFocus();
    expect(screen.getByRole("button", { name: /Sunday Vocal/i })).toBeInTheDocument();

    const membersToggle = within(controls).getByRole("button", { name: "Members" });
    expect(membersToggle).toHaveAttribute("aria-expanded", "false");
    await user.click(membersToggle);
    expect(membersToggle).toHaveAttribute("aria-expanded", "true");
    const membersDrawer = await screen.findByRole("dialog", { name: "Members" });
    expect(membersDrawer).toHaveClass("data-[state=open]:animate-in");
    expect(within(membersDrawer).getByPlaceholderText("Search members…")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Schedule messages" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sunday Vocal/i, hidden: true })).toBeInTheDocument();
    await user.type(within(membersDrawer).getByPlaceholderText("Search members…"), "Morgan");
    expect(within(membersDrawer).getByRole("button", { name: /Highlight Morgan on the grid/i })).toBeInTheDocument();
    expect(within(membersDrawer).queryByRole("button", { name: /Highlight Avery on the grid/i })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(membersToggle).toHaveAttribute("aria-expanded", "false");
    await user.click(membersToggle);
    const reopenedMembersDrawer = await screen.findByRole("dialog", { name: "Members" });
    expect(within(reopenedMembersDrawer).getByPlaceholderText("Search members…")).toHaveValue("Morgan");
  });

  it("uses only the inline panel arrow to toggle Members on wide layouts", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );

    renderTeams();
    await waitForScheduleGrid();

    const identity = screen.getByRole("group", { name: "Team schedule identity" });
    const controls = screen.getByRole("group", { name: "Schedule actions" });
    expect(within(identity).getByRole("heading", { name: "Team schedule" })).toBeInTheDocument();
    expect(screen.getByText("Main Team")).toBeInTheDocument();
    expect(within(identity).queryByRole("button", { name: "Members" })).not.toBeInTheDocument();
    expect(within(controls).queryByRole("button", { name: "Members" })).not.toBeInTheDocument();
    const inlinePanel = screen.getByRole("complementary", { name: "Members" });
    expect(inlinePanel).toBeInTheDocument();
    const panelArrow = within(inlinePanel).getByRole("button", { name: "Hide members" });
    expect(panelArrow).toHaveAttribute("aria-expanded", "true");

    await user.click(panelArrow);
    expect(panelArrow).toHaveAttribute("aria-expanded", "false");
    await user.click(within(inlinePanel).getByRole("button", { name: "Show members" }));
    expect(panelArrow).toHaveAttribute("aria-expanded", "true");
  });

  it("shows visible services, filled positions, open positions, and retains layout controls", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );

    renderTeams();
    await waitForScheduleGrid();

    expect(screen.getByText("Jul 1, 2026 – Jul 31, 2026")).toBeInTheDocument();
    const staffingSummary = screen.getByRole("status", { name: "Schedule staffing summary" });
    expect(staffingSummary).toHaveTextContent(/1\s*Service/);
    expect(staffingSummary).toHaveTextContent("1 / 2");
    expect(staffingSummary).toHaveTextContent("1Position open");
    expect(staffingSummary).toHaveTextContent("1 unassigned");
    expect(staffingSummary).toHaveTextContent("1 awaiting response");
    expect(screen.getByRole("progressbar", { name: "Staffing completion" })).toHaveAttribute("aria-valuemax", "2");
    expect(screen.getByRole("group", { name: "Schedule actions" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More schedule actions" }));
    expect(screen.getByRole("menuitem", { name: "Layout" })).toBeInTheDocument();
  });

  it("updates filled and open totals immediately when a volunteer is assigned or removed", async () => {
    const user = userEvent.setup();
    const schedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      assignments: {},
      occurrences: [{
        occurrenceId: sundayOccurrenceId,
        serviceId: "service-sunday",
        name: "Sunday",
        startsAt: "2026-07-05T10:00:00.000Z",
        positionRequirements: [
          { positionId: "position-vocal", count: 1 },
          { positionId: "position-keys", count: 1 },
        ],
      }],
    };
    mockState = { undoable: { present: { serviceTimes: { list: [{
      ...mockSharedServices[0],
      positionRequirements: [
        { positionId: "position-vocal", count: 1 },
        { positionId: "position-keys", count: 1 },
      ],
    }] } } } };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      members: scheduleBootstrap.members.map((member) => ({ ...member, blockoutDates: [] })),
      schedules: [schedule],
    }));
    mockEnsureTeamScheduleForPeriod.mockResolvedValue({
      success: true,
      created: false,
      updated: false,
      schedule,
    });

    let resolveAssignment: ((value: UpdateTeamScheduleAssignmentResponse) => void) | null = null;
    let responseSchedule = schedule;
    mockUpdateTeamScheduleAssignment.mockImplementation((_churchId, scheduleId, body) => new Promise((resolve) => {
      const assignments = { ...(responseSchedule.assignments || {}) };
      const row = { ...(assignments[body.serviceId] || {}) };
      if (body.memberId) row[body.positionSlotKey] = { primaryMemberId: body.memberId };
      else delete row[body.positionSlotKey];
      if (Object.keys(row).length) assignments[body.serviceId] = row;
      else delete assignments[body.serviceId];
      responseSchedule = { ...responseSchedule, scheduleId, assignments };
      resolveAssignment = resolve;
    }));

    renderTeams();
    await openVocalSlot(user, /Sunday Vocal, Unassigned/i);
    const staffingSummary = screen.getByRole("status", { name: "Schedule staffing summary" });
    expect(staffingSummary).toHaveTextContent("0 / 2");
    expect(staffingSummary).toHaveTextContent("2Positions open");

    await user.click(await screen.findByRole("button", { name: /Assign Morgan/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));
    expect(staffingSummary).toHaveTextContent("1 / 2");
    expect(staffingSummary).toHaveTextContent("1Position open");
    await act(async () => {
      resolveAssignment?.({ success: true, schedule: responseSchedule });
    });

    await openVocalSlot(user, /Sunday Vocal, Morgan/i, "More options");
    await user.click(screen.getByRole("button", { name: "Clear assignment" }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(2));
    expect(staffingSummary).toHaveTextContent("0 / 2");
    expect(staffingSummary).toHaveTextContent("2Positions open");
    await act(async () => {
      resolveAssignment?.({ success: true, schedule: responseSchedule });
    });
  });

  it("updates staffing totals from an incoming schedule SSE event", async () => {
    const user = userEvent.setup();
    const occurrence = {
      occurrenceId: sundayOccurrenceId,
      serviceId: "service-sunday",
      name: "Sunday",
      startsAt: "2026-07-05T10:00:00.000Z",
      positionRequirements: [
        { positionId: "position-vocal", count: 1 },
        { positionId: "position-keys", count: 1 },
      ],
    };
    const schedule: TeamSchedule = {
      ...scheduleBootstrap.schedules[0],
      assignments: {},
      occurrences: [occurrence],
    };
    mockState = { undoable: { present: { serviceTimes: { list: [{
      ...mockSharedServices[0],
      positionRequirements: occurrence.positionRequirements,
    }] } } } };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [schedule],
    }));
    renderTeams();
    await waitForScheduleGrid();
    const staffingSummary = screen.getByRole("status", { name: "Schedule staffing summary" });
    expect(staffingSummary).toHaveTextContent("0 / 2");
    await user.click(screen.getByRole("button", { name: "Assignment filter: All assignments" }));
    await user.click(await screen.findByRole("menuitem", { name: /Open positions/ }));
    const matchingCells = () => screen.getAllByRole("cell").filter(
      (cell) => cell.getAttribute("data-assignment-filter-match") === "true",
    );
    expect(matchingCells()).toHaveLength(2);
    let scheduleStream: (typeof mockTeamsSseConnections)[number] | undefined;
    await waitFor(() => {
      scheduleStream = mockTeamsSseConnections.find(({ path }) => path.endsWith("/teams/stream"));
      expect(scheduleStream).toBeDefined();
    });

    const declinedSchedule: TeamSchedule = {
      ...schedule,
      assignments: { [sundayOccurrenceId]: { "position-vocal::0": { primaryMemberId: "member-morgan" } } },
      responses: { [sundayOccurrenceId]: { "position-vocal::0": { memberId: "member-morgan", response: "declined" } } },
    };
    act(() => {
      scheduleStream?.handlers.onMessage(JSON.stringify({ type: "schedule-updated", schedule: declinedSchedule }));
    });

    expect(staffingSummary).toHaveTextContent("0 / 2");
    expect(staffingSummary).toHaveTextContent("2Positions open");
    await waitFor(() => expect(staffingSummary).toHaveTextContent("1 declined"));
    expect(matchingCells()).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Show 1 declined" }));
    expect(screen.getByRole("button", { name: "Assignment filter: Declined" })).toBeInTheDocument();
    expect(matchingCells()).toHaveLength(1);

    const acceptedSchedule: TeamSchedule = {
      ...declinedSchedule,
      responses: { [sundayOccurrenceId]: { "position-vocal::0": { memberId: "member-morgan", response: "accepted" } } },
    };
    act(() => {
      scheduleStream?.handlers.onMessage(JSON.stringify({ type: "schedule-updated", schedule: acceptedSchedule }));
    });

    await waitFor(() => expect(staffingSummary).toHaveTextContent("1 accepted"));
    expect(staffingSummary).toHaveTextContent("1 / 2");
    expect(matchingCells()).toHaveLength(0);
    expect(screen.getByText("No assignments match this filter. Select All assignments to clear it.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show 1 accepted" }));
    expect(screen.getByRole("button", { name: "Assignment filter: Accepted" })).toBeInTheDocument();
    expect(matchingCells()).toHaveLength(1);
  });

  it("publishes a Draft before opening send choices and keeps sending explicit", async () => {
    const user = userEvent.setup();
    const draft = { ...scheduleBootstrap.schedules[0], published: false };
    const published = { ...draft, published: true };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [draft],
    }));
    mockPublicationReviewStatus(draft.scheduleId, draft.updatedAt || "");
    mockPublishTeamSchedule.mockResolvedValue({
      success: true,
      schedule: published,
      publicationOutcome: {
        queued: true,
        existing: false,
        effectiveChannel: "email",
        source: "church",
        channels: { email: true, sms: false },
        actionState: "pending",
        reason: "queued",
      },
    });
    mockUnpublishTeamSchedule.mockResolvedValue({ success: true, schedule: draft });
    mockSendTeamSchedule.mockResolvedValue({
      success: true,
      sentAt: "2026-11-04T12:00:00.000Z",
      notified: 1,
      alreadyNotified: 0,
      alreadyNotifiedRecipientCount: 1,
      eligibleRecipientCount: 3,
      preferenceSkippedRecipientCount: 1,
      pendingCount: 1,
      failedCount: 1,
      reviewRequiredCount: 1,
      manualDeliveryReconciliationRequired: true,
      unreachableMemberIds: ["member-unreachable"],
    });

    renderTeams();
    await waitForScheduleGrid();

    expect(screen.getByRole("status", { name: "Schedule lifecycle status" })).toHaveTextContent("Draft");
    await user.click(screen.getByRole("button", { name: /Send schedule/i }));
    expect(screen.getByRole("button", { name: "Publish & Continue" })).toBeInTheDocument();
    expect(mockSendTeamSchedule).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Publish & Continue" }));
    expect(await screen.findByRole("dialog", { name: "Review before publishing" })).toBeInTheDocument();
    expect(mockPublishTeamSchedule).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("dialog", { name: "Review before publishing" }))
      .getByRole("button", { name: "Publish & Continue" }));
    await waitFor(() => expect(mockPublishTeamSchedule).toHaveBeenCalledWith(
      "church-1", draft.scheduleId, expect.objectContaining({ reviewedAt: "2026-11-04T12:00:00.000Z" }),
    ));
    expect(await screen.findByRole("button", { name: "Email" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Text message" })).toBeInTheDocument();
    expect(screen.getAllByText(/Schedule published\. Automatic email notifications were queued/i)).toHaveLength(2);
    expect(mockSendTeamSchedule).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Close drawer" }));
    expect(mockSendTeamSchedule).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Send schedule" }));
    await user.click(screen.getByRole("button", { name: "Email" }));
    await user.click(await screen.findByRole("button", { name: "Review email" }));
    await user.click(await screen.findByRole("button", { name: "Confirm and queue email" }));
    await waitFor(() => expect(mockAuthorizeTeamScheduleEmail).toHaveBeenCalledWith("church-1", draft.scheduleId, "review-token"));
    expect(mockSendTeamSchedule).not.toHaveBeenCalled();
    expect(screen.getByText("Recipient status (1)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close drawer" }));
    await user.click(screen.getByRole("button", { name: "Unpublish" }));
    expect(await screen.findByRole("dialog", { name: "Unpublish schedule?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Unpublish schedule" }));
    await waitFor(() => expect(mockUnpublishTeamSchedule).toHaveBeenCalledWith("church-1", draft.scheduleId));
    expect(screen.getByRole("status", { name: "Schedule lifecycle status" })).toHaveTextContent("Draft");
  });

  it("closes a publication review if the active church changes with the same schedule id", async () => {
    const user = userEvent.setup();
    const draft = { ...scheduleBootstrap.schedules[0], published: false };
    const contextOverrides = { churchId: "church-1" };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [draft],
    }));
    mockPublicationReviewStatus(draft.scheduleId, draft.updatedAt || "");

    const view = renderTeams("/teams-and-services/schedules", contextOverrides);
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: "Review & Publish" }));
    expect(await screen.findByRole("dialog", { name: "Review before publishing" })).toBeInTheDocument();

    contextOverrides.churchId = "church-2";
    view.rerenderWithCurrentTestState();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review before publishing" })).not.toBeInTheDocument());
    expect(mockPublishTeamSchedule).not.toHaveBeenCalled();
  });

  it("offers Publish & Copy Link for a Draft and mints the link only after publishing", async () => {
    const user = userEvent.setup();
    const draft = { ...scheduleBootstrap.schedules[0], published: false };
    const published = { ...draft, published: true };
    const writeText = jest.fn().mockResolvedValue(undefined);
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [draft],
    }));
    mockPublicationReviewStatus(draft.scheduleId, draft.updatedAt || "");
    mockPublishTeamSchedule.mockResolvedValue({ success: true, schedule: published });
    mockGetTeamSchedulePublicLink.mockResolvedValue({
      success: true,
      publicToken: "published-schedule-token",
    });

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: "More schedule actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Copy view-only link" }));

    expect(await screen.findByRole("dialog", { name: "Review before publishing" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish & Copy Link" })).toBeInTheDocument();
    expect(mockGetTeamSchedulePublicLink).not.toHaveBeenCalled();
    const publishAndCopyButton = screen.getByRole("button", { name: "Publish & Copy Link" });
    await waitFor(() => expect(publishAndCopyButton).toBeEnabled());
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    fireEvent.click(publishAndCopyButton);

    await waitFor(() => expect(mockPublishTeamSchedule).toHaveBeenCalledWith(
      "church-1", draft.scheduleId, expect.objectContaining({ reviewedAt: "2026-11-04T12:00:00.000Z" }),
    ));
    await waitFor(() => expect(mockGetTeamSchedulePublicLink).toHaveBeenCalledWith("church-1", draft.scheduleId));
    await expect(mockGetTeamSchedulePublicLink.mock.results[0]?.value).resolves.toMatchObject({
      publicToken: "published-schedule-token",
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("published-schedule-token")));
    expect(mockPublishTeamSchedule.mock.invocationCallOrder[0]).toBeLessThan(
      mockGetTeamSchedulePublicLink.mock.invocationCallOrder[0],
    );
    expect(await screen.findByRole("status", { name: "Schedule lifecycle status" })).toHaveTextContent("Published");
    expect(screen.queryByRole("dialog", { name: "Schedule published" })).not.toBeInTheDocument();
  });

  it("keeps the generated link available when automatic clipboard access expires", async () => {
    const user = userEvent.setup();
    const draft = { ...scheduleBootstrap.schedules[0], published: false };
    const published = { ...draft, published: true };
    const writeText = jest.fn()
      .mockRejectedValueOnce(new Error("Clipboard permission expired."))
      .mockResolvedValueOnce(undefined);
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [draft],
    }));
    mockPublicationReviewStatus(draft.scheduleId, draft.updatedAt || "");
    mockPublishTeamSchedule.mockResolvedValue({ success: true, schedule: published });
    mockGetTeamSchedulePublicLink.mockResolvedValue({
      success: true,
      publicToken: "published-schedule-token",
    });

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: "More schedule actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Copy view-only link" }));
    const publishAndCopyButton = await screen.findByRole("button", { name: "Publish & Copy Link" });
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    fireEvent.click(publishAndCopyButton);

    const linkField = await screen.findByRole("textbox", { name: "View-only schedule link" });
    expect((linkField as HTMLInputElement).value).toContain("published-schedule-token");
    expect(screen.getByRole("button", { name: "Copy link" })).toBeInTheDocument();
    expect(mockGetTeamSchedulePublicLink).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(mockGetTeamSchedulePublicLink).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Schedule published" })).not.toBeInTheDocument());
  });

  it("shows the same manual-copy fallback for an already Published schedule", async () => {
    const user = userEvent.setup();
    const published = { ...scheduleBootstrap.schedules[0], published: true };
    const writeText = jest.fn()
      .mockRejectedValueOnce(new Error("Clipboard permission expired."))
      .mockResolvedValueOnce(undefined);
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [published],
    }));
    mockGetTeamSchedulePublicLink.mockResolvedValue({
      success: true,
      publicToken: "already-published-token",
    });
    renderTeams();
    await waitForScheduleGrid();
    expect(screen.getByRole("status", { name: "Schedule lifecycle status" })).toHaveTextContent("Published");
    await user.click(screen.getByRole("button", { name: "More schedule actions" }));
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await user.click(screen.getByRole("menuitem", { name: "Copy view-only link" }));

    await waitFor(() => expect(mockGetTeamSchedulePublicLink).toHaveBeenCalledWith("church-1", published.scheduleId));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const linkField = await screen.findByRole("textbox", { name: "View-only schedule link" });
    expect((linkField as HTMLInputElement).value).toContain("already-published-token");
    expect(screen.getByRole("button", { name: "Copy link" })).toBeInTheDocument();
    expect(mockPublishTeamSchedule).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(mockGetTeamSchedulePublicLink).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Schedule published" })).not.toBeInTheDocument());
  });

  it.each([
    ["publish", false],
    ["send", true],
  ] as const)("waits for an outstanding assignment save before %s", async (action, isPublished) => {
    const user = userEvent.setup();
    const schedule = {
      ...scheduleBootstrap.schedules[0],
      published: isPublished,
      assignments: {},
    };
    const savedSchedule = {
      ...schedule,
      assignments: {
        [sundayOccurrenceId]: {
          "position-vocal::0": { primaryMemberId: "member-avery" },
        },
      },
    };
    let finishAssignment!: (value: UpdateTeamScheduleAssignmentResponse) => void;
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [schedule],
    }));
    if (action === "publish") mockPublicationReviewStatus(schedule.scheduleId, schedule.updatedAt || "");
    mockUpdateTeamScheduleAssignment.mockImplementationOnce(() => new Promise((resolve) => {
      finishAssignment = resolve;
    }));
    mockPublishTeamSchedule.mockResolvedValue({ success: true, schedule: { ...savedSchedule, published: true } });
    mockSendTeamSchedule.mockResolvedValue({
      success: true,
      sentAt: "2026-11-04T12:00:00.000Z",
      notified: 1,
      alreadyNotified: 0,
      unreachableMemberIds: [],
    });

    renderTeams();
    await openVocalSlot(user, /Sunday Vocal, Unassigned/i);
    await user.click(await screen.findByRole("button", { name: /Assign Avery/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));

    const actionRequest = action === "publish" ? mockPublishTeamSchedule : mockAuthorizeTeamScheduleEmail;
    if (action === "publish") {
      await user.click(screen.getByRole("button", { name: "Review & Publish" }));
      await screen.findByRole("dialog", { name: "Review before publishing" });
    } else {
      await user.click(screen.getByRole("button", { name: "Send schedule" }));
      const sendScheduleButton = screen.getByRole("button", { name: "Send schedule" }) as HTMLButtonElement;
      await waitFor(() => {
        if (!sendScheduleButton.disabled) throw new Error("Send schedule stays disabled until the assignment save completes.");
      });
    }
    expect(actionRequest).not.toHaveBeenCalled();
    const blockedControls = action === "publish"
      ? [within(screen.getByRole("dialog", { name: "Review before publishing" }))
        .getByRole("button", { name: "Checking settings…" })]
      : [
        screen.getAllByRole("combobox")[0],
        screen.getByRole("button", { name: /Range preset:/ }),
        screen.getByRole("button", { name: "More schedule actions" }),
      ];
    expect(blockedControls.every((control) => (control as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getAllByRole("combobox")[0]).toBeDisabled();
    expect(screen.getByRole("button", { name: /Range preset:/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "More schedule actions" })).toBeDisabled();

    await act(async () => {
      finishAssignment({ success: true, schedule: savedSchedule });
    });
    const confirmPublish = action === "publish"
      ? await screen.findByRole("button", { name: "Publish & queue email" })
      : null;
    if (confirmPublish) await user.click(confirmPublish);
    if (action === "send") {
      await user.click(await screen.findByRole("button", { name: "Email" }));
      await user.click(await screen.findByRole("button", { name: "Review email" }));
      await user.click(await screen.findByRole("button", { name: "Confirm and queue email" }));
    }
    const requestCalls = action === "publish"
      ? mockPublishTeamSchedule.mock.calls
      : mockAuthorizeTeamScheduleEmail.mock.calls;
    await waitFor(() => expect(requestCalls).toHaveLength(1));
    const requestArguments: unknown[] = [...requestCalls[0]];
    expect(requestArguments[0]).toBe("church-1");
    expect(requestArguments[1]).toBe(schedule.scheduleId);
    const thirdArgumentMatches = action === "publish"
      ? (requestArguments[2] as { reviewedAt?: string } | undefined)?.reviewedAt === "2026-11-04T12:00:00.000Z"
      : requestArguments[2] === "review-token";
    expect(thirdArgumentMatches).toBe(true);
  });

  it("blocks publication when an assignment save failed and explains what to resolve", async () => {
    const user = userEvent.setup();
    const draft = {
      ...scheduleBootstrap.schedules[0],
      published: false,
      assignments: {},
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [draft],
    }));
    mockUpdateTeamScheduleAssignment.mockRejectedValueOnce(new Error("Network unavailable."));

    renderTeams();
    await openVocalSlot(user, /Sunday Vocal, Unassigned/i);
    await user.click(await screen.findByRole("button", { name: /Assign Avery/i }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Review & Publish" }));

    expect(mockPublishTeamSchedule).not.toHaveBeenCalled();
    expect(await screen.findByText(/schedule changes haven't saved/i)).toBeInTheDocument();
  });

  it("keeps a failed publish actionable and leaves the schedule Draft", async () => {
    const user = userEvent.setup();
    const draft = { ...scheduleBootstrap.schedules[0], published: false };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      schedules: [draft],
    }));
    mockPublicationReviewStatus(draft.scheduleId, draft.updatedAt || "");
    mockPublishTeamSchedule.mockRejectedValue(new Error("The Team is archived."));

    renderTeams();
    await waitForScheduleGrid();
    await user.click(screen.getByRole("button", { name: "Review & Publish" }));
    await user.click(await screen.findByRole("button", { name: "Publish & queue email" }));

    await waitFor(() => expect(mockPublishTeamSchedule).toHaveBeenCalled());
    expect(await screen.findByText("The Team is archived.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("status", { name: "Schedule lifecycle status" })).toHaveTextContent("Draft");
    expect(screen.getByRole("button", { name: "Review & Publish" })).toBeEnabled();
  });

  it("keeps New schedule and Send schedule actions available with send confirmation", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );

    renderTeams();
    await waitForScheduleGrid();

    expect(screen.getByRole("status", { name: "Schedule lifecycle status" })).toHaveTextContent("Published");
    expect(screen.getByRole("button", { name: /Send schedule/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More schedule actions" }));
    expect(screen.getByRole("menuitem", { name: "Copy view-only link" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    const scheduleActionItems = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(scheduleActionItems.slice(0, 2)).toEqual([
      "Auto-fill",
      "Messages",
    ]);
    expect(screen.getByRole("menuitem", { name: "Create schedule" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Schedule history" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Create schedule" }));
    expect(await screen.findByRole("heading", { name: "New schedule" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitForScheduleGrid();
    await waitFor(() => expect(screen.getByRole("button", { name: "Send schedule" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /Send schedule/i }));
    expect(await screen.findByRole("button", { name: "Email" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Text message" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Schedule message scope" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close drawer" }));
    expect(mockSendTeamSchedule).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    await user.click(screen.getByRole("menuitem", { name: "Create schedule" }));
    expect(await screen.findByRole("heading", { name: "New schedule" })).toBeInTheDocument();
    expect(screen.getByLabelText(/Start date/)).toBeInTheDocument();
    expect(screen.getByLabelText(/End date/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Services" })).toBeInTheDocument();
    expect(await screen.findByRole("textbox", { name: /^Name:?$/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitForScheduleGrid();
    expect(screen.getByRole("button", { name: /Sunday Vocal/i })).toBeInTheDocument();
    expect(screen.getByText("Main Team")).toBeInTheDocument();
  });

  it("opens Members in assignment mode when a schedule slot is active", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        schedules: [
          {
            ...scheduleBootstrap.schedules[0],
            assignments: {
              [sundayOccurrenceId]: {
                "position-vocal::0": { primaryMemberId: "member-avery" },
              },
            },
          },
        ],
      }),
    );
    window.matchMedia = makeMatchMedia(true);

    renderTeams();
    await openVocalSlot(user, /Sunday Vocal, Avery/i, "Find a sub");
    await user.click(screen.getByRole("button", { name: /^Members$/i }));

    const membersDrawer = await screen.findByRole("dialog", { name: "Members" });
    expect(within(membersDrawer).getByText("Assigning")).toBeInTheDocument();
    expect(within(membersDrawer).getByText(/Vocal.*Jul 5, 2026/i)).toBeInTheDocument();
  });

  it("shows person-level communication counts in the toolbar and delivery details in the drawer", async () => {
    const user = userEvent.setup();
    const baseIntent: NotificationIntent = {
      intentId: "intent-pending",
      churchId: "church-1",
      intentType: "assignment_notification",
      sourceType: "team_schedule",
      sourceId: "schedule-july",
      sourceVersion: "version-1",
      memberId: "member-avery",
      occurrenceId: sundayOccurrenceId,
      cellKey: "position-keys::0",
      channel: "sms",
      status: "ready",
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
      messagePreview: "You are scheduled.",
      previewEligible: true,
    };
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );
    mockGetNotificationIntents.mockResolvedValue({
      success: true,
      intents: [
        baseIntent,
        {
          ...baseIntent,
          intentId: "intent-uncertain",
          status: "unknown",
          attemptStatus: "failed",
          attemptOutcome: "unknown",
        },
        {
          ...baseIntent,
          intentId: "intent-delivered",
          status: "sent",
          attemptStatus: "delivered",
        },
      ],
      nextCursor: "",
      limit: 20,
    });

    renderTeams();
    await waitForScheduleGrid();

    await user.click(screen.getByRole("button", { name: /More schedule actions/i }));
    const messagesMenuItem = screen.getByRole("menuitem", { name: /Messages/i });
    expect(messagesMenuItem).toHaveTextContent(/1 assigned person · contact status needs refresh/);
    expect(messagesMenuItem).toHaveTextContent(/1 pending · 1 delivered · 1 failed/);
    await user.click(screen.getByRole("menuitem", { name: /Messages/i }));
    expect(await screen.findByText("Needs a status check 1")).toBeInTheDocument();
    expect(screen.getByText("We couldn't confirm whether this text was sent · Volunteer: waiting")).toBeInTheDocument();
    expect(screen.getByText(/We couldn't confirm whether this text was sent\. Check message history before trying again\./)).toBeInTheDocument();
  });

  it("keeps the saved schedule name when a cached edit draft is blank", () => {
    render(
      <MemoryRouter>
        <ToastProvider>
          <TeamsNavigationGuardProvider>
            <ScheduleEditForm
              mode="edit"
              draftKey="schedule-july"
              persistedDraft={{
                name: "",
                description: "",
                teamId: "team-main",
                startDate: "2026-07-01",
                endDate: "2026-07-31",
                serviceIds: [],
                occurrences: [],
                assignments: {},
              }}
              selectedSchedule={scheduleBootstrap.schedules[0] as TeamSchedule}
              positions={[]}
              defaultTeamId="team-main"
              defaultServiceIds={["service-sunday"]}
              defaultRange={{ startDate: "2026-07-01", endDate: "2026-07-31" }}
              services={[
                {
                  serviceId: "service-sunday",
                  churchId: "church-1",
                  ...mockSharedServices[0],
                } as TeamService,
              ]}
              activeTeams={scheduleBootstrap.teams as TeamRecord[]}
              schedules={scheduleBootstrap.schedules as TeamSchedule[]}
              seedSchedules={scheduleBootstrap.schedules as TeamSchedule[]}
              churchId="church-1"
              canEdit
              onDraftChange={jest.fn()}
              onDraftFlush={jest.fn()}
              onDraftClear={jest.fn()}
              onScheduleSaved={jest.fn()}
              onScheduleRemoved={jest.fn()}
              setSelectedScheduleId={jest.fn()}
              onCancel={jest.fn()}
            />
          </TeamsNavigationGuardProvider>
        </ToastProvider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("textbox", { name: /^Name:?$/i })).toHaveValue("July");
  });

  it("shows assignment counts beside members in the schedule roster", async () => {
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );

    renderTeams();
    await waitForScheduleGrid();

    expect(screen.getByLabelText(/Avery, assigned 1 time on this schedule/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Morgan, assigned 0 times on this schedule/i)).toBeInTheDocument();
  });

  it("shows last served in the roster and historical count in member details", async () => {
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(scheduleBootstrap),
    );

    const user = userEvent.setup();
    renderTeams();
    await waitForScheduleGrid();

    expect(screen.getByText("Last served July 05, 2026")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show details for Avery" }));
    expect(
      within(screen.getByRole("group", { name: /Avery, assigned/i })).getByText(
        "Served 0 times in the last month",
      ),
    ).toBeInTheDocument();
  });

  it("shows last initials when multiple team members share a first name", async () => {
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        members: [
          {
            memberId: "member-jordan-s",
            churchId: "church-1",
            firstName: "Jordan",
            lastName: "Smith",
            positionIds: ["position-vocal"],
            blockoutDates: [],
            notes: "",
          },
          {
            memberId: "member-jordan-m",
            churchId: "church-1",
            firstName: "Jordan",
            lastName: "Miller",
            positionIds: ["position-vocal"],
            blockoutDates: [],
            notes: "",
          },
        ],
        teams: [
          {
            teamId: "team-main",
            churchId: "church-1",
            name: "Main Team",
            memberIds: ["member-jordan-s", "member-jordan-m"],
          },
        ],
      }),
    );

    renderTeams();
    await waitForScheduleGrid();

    expect(screen.getByText("Jordan S.")).toBeInTheDocument();
    expect(screen.getByText("Jordan M.")).toBeInTheDocument();
  });


  it("retires failed shadow retries after virtual schedule remapping and removal", async () => {
    const user = userEvent.setup();
    const startsAt = new Date();
    startsAt.setDate(startsAt.getDate() + 1);
    startsAt.setHours(10, 0, 0, 0);
    mockState = { undoable: { present: { serviceTimes: { list: [{ ...mockSharedServices[0], dateTimeISO: startsAt.toISOString(), positionRequirements: [{ positionId: "position-vocal", count: 1 }, { positionId: "position-keys", count: 1 }] }] } } } };
    let persisted: TeamSchedule | undefined;
    mockGetTeamsBootstrap.mockImplementation(async () => asTeamsBootstrapResponse({
      ...scheduleBootstrap, schedules: persisted ? [persisted] : [],
      members: scheduleBootstrap.members.map((member) => ({ ...member, blockoutDates: [] })),
    }));
    let finishEnsure!: (response: Awaited<ReturnType<typeof ensureTeamScheduleForPeriod>>) => void;
    let ensureBody!: Parameters<typeof ensureTeamScheduleForPeriod>[1];
    mockEnsureTeamScheduleForPeriod.mockImplementation((_churchId, body) => {
      ensureBody = body;
      return new Promise((resolve) => { finishEnsure = resolve; });
    });
    let rejectShadow = true;
    mockUpdateTeamScheduleAssignment.mockImplementation(async (_churchId, scheduleId, body) => {
      if (body.shadowAction === "add" && rejectShadow) {
        rejectShadow = false;
        throw new Error("Shadow save failed after ID remapping");
      }
      persisted = { ...persisted!, scheduleId, assignments: { [body.serviceId]: { [body.positionSlotKey]: { primaryMemberId: "member-avery", shadows: [] } } } };
      return { success: true, schedule: persisted! };
    });
    retainedShadowRetry = undefined;
    renderTeams("/teams-and-services", {}, true);
    await user.click(await screen.findByRole("button", { name: /Sunday Vocal, Unassigned/i }));
    await user.click(await screen.findByRole("button", { name: /Assign Avery/i }));
    await openVocalSlot(user, /Sunday Vocal, Avery/i, "Add shadow");
    await user.click(screen.getByRole("option", { name: /^Morgan$/i }));
    persisted = { ...ensureBody, churchId: "church-1", scheduleId: "generated_remapped", source: "generated-period", generatedPeriodKey: "remapped", assignments: {} };
    await act(async () => { finishEnsure({ success: true, created: true, schedule: persisted! }); });
    await screen.findByRole("button", { name: "Retry save" });
    expect(mockUpdateTeamScheduleAssignment.mock.calls.map((call) => call[1])).toEqual(["generated_remapped", "generated_remapped"]);
    await user.click(screen.getByRole("button", { name: "Remove Shadow: Morgan" }));
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(3));
    await act(async () => { retainedShadowRetry?.(); });
    expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(3);
    expect(persisted!.assignments).toEqual(expect.objectContaining({ [ensureBody.occurrences![0].occurrenceId]: { "position-vocal::0": { primaryMemberId: "member-avery", shadows: [] } } }));
    expect(screen.queryByRole("button", { name: "Retry save" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove Shadow: Morgan" })).not.toBeInTheDocument();
  });

  it.each(["retry", "remove", "in-flight", "queued"] as const)("protects shadow intent during %s recovery", async (scenario) => {
    const user = userEvent.setup();
    const schedule = {
      ...scheduleBootstrap.schedules[0],
      assignments: { [sundayOccurrenceId]: { "position-vocal::0": { primaryMemberId: "member-avery" } } },
    };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      members: [...scheduleBootstrap.members.map((member) => ({ ...member, blockoutDates: [] })), { memberId: "member-jordan", churchId: "church-1", firstName: "Jordan", lastName: "Ray", positionIds: ["position-keys"], blockoutDates: [], notes: "" }],
      teams: [{ ...scheduleBootstrap.teams[0], memberIds: [...scheduleBootstrap.teams[0].memberIds, "member-jordan"] }],
      schedules: [schedule],
    }));
    const added: TeamSchedule = { ...schedule, assignments: { [sundayOccurrenceId]: { "position-vocal::0": {
      primaryMemberId: "member-avery", shadows: [{ memberId: "member-morgan", kind: "shadow" }],
    } } } };
    let finishFirst!: (value: UpdateTeamScheduleAssignmentResponse) => void;
    if (scenario === "in-flight" || scenario === "queued") {
      mockUpdateTeamScheduleAssignment.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }));
    } else {
      mockUpdateTeamScheduleAssignment.mockRejectedValueOnce(new Error("Network unavailable"));
    }
    mockUpdateTeamScheduleAssignment.mockImplementation(async (_churchId, _scheduleId, body) => ({ success: true, schedule: body.shadowAction === "add" ? added : schedule }));
    retainedShadowRetry = undefined;
    const view = renderTeams("/teams-and-services", {}, true);
    // Occupy the existing save queue before staging a shadow.
    if (scenario === "queued") {
      await waitForScheduleGrid();
      await user.click(screen.getByRole("button", { name: /Sunday Keys, Unassigned/i }));
      await user.click(await screen.findByRole("button", { name: /Assign Jordan/i }));
    }
    await openVocalSlot(user, /Sunday Vocal/i, "Add shadow");
    await user.click(screen.getByRole("option", { name: /^Morgan$/i }));
    expect(await screen.findByRole("button", { name: "Remove Shadow: Morgan" })).toBeInTheDocument();
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1));
    if (scenario === "retry") {
      await user.click(await screen.findByRole("button", { name: "Retry save" }));
    } else {
      if (scenario === "remove") await screen.findByRole("button", { name: "Retry save" });
      await user.click(screen.getByRole("button", { name: "Remove Shadow: Morgan" }));
      if (scenario === "in-flight" || scenario === "queued") {
        await act(async () => { finishFirst({ success: true, schedule: scenario === "queued" ? schedule : added }); });
      }
    }
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("button", { name: "Retry save" })).not.toBeInTheDocument();
    expect(mockUpdateTeamScheduleAssignment.mock.calls[1][2]).toMatchObject({ shadowAction: scenario === "retry" ? "add" : "remove", memberId: "member-morgan" });
    expect(Boolean(screen.queryByRole("button", { name: "Remove Shadow: Morgan" }))).toBe(scenario === "retry");
    // Exercise a retained retry closure after a successful removal, including
    // while another edit exists after the pending map was emptied.
    if (scenario !== "retry") {
      let finishLatest!: (value: UpdateTeamScheduleAssignmentResponse) => void;
      let failLatest!: (error: Error) => void;
      mockUpdateTeamScheduleAssignment.mockImplementationOnce(() => new Promise((resolve, reject) => { finishLatest = resolve; failLatest = reject; }));
      await openVocalSlot(user, /Sunday Vocal/i, "Add shadow");
      await user.click(screen.getByRole("option", { name: /^Morgan$/i }));
      await waitFor(() => { if (mockUpdateTeamScheduleAssignment.mock.calls.length < 3) throw new Error("Latest add did not start"); });
      await act(async () => { retainedShadowRetry?.(); });
      await act(async () => {
        if (scenario === "remove") failLatest(new Error("A newer choice failed"));
        else finishLatest({ success: true, schedule: added });
      });
    }
    expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(scenario === "retry" ? 2 : 3);
    expect(screen.getByRole("button", { name: "Remove Shadow: Morgan" })).toBeInTheDocument();
    view.unmount();
    await act(async () => { retainedShadowRetry?.(); });
    expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(scenario === "retry" ? 2 : 3);
  });

  it("adds a shadow member from the assignment submenu", async () => {
    const user = userEvent.setup();
    const shadowBootstrap: TestTeamsBootstrap = {
      ...scheduleBootstrap,
      members: [
        ...scheduleBootstrap.members,
        {
          memberId: "member-jordan",
          churchId: "church-1",
          firstName: "Jordan",
          lastName: "Ray",
          positionIds: ["position-vocal"],
          blockoutDates: [],
          notes: "",
        },
      ],
      teams: [
        {
          ...scheduleBootstrap.teams[0],
          memberIds: [
            ...scheduleBootstrap.teams[0].memberIds,
            "member-jordan",
          ],
        },
      ],
      schedules: [
        {
          ...scheduleBootstrap.schedules[0],
          assignments: {
            [sundayOccurrenceId]: {
              "position-vocal::0": { primaryMemberId: "member-morgan" },
            },
          },
        },
      ],
    };
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse(shadowBootstrap),
    );
    mockUpdateTeamScheduleAssignment.mockResolvedValue({
      success: true,
      schedule: {
        ...scheduleBootstrap.schedules[0],
        assignments: {
          [sundayOccurrenceId]: {
            "position-vocal::0": {
              primaryMemberId: "member-morgan",
              shadows: [{ memberId: "member-jordan", kind: "shadow" }],
            },
          },
        },
      },
    } satisfies UpdateTeamScheduleAssignmentResponse);

    renderTeams();
    await openVocalSlot(user, /Sunday Vocal/i, "Add shadow");
    await user.click(screen.getByRole("option", { name: /^Jordan$/i }));

    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledWith(
        "church-1",
        "schedule-july",
        {
          serviceId: sundayOccurrenceId,
          positionSlotKey: "position-vocal::0",
          memberId: "member-jordan",
          serviceDate: "2026-07-05",
          shadowAction: "add",
          shadowKind: "shadow",
        },
      );
    });
  });

  it("assigns an eligible member from the autocomplete", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        schedules: [
          {
            ...scheduleBootstrap.schedules[0],
            assignments: {},
          },
        ],
      }),
    );
    mockUpdateTeamScheduleAssignment.mockResolvedValue({
      success: true,
      schedule: {
        ...scheduleBootstrap.schedules[0],
        assignments: {
          [sundayOccurrenceId]: {
            "position-vocal::0": { primaryMemberId: "member-avery" },
          },
        },
      },
    } satisfies UpdateTeamScheduleAssignmentResponse);

    renderTeams();
    await openVocalSlot(user);
    await user.click(await screen.findByRole("option", { name: /Avery/i }));

    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledWith(
        "church-1",
        "schedule-july",
        {
          serviceId: sundayOccurrenceId,
          positionSlotKey: "position-vocal::0",
          memberId: "member-avery",
          serviceDate: "2026-07-05",
        },
      );
    });
    expect(mockGetNotificationIntents).toHaveBeenCalledTimes(1);
  });

  it("confirms a hydrated conflict only once using the server fingerprint", async () => {
    const user = userEvent.setup();
    const scheduleWithoutAssignments = {
      ...scheduleBootstrap.schedules[0],
      assignments: {},
    };
    const hydratedConflictSchedule = {
      ...scheduleWithoutAssignments,
      scheduleId: "schedule-production-july",
      name: "Production July",
      teamId: "team-production",
      assignments: {
        [sundayOccurrenceId]: {
          "position-camera::0": { primaryMemberId: "member-avery" },
        },
      },
    };
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        schedules: [scheduleWithoutAssignments, hydratedConflictSchedule],
      }),
    );
    mockUpdateTeamScheduleAssignment
      .mockRejectedValueOnce(
        Object.assign(new Error("Schedule conflict"), {
          status: 409,
          details: {
            conflictFingerprint: "conflict-v1",
            occurrenceConflicts: [{
              memberId: "member-avery",
              scheduleId: "other-schedule",
              scheduleName: "Worship",
              teamId: "team-main",
              occurrenceId: sundayOccurrenceId,
              conflictingOccurrenceId: sundayOccurrenceId,
              cellKeys: ["position-keys::0"],
            }],
          },
        }),
      )
      .mockResolvedValueOnce({
        success: true,
        schedule: {
          ...scheduleWithoutAssignments,
          assignments: {
            [sundayOccurrenceId]: {
              "position-vocal::0": { primaryMemberId: "member-avery" },
            },
          },
        },
      } satisfies UpdateTeamScheduleAssignmentResponse);

    renderTeams();
    await openVocalSlot(user);
    await user.click(await screen.findByRole("option", { name: /Avery/i }));

    expect(
      await screen.findByRole("heading", { name: /Schedule conflict/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: /Schedule conflict/i })).toHaveLength(1);
    expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Schedule anyway/i }));

    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignment).toHaveBeenLastCalledWith(
        "church-1",
        "schedule-july",
        {
          serviceId: sundayOccurrenceId,
          positionSlotKey: "position-vocal::0",
          memberId: "member-avery",
          serviceDate: "2026-07-05",
          confirmedOccurrenceConflictFingerprint: "conflict-v1",
        },
      );
    });
    expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(2);
  });

  it("shows the updated conflict set when a confirmed fingerprint becomes stale", async () => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse(scheduleBootstrap));
    const conflict = (fingerprint: string, scheduleName: string) => Object.assign(
      new Error("Schedule conflict"),
      {
        status: 409,
        details: {
          conflictFingerprint: fingerprint,
          occurrenceConflicts: [{
            memberId: "member-avery",
            scheduleId: "other-schedule",
            scheduleName,
            teamId: "team-production",
            occurrenceId: sundayOccurrenceId,
            conflictingOccurrenceId: sundayOccurrenceId,
            cellKeys: ["position-camera::0"],
          }],
        },
      },
    );
    mockUpdateTeamScheduleAssignment
      .mockRejectedValueOnce(conflict("old-fingerprint", "Production"))
      .mockRejectedValueOnce(conflict("new-fingerprint", "Streaming"))
      .mockResolvedValueOnce({
        success: true,
        schedule: {
          ...scheduleBootstrap.schedules[0],
          assignments: { [sundayOccurrenceId]: { "position-vocal::0": { primaryMemberId: "member-avery" } } },
        },
      } satisfies UpdateTeamScheduleAssignmentResponse);

    renderTeams();
    await openVocalSlot(user);
    await user.click(await screen.findByRole("option", { name: /Avery.*Will move from Keys/i }));
    await user.click(await screen.findByRole("button", { name: /Move anyway/i }));
    expect(await screen.findByText(/Production/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Move anyway/i }));
    expect(await screen.findByText(/Streaming/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Move anyway/i }));

    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledTimes(3));
    expect(mockUpdateTeamScheduleAssignment.mock.calls[1][2]).toEqual(expect.objectContaining({
      confirmedOccurrenceConflictFingerprint: "old-fingerprint",
    }));
    expect(mockUpdateTeamScheduleAssignment.mock.calls[2][2]).toEqual(expect.objectContaining({
      confirmedOccurrenceConflictFingerprint: "new-fingerprint",
    }));
  });

  it.each(["success", "create failure", "assignment failure"])("quick member workflow: %s preserves equipment and retries safely", async (scenario) => {
    const user = userEvent.setup();
    mockGetServiceEquipment.mockResolvedValue({ success: true, equipment: [{ id: "iem-quick", category: "iem", name: "Quick IEM", subtype: "wireless-beltpack" }] });
    mockGetTeamsBootstrap.mockResolvedValue(
      asTeamsBootstrapResponse({
        ...scheduleBootstrap,
        teams: [{ ...scheduleBootstrap.teams[0], usesMicrophoneAssignments: true, usesIemAssignments: true }],
        schedules: [{ ...scheduleBootstrap.schedules[0], assignments: {} }],
      }),
    );
    mockCreateTeamRosterMember.mockResolvedValue({
      success: true,
      teams: [{ ...scheduleBootstrap.teams[0], usesMicrophoneAssignments: true, usesIemAssignments: true, memberIds: [...scheduleBootstrap.teams[0].memberIds, "member-new"] }],
      member: {
        memberId: "member-new",
        churchId: "church-1",
        firstName: "Jordan",
        lastName: "Ray",
        positionIds: ["position-vocal"],
        blockoutDates: [],
        notes: "",
      },
    } satisfies CreateTeamRosterMemberResponse);
    mockUpdateTeam.mockResolvedValue({
      success: true,
      team: {
        ...scheduleBootstrap.teams[0],
        memberIds: [...scheduleBootstrap.teams[0].memberIds, "member-new"],
      },
    } satisfies UpdateTeamResponse);
    mockUpdateTeamScheduleAssignment.mockResolvedValue({
      success: true,
      schedule: {
        ...scheduleBootstrap.schedules[0],
        assignments: {
          [sundayOccurrenceId]: {
            "position-vocal::0": { primaryMemberId: "member-new" },
          },
        },
      },
    } satisfies UpdateTeamScheduleAssignmentResponse);

    if (scenario === "create failure") mockCreateTeamRosterMember.mockRejectedValueOnce(new Error("Member creation denied."));
    if (scenario === "assignment failure") mockUpdateTeamScheduleAssignment.mockRejectedValueOnce(new Error("Assignment unavailable."));
    renderTeams();
    const vocalCombo = await openVocalSlot(user);
    await user.click(vocalCombo);
    await user.type(vocalCombo, "Jordan Ray");

    // No match -> the dropdown offers to add the typed person to the team.
    await user.click(
      await screen.findByRole("button", { name: /Add new member/i }),
    );

    // The mini-form is prefilled by splitting the typed name.
    expect(screen.getByRole("textbox", { name: /First name/i })).toHaveValue("Jordan");
    expect(screen.getByRole("textbox", { name: /Last name/i })).toHaveValue("Ray");
    await waitFor(() => expect(screen.getByRole("button", { name: /Add .*assign/i })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /Add .*assign/i }));
    const recoverScenario: Record<string, () => Promise<void>> = {
      "create failure": async () => {
        expect(await screen.findByRole("alert")).toHaveTextContent("Member creation denied.");
        expect(screen.getByRole("textbox", { name: /Last name/i })).toHaveValue("Ray");
        expect(mockUpdateTeamScheduleAssignment).not.toHaveBeenCalled();
        await user.click(screen.getByRole("button", { name: /Add .*assign/i }));
      },
      "assignment failure": async () => {
        expect(await screen.findByRole("alert")).toHaveTextContent("Member saved. Could not confirm the schedule assignment.");
        await user.click(screen.getByRole("button", { name: "Retry assignment" }));
      },
      success: () => Promise.resolve(),
    };
    await recoverScenario[scenario]();

    await waitFor(() => {
      expect(mockCreateTeamRosterMember).toHaveBeenCalledWith("church-1", {
        firstName: "Jordan",
        lastName: "Ray",
        positionIds: ["position-vocal"],
        blockoutDates: [],
      });
    });
    // Membership comes from the creation response; no whole-team update.
    expect(mockUpdateTeam).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledWith(
        "church-1",
        "schedule-july",
        {
          serviceId: sundayOccurrenceId,
          positionSlotKey: "position-vocal::0",
          memberId: "member-new",
          serviceDate: "2026-07-05",
        },
      );
    });
    await waitFor(() => expect(mockCreateTeamRosterMember).toHaveBeenCalledTimes(scenario === "create failure" ? 2 : 1));
    await screen.findByRole("combobox", { name: /Microphone for Jordan.*\(Vocal\)$/i });
    expect(screen.getByRole("combobox", { name: /Microphone for Jordan.*Vocal.*IEM/i })).toBeInTheDocument();

  });

  it.each(["church change", "unmount"])("quick member creation does not assign after %s", async (transition) => {
    const user = userEvent.setup();
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({ ...scheduleBootstrap, schedules: [{ ...scheduleBootstrap.schedules[0], assignments: {} }] }));
    let finish!: (response: CreateTeamRosterMemberResponse) => void;
    mockCreateTeamRosterMember.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const contextOverrides: Record<string, unknown> = {};
    const view = renderTeams("/teams-and-services", contextOverrides);
    const combo = await openVocalSlot(user);
    await user.type(combo, "Jordan Ray");
    await user.click(await screen.findByRole("button", { name: "Add new member" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Add & assign" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Add & assign" }));
    await waitFor(() => expect(mockCreateTeamRosterMember).toHaveBeenCalledTimes(1));
    if (transition === "unmount") view.unmount();
    else {
      contextOverrides.churchId = "church-2";
      mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({ ...scheduleBootstrap, teams: scheduleBootstrap.teams.map((team) => ({ ...team, churchId: "church-2" })) }));
      view.rerenderWithCurrentTestState();
    }
    await act(async () => { finish({ success: true, member: { memberId: "late-member", churchId: "church-1", firstName: "Jordan", lastName: "Ray", positionIds: ["position-vocal"], blockoutDates: [] }, teams: [{ ...scheduleBootstrap.teams[0], memberIds: ["late-member"] }] }); });
    expect(mockUpdateTeamScheduleAssignment).not.toHaveBeenCalled();
    expect(screen.queryByText("Jordan Ray")).not.toBeInTheDocument();
  });

  it("quick member selection adds an existing person with a team-only eligibility patch", async () => {
    const user = userEvent.setup();
    const member = { memberId: "existing-candidate", churchId: "church-1", firstName: "Jordan", lastName: "Ray", positionIds: ["position-keys", "position-vocal"], blockoutDates: [] };
    const team = { ...scheduleBootstrap.teams[0], memberIds: [...scheduleBootstrap.teams[0].memberIds, member.memberId] };
    mockGetTeamsBootstrap.mockResolvedValue(asTeamsBootstrapResponse({
      ...scheduleBootstrap,
      members: [...scheduleBootstrap.members, member],
      schedules: [{ ...scheduleBootstrap.schedules[0], assignments: {} }],
    }));
    jest.mocked(addTeamRosterMemberToTeam).mockResolvedValue({ success: true, member, team });
    const profile = { member, teamProfile: { teamId: team.teamId, positionIds: ["position-keys"], desiredPositionIds: [], membership: { isTeamLead: false }, qualifications: [] } };
    jest.mocked(getTeamRosterMemberProfile).mockResolvedValue(profile);
    jest.mocked(updateTeamRosterMemberProfile).mockResolvedValue({ success: true, ...profile });
    mockUpdateTeamScheduleAssignment.mockResolvedValue({ success: true, schedule: { ...scheduleBootstrap.schedules[0], assignments: { [sundayOccurrenceId]: { "position-vocal::0": { primaryMemberId: member.memberId } } } } });
    renderTeams();
    const combo = await openVocalSlot(user);
    await user.type(combo, "Jordan Ray");
    await user.click(screen.getByRole("button", { name: "Add new member" }));
    const useExisting = await screen.findByRole("button", { name: "Use Jordan Ray" });
    await user.click(useExisting);
    await waitFor(() => expect(mockUpdateTeamScheduleAssignment).toHaveBeenCalledWith("church-1", "schedule-july", expect.objectContaining({ memberId: member.memberId, positionSlotKey: "position-vocal::0" })));
    expect(mockCreateTeamRosterMember).not.toHaveBeenCalled();
    expect(mockUpdateTeam).not.toHaveBeenCalled();
    expect(updateTeamRosterMemberProfile).toHaveBeenCalledWith("church-1", "team-main", member.memberId, {
      positionIds: ["position-keys", "position-vocal"], baseProfile: { positionIds: ["position-keys"] },
    });
  });

});
