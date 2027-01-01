/* eslint-disable testing-library/no-node-access -- Compare the decorative icon SVG directly to verify its identity. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter, useLocation } from "react-router-dom";
import store from "../../store/store";
import userEvent from "@testing-library/user-event";
import type { ContextType } from "react";
import { PAGE_APPEARANCES } from "../pageAppearances";
import { getLucideIconInnerMarkup } from "../../test/lucideIconTestUtils";
import MySchedule from "../MySchedule";
import type { MyScheduleOperations, PersonalScheduleAccess, VolunteerAvailabilityRequest, VolunteerAvailabilityRequestSummary } from "../myScheduleOperations";
import type { MyScheduleOccurrence } from "../../api/auth";
import { GlobalInfoContext } from "../../context/globalInfo";
import {
  acceptPendingMyAssignments,
  getMyTeamAssignments,
  getMyVolunteerAvailability,
  respondToMyAssignment,
  updateMyBlockoutDates,
} from "../../api/auth";
import { usePublicServiceFlow } from "../../services/usePublicServiceFlow";
import { formatBlockoutDateRangeLabel } from "../Teams/teamsUtils";
import { resetMyAssignmentResponseRegistryForTests } from "../../hooks/useMyAssignmentResponses";

jest.mock("../../api/auth", () => ({
  acceptPendingMyAssignments: jest.fn(),
  getMyTeamAssignments: jest.fn(),
  updateMyBlockoutDates: jest.fn(),
  respondToMyAssignment: jest.fn(),
  acceptMyUnansweredAssignments: jest.fn(),
  getMyVolunteerAvailability: jest.fn().mockResolvedValue({
    success: true,
    requests: [],
    requestSummaries: [],
    schedulingPreferences: null,
  }),
  submitMyVolunteerAvailability: jest.fn(),
  // showApiErrorToast narrows with `instanceof`, so the error path needs a real
  // class here rather than an undefined export.
  AuthApiError: class AuthApiError extends Error {
    status?: number;
    isReachabilityError = false;
  },
}));

jest.mock("../../context/toastContext", () => ({
  useToast: () => ({
    showToast: jest.fn(),
    removeToast: jest.fn(),
  }),
}));

jest.mock("../../services/usePublicServiceFlow", () => ({
  usePublicServiceFlow: jest.fn(),
}));

const mockGetMyTeamAssignments = jest.mocked(getMyTeamAssignments);
const mockAcceptPendingMyAssignments = jest.mocked(acceptPendingMyAssignments);
const mockUpdateMyBlockoutDates = jest.mocked(updateMyBlockoutDates);
const mockRespondToMyAssignment = jest.mocked(respondToMyAssignment);
const mockGetMyVolunteerAvailability = jest.mocked(getMyVolunteerAvailability);
const mockUsePublicServiceFlow = jest.mocked(usePublicServiceFlow);

/** Far future/past so these never drift buckets as the clock moves. */
const FUTURE = "2099-09-06T15:00:00.000Z";
const PAST = "2000-09-06T15:00:00.000Z";

const me = (overrides = {}) => ({
  memberId: "m1",
  name: "Kevin Cheddar",
  isMe: true,
  scheduleId: "sched-1",
  teamId: "team-media",
  teamName: "Media",
  positionId: "pos-director",
  positionName: "Director",
  columnKey: "pos-director::0",
  isPrimary: true,
  ...overrides,
});

const other = (overrides = {}) => ({
  memberId: "",
  name: "Ada R.",
  isMe: false,
  scheduleId: "sched-1",
  teamId: "team-media",
  teamName: "Media",
  positionId: "pos-camera",
  positionName: "Camera",
  columnKey: "pos-camera::0",
  isPrimary: true,
  ...overrides,
});

const occurrence = (overrides = {}) => ({
  occurrenceId: `service-1@${FUTURE}`,
  serviceIds: ["service-1"],
  name: "Sunday Gathering",
  date: FUTURE.slice(0, 10),
  startsAt: FUTURE,
  serving: [me(), other()],
  plan: null,
  ...overrides,
});

/** Keep response-flow fixtures inside the default month so range fallback reads stay out of the way. */
const responseOccurrence = (overrides = {}) => {
  const startsAt = futureCalendarDate(1).toISOString();
  return occurrence({
    occurrenceId: `service-1@${startsAt}`,
    date: startsAt.slice(0, 10),
    startsAt,
    ...overrides,
  });
};

/** The write stamp the blockout save must echo back as its precondition. */
const STAMP = "2099-01-01T00:00:00.000Z";

const respond = (
  occurrences: unknown[],
  member: unknown = { memberId: "m1", updatedAt: STAMP },
) =>
  mockGetMyTeamAssignments.mockResolvedValue({
    success: true,
    member,
    occurrences,
  } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);

const deferred = <T,>() => {
  let resolve: ((value: T) => void) | undefined;
  let reject: ((error: unknown) => void) | undefined;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return {
    promise,
    resolve: (value: T) => resolve?.(value),
    reject: (error: unknown) => reject?.(error),
  };
};

const futureCalendarDate = (daysAhead: number) => {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + daysAhead);
  return date;
};

const CurrentPath = () => {
  const location = useLocation();
  return <span data-testid="current-location">{location.pathname + location.search}</span>;
};

const calendarDayName = (date: Date) => {
  const day = date.getDate();
  const suffix = day % 100 >= 11 && day % 100 <= 13
    ? "th"
    : day % 10 === 1
      ? "st"
      : day % 10 === 2
        ? "nd"
        : day % 10 === 3
          ? "rd"
          : "th";
  return `${date.toLocaleDateString("en-US", { weekday: "long" })}, ${date.toLocaleDateString("en-US", { month: "long" })} ${day}${suffix}, ${date.getFullYear()}`;
};

const selectCalendarDay = async (user: ReturnType<typeof userEvent.setup>, date: Date) => {
  const calendar = screen.getByRole("dialog");
  const dayName = calendarDayName(date);
  let day = within(calendar).queryByRole("button", { name: dayName });
  if (!day) {
    await user.click(within(calendar).getByRole("button", { name: "Go to the Next Month" }));
    day = within(calendar).getByRole("button", { name: dayName });
  }
  await user.click(day);
};

// AppPageShell reads the scrollbar-width preference and renders the app menu,
// so the page needs the store and a router the way the real app provides them.
const pageElement = (role = "member", churchId = "church-1", initialEntry = "/my-schedule") => (
  <Provider store={store}>
    <MemoryRouter initialEntries={[initialEntry]}>
      <GlobalInfoContext.Provider
        value={
          {
            churchId,
            churchName: "Northside",
            role,
          } as ContextType<typeof GlobalInfoContext>
        }
      >
        <MySchedule />
        <CurrentPath />
      </GlobalInfoContext.Provider>
    </MemoryRouter>
  </Provider>
);

const renderPage = (role = "member", churchId = "church-1") =>
  render(pageElement(role, churchId));

const renderPersonalPage = (operations: MyScheduleOperations) =>
  render(
    <Provider store={store}>
      <MemoryRouter>
        <MySchedule access={{ churchId: "church-1", memberId: "m1", operations }} />
      </MemoryRouter>
    </Provider>,
  );

const renderDeepLinkedPersonalPage = (operations: MyScheduleOperations, occurrenceId: string) =>
  render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[{
        pathname: "/my-schedule",
        state: { openOccurrenceId: occurrenceId, openScheduleId: "sched-1" },
      }]}>
        <MySchedule access={{ churchId: "church-1", memberId: "m1", operations }} />
      </MemoryRouter>
    </Provider>,
  );

const MyScheduleLocationProbe = () => {
  const location = useLocation();
  return <output data-testid="my-schedule-location-state">{JSON.stringify(location.state)}</output>;
};

const openFirstService = async (user: ReturnType<typeof userEvent.setup>) => {
  const tile = await screen.findByRole("button", {
    name: /Open Sunday Gathering/i,
  });
  await user.click(tile);
};

beforeEach(() => {
  resetMyAssignmentResponseRegistryForTests();
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
});

it("retires pending bulk work when church changes with the same member and schedule IDs", async () => {
  const user = userEvent.setup();
  let finish!: (value: { success: boolean; results: [] }) => void;
  const pending = new Promise<{ success: boolean; results: [] }>((resolve) => { finish = resolve; });
  const makeAccess = (churchId: string): PersonalScheduleAccess => ({
    churchId, memberId: "m1", operations: {
      load: jest.fn().mockResolvedValue({ success: true, member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [occurrence({ serving: [me({ response: "pending" })] })] }),
      respond: jest.fn(), saveBlockouts: jest.fn(),
      acceptUnanswered: jest.fn().mockReturnValue(pending),
    },
  });
  const first = makeAccess("church-a");
  const second = makeAccess("church-b");
  const view = (access: PersonalScheduleAccess) => <Provider store={store}><MemoryRouter><MySchedule access={access} /></MemoryRouter></Provider>;
  const { rerender } = render(view(first));
  await user.click(await screen.findByRole("button", { name: "Accept remaining assignments" }));
  expect(screen.getByRole("button", { name: /Accepting/i })).toBeDisabled();
  rerender(view(second));
  expect(await screen.findByRole("button", { name: "Accept remaining assignments" })).toBeEnabled();
  await act(async () => { finish({ success: true, results: [] }); });
  expect(first.operations.load).toHaveBeenCalledTimes(1);
  expect(second.operations.load).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Accept remaining assignments" })).toBeEnabled();
});

it("clears availability summaries when the personal volunteer changes", async () => {
  const makePersonalAccess = (memberId: string, requestSummaries: VolunteerAvailabilityRequestSummary[]): PersonalScheduleAccess => ({
    churchId: "church-1",
    memberId,
    sessionKey: `${memberId}-session`,
    operations: {
      load: jest.fn().mockResolvedValue({
        success: true,
        member: { memberId, churchId: "church-1", updatedAt: STAMP, blockoutDates: [] },
        occurrences: [],
      }),
      respond: jest.fn(),
      saveBlockouts: jest.fn(),
      acceptUnanswered: jest.fn(),
      loadAvailability: jest.fn().mockResolvedValue({
        success: true,
        requests: [],
        requestSummaries,
        schedulingPreferences: null,
      }),
      saveAvailability: jest.fn(),
    },
  });
  const oldRequest = {
    recipientId: "old-recipient",
    formId: "old-form",
    name: "Old volunteer request",
    responseDeadline: "2099-11-01",
    respondedAt: "",
    submissionId: "",
    editable: true,
  };
  const oldAccess = makePersonalAccess("member-old", [oldRequest]);
  const newAccess = makePersonalAccess("member-new", []);
  const view = (access: PersonalScheduleAccess) => (
    <Provider store={store}><MemoryRouter><MySchedule access={access} /></MemoryRouter></Provider>
  );
  const { rerender } = render(view(oldAccess));

  expect(await screen.findByRole("button", { name: "Respond Old volunteer request" })).toBeInTheDocument();
  rerender(view(newAccess));

  await waitFor(() => expect(newAccess.operations.loadAvailability).toHaveBeenCalledWith({ summary: true }));
  expect(screen.queryByRole("button", { name: /Old volunteer request/ })).not.toBeInTheDocument();
});

describe("MySchedule", () => {
  beforeEach(() => {
    mockGetMyTeamAssignments.mockReset();
    mockAcceptPendingMyAssignments.mockReset();
    mockUpdateMyBlockoutDates.mockReset();
    mockRespondToMyAssignment.mockReset();
    mockGetMyVolunteerAvailability.mockReset();
    mockGetMyVolunteerAvailability.mockResolvedValue({
      success: true,
      requests: [],
      requestSummaries: [],
      schedulingPreferences: null,
    } as never);
    mockUsePublicServiceFlow.mockReset();
    mockUsePublicServiceFlow.mockReturnValue({
      snapshot: null,
      error: "",
      loading: false,
      connection: "failed",
      revoked: false,
      refresh: jest.fn(),
    });
  });

  it("keeps its toolbar full width above the shared full-width volunteer workspace", () => {
    respond([]);
    renderPage();

    const shell = screen.getByRole("main").firstElementChild;
    const toolbar = shell?.querySelector("[data-app-toolbar]");
    expect(toolbar).toHaveClass("w-full");
    expect(toolbar).not.toHaveClass("max-w-[90rem]");
    const workspace = shell?.querySelector("[data-volunteer-workspace]");
    expect(workspace).toHaveClass("w-full", "min-w-0");
    expect(workspace).not.toHaveClass("max-w-[90rem]");
    expect(screen.getByTestId("volunteer-workspace-scrollport").firstElementChild).toHaveClass(
      "mx-auto",
      "w-full",
      "max-w-[80rem]",
      "min-w-0",
    );
    const title = screen.getByRole("heading", { name: "My schedule" });
    const titleIcon = title.querySelector("svg");
    expect(titleIcon?.innerHTML).toBe(
      getLucideIconInnerMarkup(PAGE_APPEARANCES.mySchedule.icon),
    );
    expect(titleIcon?.parentElement).toHaveClass(
      PAGE_APPEARANCES.mySchedule.iconColorClass,
    );
  });

  it("shows assignment loading independently while the availability summary is ready", async () => {
    const request = deferred<Awaited<ReturnType<typeof getMyTeamAssignments>>>();
    mockGetMyTeamAssignments.mockReturnValue(request.promise);
    mockGetMyVolunteerAvailability.mockResolvedValue({
      success: true,
      requests: [],
      requestSummaries: [{
        recipientId: "recipient-1",
        formId: "form-1",
        name: "November availability",
        responseDeadline: "2099-11-01",
        respondedAt: "",
        submissionId: "",
        editable: true,
      }],
      schedulingPreferences: null,
    } as never);
    renderPage();

    expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(1);
    expect(mockGetMyVolunteerAvailability).toHaveBeenCalledTimes(1);
    expect(mockGetMyVolunteerAvailability).toHaveBeenCalledWith("church-1", { summary: true });
    expect(screen.getByRole("status", { name: "Loading assignments" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(await screen.findByRole("button", { name: "Respond November availability" })).toBeInTheDocument();
    expect(screen.getAllByTestId("my-schedule-loading-card")).toHaveLength(2);

    await act(async () => {
      request.resolve({
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [occurrence()],
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      await request.promise;
    });

    expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Loading assignments" })).not.toBeInTheDocument();
    expect(screen.queryAllByTestId("my-schedule-loading-card")).toHaveLength(0);
  });

  it("keeps assignments usable when the availability summary fails", async () => {
    respond([occurrence()]);
    mockGetMyVolunteerAvailability.mockRejectedValue(new Error("Availability unavailable"));
    renderPage();

    expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Availability unavailable");
  });

  it("keeps availability requests visible when the assignment load fails", async () => {
    mockGetMyTeamAssignments.mockRejectedValue(new Error("Schedule unavailable"));
    mockGetMyVolunteerAvailability.mockResolvedValue({
      success: true,
      requests: [],
      requestSummaries: [{
        recipientId: "recipient-1",
        formId: "form-1",
        name: "November availability",
        responseDeadline: "2099-11-01",
        respondedAt: "",
        submissionId: "",
        editable: true,
      }],
      schedulingPreferences: null,
    } as never);
    renderPage();

    expect(await screen.findByText(/Could not load your schedule/)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Respond November availability" })).toBeInTheDocument();
  });

  it("opens a dashboard assignment only when it appears in the current self-scoped schedule", async () => {
    const targetId = "dashboard-assignment-target";
    respond([occurrence({ occurrenceId: targetId })]);
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={[{
          pathname: "/my-schedule",
          state: { openOccurrenceId: targetId },
        }]}>
          <GlobalInfoContext.Provider value={{ churchId: "church-1", churchName: "Northside", role: "member" } as ContextType<typeof GlobalInfoContext>}>
            <MySchedule />
            <MyScheduleLocationProbe />
          </GlobalInfoContext.Provider>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByRole("button", { name: "Back to My Schedule" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sunday Gathering" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("my-schedule-location-state")).toHaveTextContent("null"));
  });

  it("does not open a dashboard occurrence that is absent from the current self-scoped schedule", async () => {
    respond([occurrence({ occurrenceId: "another-self-scoped-occurrence" })]);
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={[{
          pathname: "/my-schedule",
          state: { openOccurrenceId: "not-in-my-schedule" },
        }]}>
          <GlobalInfoContext.Provider value={{ churchId: "church-1", churchName: "Northside", role: "member" } as ContextType<typeof GlobalInfoContext>}>
            <MySchedule />
            <MyScheduleLocationProbe />
          </GlobalInfoContext.Provider>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByRole("heading", { name: "My schedule" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back to My Schedule" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("my-schedule-location-state")).toHaveTextContent("null"));
  });

  it("keeps a past-service deep link read-only outside the selected range", async () => {
    const startsAt = new Date(Date.now() - 60_000).toISOString();
    const pastService = occurrence({
      occurrenceId: `past-service@${startsAt}`,
      name: "Past Service",
      date: startsAt.slice(0, 10),
      startsAt,
      serving: [me({ response: "declined" }), other()],
    });
    mockGetMyTeamAssignments.mockImplementation(async (_churchId, options) => ({
      success: true,
      member: { memberId: "m1", updatedAt: STAMP },
      occurrences: options?.occurrenceId ? [pastService] : [responseOccurrence()],
    } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>));
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={[{
          pathname: "/my-schedule",
          state: { openOccurrenceId: pastService.occurrenceId, openScheduleId: "sched-1" },
        }]}>
          <GlobalInfoContext.Provider value={{ churchId: "church-1", churchName: "Northside", role: "member" } as ContextType<typeof GlobalInfoContext>}>
            <MySchedule />
          </GlobalInfoContext.Provider>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByRole("heading", { name: "Past Service" })).toBeInTheDocument();
    expect(screen.getByText("Declined")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Accept Director/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Decline Director/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Change your response/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Range preset: Upcoming" })).not.toBeInTheDocument();

    const resumeStartedAt = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(resumeStartedAt);
    try {
      await act(async () => { window.dispatchEvent(new Event("offline")); });
      clock.mockReturnValue(resumeStartedAt + 11_000);
      await act(async () => { window.dispatchEvent(new Event("online")); });
      await waitFor(() => expect(mockGetMyTeamAssignments).toHaveBeenCalledWith("church-1", expect.objectContaining({
        occurrenceId: pastService.occurrenceId,
        detail: "roster",
      })));
      expect(await screen.findByRole("heading", { name: "Past Service" })).toBeInTheDocument();
      expect(screen.getByText("Declined")).toBeInTheDocument();
    } finally {
      clock.mockRestore();
    }
  });

  it("loads a deep-linked service plan after a roster-only refresh", async () => {
    const user = userEvent.setup();
    const deepLinked = occurrence({
      occurrenceId: "out-of-range-plan@2099-12-06",
      name: "Out-of-range Gathering",
      date: "2099-12-06",
      startsAt: "2099-12-06T15:00:00.000Z",
      hasPlan: true,
      plan: null,
      plans: [],
      serving: [me(), other({ name: "Roster teammate" })],
    });
    const plan = occurrence({
      ...deepLinked,
      serving: [me()],
      plan: {
        planId: "out-of-range-plan",
        name: "Out-of-range plan",
        sections: [{ name: "Music", elements: [{ title: "Actual deep-linked plan song" }] }],
      },
    });
    const member = {
      memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP,
    };
    let rosterReads = 0;
    let planReads = 0;
    const operations: MyScheduleOperations = {
      load: jest.fn(async (_range, _occurrenceId, options) => {
        if (options?.summary) return { success: true, member, occurrences: [responseOccurrence()] };
        if (options?.detail === "roster") {
          rosterReads += 1;
          return { success: true, member, occurrences: [deepLinked] };
        }
        if (options?.detail === "plan") {
          planReads += 1;
          return { success: true, member, occurrences: [plan] };
        }
        return { success: true, member, occurrences: [] };
      }),
      respond: jest.fn(), saveBlockouts: jest.fn(), acceptUnanswered: jest.fn(),
    } as unknown as MyScheduleOperations;
    renderDeepLinkedPersonalPage(operations, deepLinked.occurrenceId);

    expect(await screen.findByRole("heading", { name: "Out-of-range Gathering" })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Team schedule" })).getByText("Roster teammate")).toBeInTheDocument();
    expect(planReads).toBe(0);

    const resumeStartedAt = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(resumeStartedAt);
    try {
      await act(async () => { window.dispatchEvent(new Event("offline")); });
      clock.mockReturnValue(resumeStartedAt + 11_000);
      await act(async () => { window.dispatchEvent(new Event("online")); });
      await waitFor(() => expect(rosterReads).toBeGreaterThanOrEqual(2));

      expect(screen.getByRole("heading", { name: "Out-of-range Gathering" })).toBeInTheDocument();
      expect(within(screen.getByRole("region", { name: "Team schedule" })).getByText("Roster teammate")).toBeInTheDocument();
      expect(planReads).toBe(0);

      await user.click(screen.getByRole("tab", { name: "Service plan" }));
      expect(await screen.findByText("Actual deep-linked plan song")).toBeInTheDocument();
      expect(planReads).toBe(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("refreshes an in-flight deep-linked plan and ignores its stale response", async () => {
    const user = userEvent.setup();
    const deepLinked = occurrence({
      occurrenceId: "previously-opened-plan@2099-12-06",
      name: "Previously Opened Gathering",
      date: "2099-12-06",
      startsAt: "2099-12-06T15:00:00.000Z",
      hasPlan: true,
      plan: null,
      plans: [],
      serving: [me(), other()],
    });
    const planWithSong = (title: string) => occurrence({
      ...deepLinked,
      serving: [me()],
      plan: {
        planId: "previously-opened-plan",
        name: "Previously opened plan",
        sections: [{ name: "Music", elements: [{ title }] }],
      },
    });
    const member = {
      memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP,
    };
    const stalePlanRequest = deferred<Awaited<ReturnType<MyScheduleOperations["load"]>>>();
    let planReads = 0;
    const operations: MyScheduleOperations = {
      load: jest.fn(async (_range, _occurrenceId, options) => {
        if (options?.summary) return { success: true, member, occurrences: [responseOccurrence()] };
        if (options?.detail === "roster") return { success: true, member, occurrences: [deepLinked] };
        if (options?.detail === "plan") {
          planReads += 1;
          if (planReads === 1) return stalePlanRequest.promise;
          return { success: true, member, occurrences: [planWithSong("Plan after refresh")] };
        }
        return { success: true, member, occurrences: [] };
      }),
      respond: jest.fn(), saveBlockouts: jest.fn(), acceptUnanswered: jest.fn(),
    } as unknown as MyScheduleOperations;
    renderDeepLinkedPersonalPage(operations, deepLinked.occurrenceId);

    expect(await screen.findByRole("heading", { name: "Previously Opened Gathering" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Service plan" }));
    await waitFor(() => expect(planReads).toBe(1));

    const resumeStartedAt = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(resumeStartedAt);
    try {
      await act(async () => { window.dispatchEvent(new Event("offline")); });
      clock.mockReturnValue(resumeStartedAt + 11_000);
      await act(async () => { window.dispatchEvent(new Event("online")); });

      await waitFor(() => expect(planReads).toBe(2));
      await user.click(screen.getByRole("tab", { name: "Service plan" }));
      expect(await screen.findByText("Plan after refresh")).toBeInTheDocument();
      expect(planReads).toBe(2);

      await act(async () => {
        stalePlanRequest.resolve({ success: true, member, occurrences: [planWithSong("Stale plan response")] });
        await stalePlanRequest.promise;
      });
      expect(screen.getByText("Plan after refresh")).toBeInTheDocument();
      expect(screen.queryByText("Stale plan response")).not.toBeInTheDocument();
    } finally {
      clock.mockRestore();
    }
  });

  it("does not request a service plan for an out-of-range occurrence without one", async () => {
    const user = userEvent.setup();
    const deepLinked = occurrence({
      occurrenceId: "out-of-range-no-plan@2099-12-06",
      name: "No-plan Gathering",
      date: "2099-12-06",
      startsAt: "2099-12-06T15:00:00.000Z",
      hasPlan: false,
      plan: null,
      plans: [],
    });
    const member = {
      memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP,
    };
    const operations: MyScheduleOperations = {
      load: jest.fn(async (_range, _occurrenceId, options) => {
        if (options?.summary) return { success: true, member, occurrences: [responseOccurrence()] };
        if (options?.detail === "roster") return { success: true, member, occurrences: [deepLinked] };
        return { success: true, member, occurrences: [] };
      }),
      respond: jest.fn(), saveBlockouts: jest.fn(), acceptUnanswered: jest.fn(),
    } as unknown as MyScheduleOperations;
    renderDeepLinkedPersonalPage(operations, deepLinked.occurrenceId);

    expect(await screen.findByRole("heading", { name: "No-plan Gathering" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Service plan" }));
    expect(await screen.findByText("No order of service is set for this date yet.")).toBeInTheDocument();
    expect(operations.load).not.toHaveBeenCalledWith(undefined, deepLinked.occurrenceId, {
      detail: "plan", scheduleId: "sched-1",
    });
  });

  it("clears an out-of-range deep link with feedback when refresh finds it removed", async () => {
    const startsAt = new Date(Date.now() - 60_000).toISOString();
    const pastService = occurrence({
      occurrenceId: `removed-service@${startsAt}`,
      name: "Removed Service",
      date: startsAt.slice(0, 10),
      startsAt,
    });
    let rosterReads = 0;
    mockGetMyTeamAssignments.mockImplementation(async (_churchId, options) => {
      if (options?.detail === "roster") {
        rosterReads += 1;
      }
      return {
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: options?.detail === "roster" && rosterReads > 1
          ? []
          : options?.occurrenceId ? [pastService] : [responseOccurrence()],
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>;
    });
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={[{
          pathname: "/my-schedule",
          state: { openOccurrenceId: pastService.occurrenceId, openScheduleId: "sched-1" },
        }]}>
          <GlobalInfoContext.Provider value={{ churchId: "church-1", churchName: "Northside", role: "member" } as ContextType<typeof GlobalInfoContext>}>
            <MySchedule />
          </GlobalInfoContext.Provider>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByRole("heading", { name: "Removed Service" })).toBeInTheDocument();
    const resumeStartedAt = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(resumeStartedAt);
    try {
      await act(async () => { window.dispatchEvent(new Event("offline")); });
      clock.mockReturnValue(resumeStartedAt + 11_000);
      await act(async () => { window.dispatchEvent(new Event("online")); });
      expect(await screen.findByText("That service is no longer available on this schedule.")).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Removed Service" })).not.toBeInTheDocument();
      expect(mockGetMyTeamAssignments).toHaveBeenCalledWith("church-1", expect.objectContaining({
        occurrenceId: pastService.occurrenceId,
        detail: "roster",
      }));
    } finally {
      clock.mockRestore();
    }
  });

  it("shows a schedule-shaped skeleton while the initial assignments load", async () => {
    const request = deferred<Awaited<ReturnType<typeof getMyTeamAssignments>>>();
    mockGetMyTeamAssignments.mockReturnValue(request.promise);
    mockGetMyVolunteerAvailability.mockResolvedValue({
      success: true,
      requests: [],
      requestSummaries: [{
        recipientId: "recipient-1",
        formId: "form-1",
        name: "November availability",
        responseDeadline: "2099-11-01",
        respondedAt: "",
        submissionId: "",
        editable: true,
      }],
      schedulingPreferences: null,
    } as never);
    renderPage();

    expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(1);
    expect(mockGetMyVolunteerAvailability).toHaveBeenCalledTimes(1);
    expect(mockGetMyVolunteerAvailability).toHaveBeenCalledWith("church-1", { summary: true });
    expect(screen.getByRole("status", { name: "Loading assignments" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(await screen.findByRole("button", { name: "Respond November availability" })).toBeInTheDocument();
    expect(screen.getAllByTestId("my-schedule-loading-card")).toHaveLength(2);

    await act(async () => {
      request.resolve({
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [occurrence()],
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      await request.promise;
    });

    expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Loading assignments" })).not.toBeInTheDocument();
    expect(screen.queryAllByTestId("my-schedule-loading-card")).toHaveLength(0);
  });

  it("keeps assignments usable when the availability summary fails", async () => {
    respond([occurrence()]);
    mockGetMyVolunteerAvailability.mockRejectedValue(new Error("Availability unavailable"));
    renderPage();

    expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Availability unavailable");
  });

  it("keeps availability requests visible when the assignment load fails", async () => {
    mockGetMyTeamAssignments.mockRejectedValue(new Error("Schedule unavailable"));
    mockGetMyVolunteerAvailability.mockResolvedValue({
      success: true,
      requests: [],
      requestSummaries: [{
        recipientId: "recipient-1",
        formId: "form-1",
        name: "November availability",
        responseDeadline: "2099-11-01",
        respondedAt: "",
        submissionId: "",
        editable: true,
      }],
      schedulingPreferences: null,
    } as never);
    renderPage();

    expect(await screen.findByText(/Could not load your schedule/)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Respond November availability" })).toBeInTheDocument();
  });

  it("opens availability as a focused URL editor and returns to the full schedule", async () => {
    const user = userEvent.setup();
    respond([occurrence()]);
    const request: VolunteerAvailabilityRequest = {
      recipientId: "recipient-1",
      formId: "form-1",
      name: "November availability",
      responseDeadline: "2099-11-01",
      availabilityMessage: "Choose the services you can serve.",
      respondedAt: "",
      submissionId: "",
      editable: true,
      occurrences: [{
        occurrenceId: "service-a@2099-11-08",
        name: "Sunday service 1",
        startsAt: "2099-11-08T14:00:00.000Z",
        serviceDate: "2099-11-08",
      }],
      availability: {},
      unansweredOccurrenceIds: ["service-a@2099-11-08"],
      availabilityRevision: { "service-a@2099-11-08": 0 },
    };
    mockGetMyVolunteerAvailability
      .mockResolvedValueOnce({
        success: true,
        requests: [],
        requestSummaries: [{
          recipientId: request.recipientId,
          formId: request.formId,
          name: request.name,
          responseDeadline: request.responseDeadline,
          respondedAt: request.respondedAt,
          submissionId: request.submissionId,
          editable: request.editable,
        }],
        schedulingPreferences: null,
      } as never)
      .mockResolvedValueOnce({
        success: true,
        serviceTimeZone: "America/New_York",
        requests: [request],
        requestSummaries: [],
        schedulingPreferences: null,
      } as never);
    renderPage();

    const action = await screen.findByRole("button", { name: "Respond November availability" });
    expect(screen.getByRole("heading", { name: "Scheduling preferences" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
    const requestCard = screen.getByRole("group", { name: "November availability" });
    expect(within(requestCard).getAllByRole("button")).toHaveLength(1);
    await user.click(within(requestCard).getByText("November availability"));
    expect(screen.getByTestId("current-location")).toHaveTextContent("/my-schedule");
    expect(screen.queryByRole("heading", { name: "November availability" })).not.toBeInTheDocument();

    await user.click(action);
    expect(await screen.findByRole("heading", { name: "November availability" })).toBeInTheDocument();
    expect(screen.getByTestId("current-location")).toHaveTextContent("availabilityRequest=recipient-1");
    expect(screen.queryByRole("heading", { name: "Scheduling preferences" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open Sunday Gathering/i })).not.toBeInTheDocument();
    expect(screen.queryByText("Time off")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Back to My Schedule" }));
    expect(await screen.findByRole("heading", { name: "Scheduling preferences" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Respond November availability" })).toBeInTheDocument();
    expect(screen.getByTestId("current-location")).toHaveTextContent("/my-schedule");
    expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(1);
  });

  it("opens a signed-in deep link directly into the focused editor", async () => {
    const request: VolunteerAvailabilityRequest = {
      recipientId: "recipient-1",
      formId: "form-1",
      name: "November availability",
      responseDeadline: "2099-11-01",
      availabilityMessage: "Choose the services you can serve.",
      respondedAt: "",
      submissionId: "",
      editable: true,
      occurrences: [{
        occurrenceId: "service-a@2099-11-08",
        name: "Sunday service 1",
        startsAt: "2099-11-08T14:00:00.000Z",
        serviceDate: "2099-11-08",
      }],
      availability: {},
      unansweredOccurrenceIds: ["service-a@2099-11-08"],
      availabilityRevision: { "service-a@2099-11-08": 0 },
    };
    mockGetMyVolunteerAvailability.mockResolvedValue({
      success: true,
      serviceTimeZone: "America/New_York",
      requests: [request],
      requestSummaries: [],
      schedulingPreferences: null,
    } as never);
    render(pageElement("member", "church-1", "/my-availability?availabilityRequest=recipient-1"));

    expect(await screen.findByRole("heading", { name: "November availability" })).toBeInTheDocument();
    expect(mockGetMyVolunteerAvailability.mock.calls.map(([, options]) => options)).toEqual([
      { recipientId: "recipient-1" },
    ]);
    expect(mockGetMyTeamAssignments).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Scheduling preferences" })).not.toBeInTheDocument();
    expect(screen.queryByText("Time off")).not.toBeInTheDocument();
  });

  it.each(["human account", "personal link"])(
    "uses the church calendar date at UTC midnight for a %s schedule",
    async (accessType) => {
      const midnightOccurrence = occurrence({
        occurrenceId: "service-1@2098-12-31",
        date: "2098-12-31",
        startsAt: "2099-01-01T00:30:00.000Z",
      });
      const schedule = {
        success: true,
        serviceTimeZone: "America/New_York",
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [midnightOccurrence],
      };
      if (accessType === "human account") {
        mockGetMyTeamAssignments.mockResolvedValue(schedule as never);
        renderPage();
      } else {
        renderPersonalPage({
          load: jest.fn().mockResolvedValue(schedule),
          respond: jest.fn(),
          saveBlockouts: jest.fn(),
          acceptUnanswered: jest.fn(),
        } as unknown as MyScheduleOperations);
      }

      expect(await screen.findByRole("button", {
        name: /Open Sunday Gathering on .*Dec 31/i,
      })).toBeInTheDocument();
    },
  );

  it("lists services as tiles with role and opens a detail view", async () => {
    const user = userEvent.setup();
    respond([occurrence()]);
    renderPage();

    expect(await screen.findByText("Director")).toBeInTheDocument();
    expect(screen.getByText("Media")).toHaveClass("text-[10px]");
    await openFirstService(user);

    expect(screen.getByRole("heading", { name: "Sunday Gathering" })).toBeInTheDocument();
    expect(screen.getAllByText("Director")).toHaveLength(2);
    expect(screen.getAllByText("Media").some((element) => element.classList.contains("text-[10px]"))).toBe(true);
    expect(screen.getByRole("tablist")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Team schedule" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Service plan" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /Schedule layout/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("menuitem", { name: "Save this service as PDF" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "View full schedule" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Save this service as PDF" }));
    expect(await screen.findByRole("dialog", { name: "PDF preview" })).toBeInTheDocument();
  });

  it("keeps the service roster selected, with full schedule and jump actions available", async () => {
    const user = userEvent.setup();
    const december19 = occurrence({
      occurrenceId: "service-19@2098-12-19",
      name: "Service on December 19",
      date: "2098-12-19",
      startsAt: "2098-12-19T15:00:00.000Z",
      serving: [
        me({ scheduleId: "schedule-19" }),
        other({ name: "Ada December 19", columnKey: "pos-camera::0" }),
      ],
    });
    const december26 = occurrence({
      occurrenceId: "service-26@2098-12-26",
      name: "Service on December 26",
      date: "2098-12-26",
      startsAt: "2098-12-26T15:00:00.000Z",
      serving: [
        me({ scheduleId: "schedule-26" }),
        other({ name: "Grace December 26", columnKey: "pos-camera::0" }),
      ],
    });
    mockGetMyTeamAssignments.mockResolvedValue({
      success: true,
      serviceTimeZone: "America/New_York",
      member: { memberId: "m1", updatedAt: STAMP },
      occurrences: [december19, december26],
    } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
    renderPage();

    await user.click(await screen.findByRole("button", { name: /Open Service on December 19/i }));
    expect(screen.getByRole("heading", { name: "Service on December 19" })).toBeInTheDocument();
    expect(screen.getByText("Ada December 19")).toBeInTheDocument();
    expect(screen.queryByText("Grace December 26")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "By date" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next service" }));
    expect(screen.getByRole("heading", { name: "Service on December 26" })).toBeInTheDocument();
    expect(screen.getByText("Grace December 26")).toBeInTheDocument();
    expect(screen.queryByText("Ada December 19")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Previous service" }));
    expect(screen.getByRole("heading", { name: "Service on December 19" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "View full schedule" }));
    expect(screen.getByRole("heading", { name: "Full schedule" })).toBeInTheDocument();
    expect(screen.getByText("Ada December 19")).toBeInTheDocument();
    expect(screen.getByText("Grace December 26")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Schedule layout" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("menuitem", { name: "Save full schedule as PDF" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Return to this service roster" }));
    expect(screen.getByText("Ada December 19")).toBeInTheDocument();
    expect(screen.queryByText("Grace December 26")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Jump to service" }));
    const jumpDialog = screen.getByRole("dialog", { name: "Jump to service" });
    await user.click(within(jumpDialog).getByRole("combobox", { name: /^Service/ }));
    await user.click(screen.getByRole("option", { name: /Service on December 26/ }));
    await user.click(within(jumpDialog).getByRole("button", { name: "Go to service" }));
    expect(screen.getByRole("heading", { name: "Service on December 26" })).toBeInTheDocument();
    expect(screen.getByText("Grace December 26")).toBeInTheDocument();
    expect(screen.queryByText("Ada December 19")).not.toBeInTheDocument();
  });

  it("uses the compact Organize toggle and switches the actual My Schedule grouping", async () => {
    const user = userEvent.setup();
    respond([
      occurrence(),
      ...[13, 20, 27].map((day) => occurrence({
        occurrenceId: `extra@2099-09-${day}`,
        date: `2099-09-${day}`,
        startsAt: `2099-09-${day}T15:00:00.000Z`,
        name: `Extra service ${day}`,
      })),
    ]);
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Filters and organize" }));
    const organize = screen.getByRole("group", { name: "Organize services" });
    expect(within(organize).getByRole("button", { name: "By month" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: "September 2099" })).toBeInTheDocument();

    await user.click(within(organize).getByRole("button", { name: "By service" }));
    expect(within(organize).getByRole("button", { name: "By service" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: "Sunday Gathering" })).toBeInTheDocument();
  });

  it("keeps the normal application Menu and removes volunteer page navigation", async () => {
    const user = userEvent.setup();
    respond([]);
    renderPage();

    expect(screen.getByRole("heading", { name: "My schedule" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Volunteer pages" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("volunteer-desktop-sidebar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("volunteer-mobile-bottom-navigation")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    expect(await screen.findByRole("dialog", { name: "Menu" })).toBeInTheDocument();
  });

  describe("accept pending", () => {
    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    const result = (overrides = {}) => ({
      success: true,
      newlyAccepted: 1,
      alreadyAccepted: 1,
      alreadyDeclined: 1,
      skipped: 0,
      failedScheduleCount: 0,
      schedules: [],
      authorizationChanged: false,
      hasMore: false,
      nextCursor: null,
      ...overrides,
    });

    it("counts only upcoming primary pending assignments and waits for the server before refreshing", async () => {
      const user = userEvent.setup();
      const assigned = occurrence({
        serving: [
          me(),
          me({ columnKey: "pos-director::1", response: "accepted" }),
          me({ columnKey: "pos-director::2", response: "declined" }),
          me({ columnKey: "pos-director::3", isPrimary: false }),
        ],
      });
      const accepted = occurrence({
        serving: [
          me({ response: "accepted" }),
          me({ columnKey: "pos-director::1", response: "accepted" }),
          me({ columnKey: "pos-director::2", response: "declined" }),
          me({ columnKey: "pos-director::3", isPrimary: false }),
        ],
      });
      mockGetMyTeamAssignments
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: STAMP },
          occurrences: [assigned],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>)
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: STAMP },
          occurrences: [accepted],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      let resolveRequest: ((value: Awaited<ReturnType<typeof acceptPendingMyAssignments>>) => void) | undefined;
      mockAcceptPendingMyAssignments.mockReturnValue(
        new Promise((resolve) => { resolveRequest = resolve; }),
      );
      renderPage();

      expect(await screen.findByText("You have 1 assignment waiting for a response.")).toBeInTheDocument();
      const acceptAll = screen.getByRole("button", { name: /Accept remaining assignments/i });
      await user.click(acceptAll);

      expect(acceptAll).toBeDisabled();
      expect(screen.getByRole("status")).toHaveTextContent(/Accepting your pending assignments/i);
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(1);
      await openFirstService(user);
      expect(screen.getByRole("button", { name: /^Accept Director/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Decline Director/ })).toBeInTheDocument();
      expect(screen.getAllByText("Accepted")).toHaveLength(1);

      await act(async () => {
        resolveRequest?.(result() as Awaited<ReturnType<typeof acceptPendingMyAssignments>>);
      });

      expect(await screen.findAllByText("Accepted")).toHaveLength(2);
      expect(mockAcceptPendingMyAssignments).toHaveBeenCalledWith("church-1", undefined, expect.objectContaining({
        start: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        end: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      }));
    });

    it("continues paging when a background refresh runs during acceptance", async () => {
      jest.useFakeTimers({ doNotFake: ["performance"] });
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const accepted = occurrence({ serving: [me({ response: "accepted" }), other()] });
      mockGetMyTeamAssignments
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: STAMP },
          occurrences: [occurrence()],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>)
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: STAMP },
          occurrences: [occurrence()],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>)
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: STAMP },
          occurrences: [accepted],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      const firstPage = deferred<Awaited<ReturnType<typeof acceptPendingMyAssignments>>>();
      const secondPage = deferred<Awaited<ReturnType<typeof acceptPendingMyAssignments>>>();
      mockAcceptPendingMyAssignments
        .mockReturnValueOnce(firstPage.promise)
        .mockReturnValueOnce(secondPage.promise);
      renderPage();

      await screen.findByText("You have 1 assignment waiting for a response.");
      await user.click(screen.getByRole("button", { name: /Accept remaining assignments/i }));
      expect(mockAcceptPendingMyAssignments).toHaveBeenCalledTimes(1);

      const visibility = jest
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("hidden");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      visibility.mockReturnValue("visible");
      jest.advanceTimersByTime(60_000);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      visibility.mockRestore();

      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("button", { name: /Accepting/i })).toBeDisabled();

      await act(async () => {
        firstPage.resolve(result({
          newlyAccepted: 1,
          hasMore: true,
          nextCursor: "schedule-2",
        }) as Awaited<ReturnType<typeof acceptPendingMyAssignments>>);
      });
      expect(mockAcceptPendingMyAssignments).toHaveBeenNthCalledWith(
        2,
        "church-1",
        "schedule-2",
        expect.objectContaining({ start: expect.any(String), end: expect.any(String) }),
      );

      await act(async () => {
        secondPage.resolve(result({ newlyAccepted: 1 }) as Awaited<ReturnType<typeof acceptPendingMyAssignments>>);
      });
      expect(await screen.findByRole("status")).toHaveTextContent(
        "Accepted 2 assignments.",
      );
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(3);
      jest.useRealTimers();
    });

    it("keeps a completed bulk response scoped to its starting month and refreshes the new month", async () => {
      jest.useFakeTimers({ doNotFake: ["performance"] });
      jest.setSystemTime(new Date("2099-09-01T12:00:00.000Z"));
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const september = occurrence({
        occurrenceId: "september-service@2099-09-06",
        date: "2099-09-06",
        startsAt: "2099-09-06T15:00:00.000Z",
        name: "September Gathering",
      });
      const october = occurrence({
        occurrenceId: "october-service@2099-10-06",
        date: "2099-10-06",
        startsAt: "2099-10-06T15:00:00.000Z",
        name: "October Gathering",
      });
      const pending = deferred<Awaited<ReturnType<MyScheduleOperations["acceptUnanswered"]>>>();
      const operations: MyScheduleOperations = {
        load: jest.fn(async (range) => ({
          success: true,
          member: { memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP },
          serviceTimeZone: "UTC",
          occurrences: range?.start === "2099-10-01" ? [october] : [september],
        })),
        respond: jest.fn(),
        saveBlockouts: jest.fn(),
        acceptUnanswered: jest.fn(() => pending.promise),
      };
      renderPersonalPage(operations);

      await screen.findByRole("button", { name: /Open September Gathering/i });
      await user.click(screen.getByRole("button", { name: "Accept remaining assignments" }));
      expect(operations.acceptUnanswered).toHaveBeenCalledWith(undefined, {
        start: "2099-09-01",
        end: "2099-09-30",
      });

      await user.click(screen.getByRole("button", { name: "Next period" }));
      await screen.findByRole("button", { name: /Open October Gathering/i });
      expect(screen.queryByRole("button", { name: /Open September Gathering/i })).not.toBeInTheDocument();

      await act(async () => {
        pending.resolve(result() as Awaited<ReturnType<MyScheduleOperations["acceptUnanswered"]>>);
      });
      await waitFor(() => expect(operations.load).toHaveBeenCalledTimes(3));
      expect(operations.load).toHaveBeenLastCalledWith(
        { start: "2099-10-01", end: "2099-10-31" },
        undefined,
        { summary: true, includePlanAvailability: true },
      );
      expect(screen.getByRole("button", { name: /Open October Gathering/i })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Open September Gathering/i })).not.toBeInTheDocument();
      expect(screen.queryByText("Accepted 1 assignment.")).not.toBeInTheDocument();
    });

    it("retires old acceptance UI on a church switch without blocking the new church", async () => {
      const user = userEvent.setup();
      const churchARequest = deferred<Awaited<ReturnType<typeof acceptPendingMyAssignments>>>();
      const churchBRequest = deferred<Awaited<ReturnType<typeof acceptPendingMyAssignments>>>();
      const churchAAssignments = occurrence();
      const churchBAssignments = occurrence({
        occurrenceId: `church-b@${FUTURE}`,
        name: "Church B Gathering",
      });
      const churchBAccepted = occurrence({
        occurrenceId: `church-b@${FUTURE}`,
        name: "Church B Gathering",
        serving: [me({ response: "accepted" }), other()],
      });
      mockGetMyTeamAssignments
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: STAMP },
          occurrences: [churchAAssignments],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>)
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m2", updatedAt: STAMP },
          occurrences: [churchBAssignments],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>)
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m2", updatedAt: STAMP },
          occurrences: [churchBAccepted],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      mockAcceptPendingMyAssignments
        .mockReturnValueOnce(churchARequest.promise)
        .mockReturnValueOnce(churchBRequest.promise);
      const view = renderPage();

      await screen.findByText("You have 1 assignment waiting for a response.");
      await user.click(screen.getByRole("button", { name: /Accept remaining assignments/i }));
      view.rerender(pageElement("member", "church-2"));

      await screen.findByRole("button", { name: /Open Church B Gathering/i });
      await user.click(screen.getByRole("button", { name: /Accept remaining assignments/i }));
      expect(mockAcceptPendingMyAssignments).toHaveBeenNthCalledWith(
        2,
        "church-2",
        undefined,
        expect.objectContaining({ start: expect.any(String), end: expect.any(String) }),
      );

      await act(async () => {
        churchARequest.resolve(result({ newlyAccepted: 99 }) as Awaited<ReturnType<typeof acceptPendingMyAssignments>>);
      });
      expect(screen.getByRole("status")).toHaveTextContent(/Accepting your pending assignments/i);
      expect(screen.queryByText(/Accepted 99 assignments/)).not.toBeInTheDocument();

      await act(async () => {
        churchBRequest.resolve(result({ newlyAccepted: 1 }) as Awaited<ReturnType<typeof acceptPendingMyAssignments>>);
      });

      expect(await screen.findByRole("status")).toHaveTextContent(
        "Accepted 1 assignment.",
      );
      await waitFor(() =>
        expect(screen.queryByText(/Accepting your pending assignments/i)).not.toBeInTheDocument(),
      );
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(3);
    });

    it("keeps completed pages visible after a later page fails and retries from pending work", async () => {
      const user = userEvent.setup();
      const assigned = occurrence();
      const accepted = occurrence({ serving: [me({ response: "accepted" }), other()] });
      mockGetMyTeamAssignments
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: STAMP },
          occurrences: [assigned],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>)
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: STAMP },
          occurrences: [assigned],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>)
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: STAMP },
          occurrences: [accepted],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      mockAcceptPendingMyAssignments
        .mockResolvedValueOnce(result({
          newlyAccepted: 1,
          hasMore: true,
          nextCursor: "schedule-2",
        }) as Awaited<ReturnType<typeof acceptPendingMyAssignments>>)
        .mockRejectedValueOnce(new Error("network interrupted"))
        .mockResolvedValueOnce(result({ newlyAccepted: 1 }) as Awaited<ReturnType<typeof acceptPendingMyAssignments>>);
      renderPage();

      await screen.findByText("You have 1 assignment waiting for a response.");
      await user.click(screen.getByRole("button", { name: /Accept remaining assignments/i }));
      expect(await screen.findByRole("status")).toHaveTextContent(
        /Accepted 1 assignment.*Could not confirm the remaining assignments/,
      );
      await waitFor(() =>
        expect(screen.queryByText(/Accepting your pending assignments/i)).not.toBeInTheDocument(),
      );
      expect(mockAcceptPendingMyAssignments.mock.calls).toEqual([
        ["church-1", undefined, expect.objectContaining({ start: expect.any(String), end: expect.any(String) })],
        ["church-1", "schedule-2", expect.objectContaining({ start: expect.any(String), end: expect.any(String) })],
      ]);

      await user.click(screen.getByRole("button", { name: /Accept remaining assignments/i }));
      expect(mockAcceptPendingMyAssignments).toHaveBeenNthCalledWith(
        3,
        "church-1",
        undefined,
        expect.objectContaining({ start: expect.any(String), end: expect.any(String) }),
      );
      expect(await screen.findByRole("status")).toHaveTextContent(
        "Accepted 1 assignment.",
      );
      await waitFor(() =>
        expect(screen.queryByText(/Accepting your pending assignments/i)).not.toBeInTheDocument(),
      );
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(3);
    });

    it("does not request later pages after the page unmounts", async () => {
      const user = userEvent.setup();
      const firstPage = deferred<Awaited<ReturnType<typeof acceptPendingMyAssignments>>>();
      respond([occurrence()]);
      mockAcceptPendingMyAssignments.mockReturnValue(firstPage.promise);
      const view = renderPage();

      await screen.findByText("You have 1 assignment waiting for a response.");
      await user.click(screen.getByRole("button", { name: /Accept remaining assignments/i }));
      view.unmount();

      await act(async () => {
        firstPage.resolve(result({
          newlyAccepted: 1,
          hasMore: true,
          nextCursor: "schedule-2",
        }) as Awaited<ReturnType<typeof acceptPendingMyAssignments>>);
      });
      expect(mockAcceptPendingMyAssignments).toHaveBeenCalledTimes(1);
    });

    it("keeps the global action independent of search filters and summarizes partial completion", async () => {
      const user = userEvent.setup();
      let current = occurrence();
      mockGetMyTeamAssignments.mockImplementation(async (_churchId, options) => {
        const query = options?.search?.toLowerCase();
        return {
          success: true,
          member: { memberId: "m1", updatedAt: STAMP },
          occurrences: query
            ? [current].filter((item) => `${item.name} ${item.serving.map((slot) => slot.positionName).join(" ")}`.toLowerCase().includes(query))
              .map((item) => ({ ...item, serving: item.serving.filter((slot) => slot.isMe), plan: null, plans: [], hasPlan: false }))
            : [current],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>;
      });
      mockAcceptPendingMyAssignments.mockImplementation(async () => {
        current = occurrence({ serving: [me({ response: "accepted" }), other()] });
        return result({
          newlyAccepted: 1,
          alreadyAccepted: 1,
          alreadyDeclined: 1,
          skipped: 1,
          failedScheduleCount: 1,
        }) as Awaited<ReturnType<typeof acceptPendingMyAssignments>>;
      });
      renderPage();

      expect(await screen.findByText("You have 1 assignment waiting for a response.")).toBeInTheDocument();
      const search = screen.getByLabelText(/Search/i);
      await user.type(search, "director");
      expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
      await user.clear(search);
      await user.type(search, "not a service");
      expect(await screen.findByText("Nothing matches that search.")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: /Accept remaining assignments/i }));

      expect(mockAcceptPendingMyAssignments).toHaveBeenCalledWith("church-1", undefined, expect.objectContaining({
        start: expect.any(String),
        end: expect.any(String),
      }));
      expect(await screen.findByRole("status")).toHaveTextContent(/Some assignments couldn't be processed/i);
      expect(screen.getByRole("status")).toHaveTextContent(/already accepted/i);
      expect(screen.getByRole("status")).toHaveTextContent(/declined and left unchanged/i);
      expect(screen.getByRole("status")).toHaveTextContent(/retry/i);
      expect(await screen.findByText("Accepted")).toBeInTheDocument();
    });

    it("does not show the bulk action for past, answered, or shadow-only slots", async () => {
      respond([
        occurrence({
          serving: [
            me({ response: "accepted" }),
            me({ columnKey: "shadow", isPrimary: false }),
          ],
        }),
        occurrence({
          occurrenceId: `service-1@${PAST}`,
          startsAt: PAST,
          date: PAST.slice(0, 10),
        }),
      ]);
      renderPage();

      await screen.findByRole("button", { name: /Open Sunday Gathering/i });
      expect(screen.queryByRole("button", { name: /Accept remaining assignments/i })).not.toBeInTheDocument();
      expect(mockAcceptPendingMyAssignments).not.toHaveBeenCalled();
    });

    it("preserves an open time-off edit while refreshing assignments after acceptance", async () => {
      const user = userEvent.setup();
      const existing = { startDate: "2099-09-06", endDate: "2099-09-06", notes: "Existing" };
      const serverUpdate = {
        startDate: "2099-11-20",
        endDate: "2099-11-20",
        notes: "Added elsewhere",
      };
      mockGetMyTeamAssignments
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: STAMP, blockoutDates: [existing] },
          occurrences: [occurrence()],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>)
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: "newer", blockoutDates: [existing, serverUpdate] },
          occurrences: [occurrence({ serving: [me({ response: "accepted" }), other()] })],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      mockAcceptPendingMyAssignments.mockResolvedValue(result());
      renderPage();

      await user.click(await screen.findByRole("button", { name: /Time off/i }));
      await user.click(screen.getByRole("button", { name: /Remove blockout/i }));
      expect(screen.getByRole("button", { name: /Save time off/i })).toBeEnabled();

      await user.click(screen.getByRole("button", { name: /Accept remaining assignments/i }));

      expect(await screen.findByText(/Accepted 1 assignment/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Save time off/i })).toBeDisabled();
      expect(screen.getByText(/Your saved information changed elsewhere/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Remove blockout/i })).not.toBeInTheDocument();
    });

    it("keeps an open time-off note editor on the personal link through an assignment refresh", async () => {
      const user = userEvent.setup();
      const existing = { startDate: "2099-09-06", endDate: "2099-09-06" };
      const savedElsewhere = {
        startDate: "2099-11-20",
        endDate: "2099-11-20",
        notes: "Administrator saved dates",
      };
      const operations: MyScheduleOperations = {
        load: jest.fn()
          .mockResolvedValueOnce({
            success: true,
            member: { memberId: "m1", updatedAt: STAMP, blockoutDates: [existing] },
            occurrences: [occurrence()],
          })
          .mockResolvedValueOnce({
            success: true,
            member: { memberId: "m1", updatedAt: "newer", blockoutDates: [existing, savedElsewhere] },
            occurrences: [occurrence({ serving: [me({ response: "accepted" }), other()] })],
          }),
        respond: jest.fn(),
        saveBlockouts: jest.fn(),
        acceptUnanswered: jest.fn().mockResolvedValue(result()),
      };
      renderPersonalPage(operations);

      await user.click(await screen.findByRole("button", { name: /Time off/i }));
      await user.click(screen.getByRole("button", { name: /Edit time off/i }));
      await user.click(screen.getByRole("button", { name: /Accept remaining assignments/i }));

      expect(await screen.findByText(/Accepted 1 assignment/i)).toBeInTheDocument();
      await user.type(screen.getByRole("textbox", { name: /Notes/i }), "Volunteer unsaved dates");
      expect(screen.getByText(/Your saved information changed elsewhere/)).toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: /Notes/i })).toHaveValue("Volunteer unsaved dates");
      expect(screen.getByRole("button", { name: /Save time off/i })).toBeDisabled();
    });
  });

  it("shows the full schedule table with the viewer highlighted", async () => {
    const user = userEvent.setup();
    respond([occurrence()]);
    renderPage();

    await openFirstService(user);
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "View full schedule" }));
    await user.click(
      within(screen.getByRole("group", { name: "Schedule layout" }))
        .getByRole("button", { name: "Grid" }),
    );

    const scheduleTable = within(screen.getByRole("table"));
    expect(scheduleTable.getByText("Kevin Cheddar")).toBeInTheDocument();
    expect(scheduleTable.getByText("Ada R.")).toBeInTheDocument();
    expect(scheduleTable.getByText("Director")).toBeInTheDocument();
    expect(scheduleTable.getByText("Camera")).toBeInTheDocument();
  });

  it("shows the current service roster in expandable team sections and finds collapsed teams", async () => {
    const user = userEvent.setup();
    respond([occurrence({
      serving: [
        me(),
        other(),
        other({
          teamId: "team-worship",
          teamName: "Worship",
          positionId: "pos-keys",
          positionName: "Keyboard player",
          columnKey: "pos-keys::0",
          name: "Mira Longname",
        }),
      ],
    })]);
    renderPage();
    await openFirstService(user);

    expect(screen.getByRole("tab", { name: "Team schedule" })).toBeInTheDocument();
    const roster = screen.getByRole("region", { name: "Team schedule" });
    expect(within(roster).getByText("Director")).toBeInTheDocument();
    expect(within(roster).getByText("Kevin Cheddar")).toBeInTheDocument();
    expect(within(roster).getByText("You")).toBeInTheDocument();
    expect(within(roster).queryByText("Keyboard player")).not.toBeInTheDocument();

    await user.type(within(roster).getByRole("textbox", { name: /Search team schedule:/i }), "Mira");
    expect(within(roster).getByText("Keyboard player")).toBeInTheDocument();
    expect(within(roster).getByRole("button", { name: /Worship.*1 assignment/i })).toHaveAttribute("aria-expanded", "true");
    expect(within(roster).queryByText("Director")).not.toBeInTheDocument();

    await user.clear(within(roster).getByRole("textbox", { name: /Search team schedule:/i }));
    await user.click(within(roster).getByRole("button", { name: /Worship.*1 assignment/i }));
    expect(within(roster).getByText("Keyboard player")).toBeInTheDocument();
    expect(within(roster).getByText("Director")).toBeInTheDocument();
  });

  it("filters the service roster by team", async () => {
    const user = userEvent.setup();
    respond([occurrence({
      serving: [
        me(),
        other({ teamId: "team-worship", teamName: "Worship", positionName: "Keys", columnKey: "keys::0" }),
      ],
    })]);
    renderPage();
    await openFirstService(user);

    await user.click(screen.getByRole("combobox", { name: /Team:/i }));
    await user.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Worship" }));
    expect(screen.getByRole("button", { name: /Worship.*1 assignment/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Media.*2 assignments/i })).not.toBeInTheDocument();
  });

  it.each([
    [null, "No order of service is set for this date yet."],
    [{ planId: "empty", name: "Saved", sections: [{ name: "Welcome", elements: [] }] },
      "This service plan has no items yet."],
  ] as const)("distinguishes missing and empty service plans (%s)", async (plan, message) => {
    const user = userEvent.setup();
    respond([occurrence({ plan })]);
    renderPage();
    await openFirstService(user);
    await user.click(screen.getByRole("tab", { name: "Service plan" }));
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it("reports a failed service plan read and retries that occurrence", async () => {
    const user = userEvent.setup();
    const summary = occurrence({ hasPlan: true, plan: null, plans: [], serving: [me()] });
    const roster = occurrence({ hasPlan: true, plan: null, plans: [], serving: [me(), other()] });
    const plan = occurrence({
      hasPlan: true,
      serving: [me()],
      plan: {
        planId: "selected-plan",
        name: "Saved plan",
        sections: [{ name: "Worship", elements: [{ title: "Retryable Plan Song" }] }],
      },
    });
    let planReadCount = 0;
    const operations: MyScheduleOperations = {
      load: jest.fn(async (_range, _occurrenceId, options) => {
        if (options?.summary) return { success: true, member: { memberId: "m1", updatedAt: STAMP }, occurrences: [summary], serviceTimeZone: "UTC" };
        if (options?.detail === "roster") return { success: true, member: { memberId: "m1", updatedAt: STAMP }, occurrences: [roster], serviceTimeZone: "UTC" };
        if (options?.detail === "plan") {
          planReadCount += 1;
          if (planReadCount === 1) throw new Error("Offline");
          return { success: true, member: { memberId: "m1", updatedAt: STAMP }, occurrences: [plan], serviceTimeZone: "UTC" };
        }
        return { success: true, member: { memberId: "m1", updatedAt: STAMP }, occurrences: [summary], serviceTimeZone: "UTC" };
      }),
      respond: jest.fn(),
      saveBlockouts: jest.fn(),
      acceptUnanswered: jest.fn(),
    } as unknown as MyScheduleOperations;
    renderPersonalPage(operations);
    await openFirstService(user);
    await waitFor(() => expect(operations.load).toHaveBeenCalledWith(undefined, summary.occurrenceId, {
      detail: "roster", scheduleId: "sched-1",
    }));
    await user.click(screen.getByRole("tab", { name: "Service plan" }));
    expect(await screen.findByText(/Could not check for a service plan/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Retryable Plan Song")).toBeInTheDocument();
    expect(planReadCount).toBe(2);
  });

  it("shows live plan loading and retries a failed request while keeping permitted content", async () => {
    const user = userEvent.setup();
    const refresh = jest.fn();
    const flow = { snapshot: null, error: "", loading: true, connection: "connecting" as const, revoked: false, refresh };
    mockUsePublicServiceFlow.mockReturnValue(flow);
    respond([occurrence({ plan: {
      planId: "published",
      name: "Shared",
      published: true,
      publicUrls: { team: "https://example.test/services/team-token" },
      sections: [{ name: "Songs", elements: [{ title: "Opening song" }] }],
    } })]);
    const view = renderPage();
    await openFirstService(user);
    await user.click(screen.getByRole("tab", { name: "Service plan" }));
    expect(screen.getByText(/Loading service plan/)).toBeInTheDocument();
    expect(screen.queryByText(/No order of service/)).not.toBeInTheDocument();

    mockUsePublicServiceFlow.mockReturnValue({ ...flow, loading: false, error: "Offline" });
    view.rerender(pageElement());
    expect(screen.getByText(/Could not load the latest service plan/)).toBeInTheDocument();
    expect(screen.getByText("Opening song")).toBeInTheDocument();
    expect(screen.queryByText(/No order of service/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(refresh).toHaveBeenCalledWith(true);
  });

  it("opens the service plan tab with the public service plan chrome", async () => {
    const user = userEvent.setup();
    respond([
      occurrence({
        plan: {
          planId: "plan-1",
          name: "Sunday Gathering",
          published: false,
          sections: [
            {
              name: "Worship",
              elements: [
                {
                  type: "song",
                  title: "Great Is Thy Faithfulness",
                  startTime: "",
                  durationSeconds: 300,
                },
              ],
            },
          ],
        },
      }),
    ]);
    renderPage();

    await openFirstService(user);
    await user.click(screen.getByRole("tab", { name: /^Service plan$/i }));

    expect(screen.getByText("Great Is Thy Faithfulness")).toBeInTheDocument();
    expect(screen.getByText("Worship")).toBeInTheDocument();
  });

  it("lets a volunteer choose each saved plan for one combined service occurrence", async () => {
    const user = userEvent.setup();
    const plans = [
      {
        planId: "plan-worship",
        serviceId: "worship",
        name: "Worship plan",
        published: false,
        sections: [{ name: "Songs", elements: [{ type: "song", title: "First service song", startTime: "", durationSeconds: 180 }] }],
      },
      {
        planId: "plan-evening",
        serviceId: "evening",
        name: "Evening plan",
        published: true,
        publicUrls: { team: "https://example.test/#/services/evening-token" },
        sections: [{ name: "Response", elements: [{ type: "song", title: "Second service song", startTime: "", durationSeconds: 210 }] }],
      },
    ];
    respond([occurrence({
      occurrenceId: "group:combined@2099-09-06",
      serviceIds: ["worship", "evening"],
      plans,
      plan: plans[0],
    })]);
    renderPage();

    expect((await screen.findAllByRole("button", { name: /Open Sunday Gathering/i })).length).toBe(1);
    await openFirstService(user);
    await user.click(screen.getByRole("tab", { name: /^Service plan$/i }));
    expect(screen.getByText("First service song")).toBeInTheDocument();
    expect(mockUsePublicServiceFlow).toHaveBeenLastCalledWith("");

    await user.click(screen.getByRole("combobox", { name: /Service plan/i }));
    await user.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Evening plan" }));

    expect(screen.getByText("Second service song")).toBeInTheDocument();
    expect(screen.queryByText("First service song")).not.toBeInTheDocument();
    expect(mockUsePublicServiceFlow).toHaveBeenLastCalledWith("evening-token");
  });

  it("offers view and copy for a published public service plan", async () => {
    const user = userEvent.setup();
    respond([
      occurrence({
        plan: {
          planId: "plan-1",
          name: "Sunday Gathering",
          published: true,
          publicUrls: {
            team: "https://example.test/#/services/team-token",
            general: "https://example.test/#/services/general-token",
          },
          sections: [
            {
              name: "Worship",
              elements: [
                {
                  type: "song",
                  title: "Amazing Grace",
                  startTime: "",
                  durationSeconds: 0,
                },
              ],
            },
          ],
        },
      }),
    ]);
    renderPage();

    await openFirstService(user);
    await user.click(screen.getByRole("tab", { name: /^Service plan$/i }));

    expect(
      screen.getByRole("button", { name: /Copy detailed view link/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /View detailed view/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Copy simple view link/i }),
    ).toBeInTheDocument();
  });

  it("navigates between services with previous and next", async () => {
    const user = userEvent.setup();
    const later = "2099-09-13T15:00:00.000Z";
    respond([
      occurrence(),
      occurrence({
        occurrenceId: `service-2@${later}`,
        serviceIds: ["service-2"],
        name: "Evening Service",
        date: later.slice(0, 10),
        startsAt: later,
        serving: [me({ positionName: "Camera - Roving" })],
      }),
    ]);
    renderPage();

    await openFirstService(user);
    expect(screen.getByRole("heading", { name: "Sunday Gathering" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Next service/i }));
    expect(screen.getByRole("heading", { name: "Evening Service" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Accept Camera - Roving.*Media/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Previous service/i }));
    expect(screen.getByRole("heading", { name: "Sunday Gathering" })).toBeInTheDocument();
  });

  it("searches across people, positions, and plan items", async () => {
    const user = userEvent.setup();
    const searchable: MyScheduleOccurrence[] = [
      occurrence({
        plan: {
          planId: "plan-1",
          name: "Sunday",
          sections: [
            {
              name: "Worship",
              elements: [
                {
                  type: "song",
                  title: "Amazing Grace",
                  startTime: "",
                  durationSeconds: 0,
                },
              ],
            },
          ],
        },
      }),
      occurrence({
        occurrenceId: `service-2@${FUTURE}`,
        serviceIds: ["service-2"],
        name: "Evening Service",
        serving: [me({ positionName: "Camera - Roving" })],
      }),
    ];
    respond(searchable);
    mockGetMyTeamAssignments.mockImplementation(async (_churchId, options) => {
      const term = options?.search?.toLowerCase() || "";
      const matches = searchable.filter((item) => [
        item.name,
        ...item.serving.flatMap((person) => [person.name, person.teamName, person.positionName]),
        ...(item.plan?.sections || []).flatMap((section) => section.elements.map((element) => element.title)),
      ].join(" ").toLowerCase().includes(term));
      return { success: true, member: { memberId: "m1", updatedAt: STAMP }, occurrences: options?.search
        ? matches.map((item) => ({ ...item, serving: item.serving.filter((person) => person.isMe), plan: null, plans: [], hasPlan: Boolean(item.plan) }))
        : searchable } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>;
    });
    renderPage();

    await screen.findByRole("button", { name: /Open Sunday Gathering/i });
    const search = screen.getByLabelText(/Search/i);
    await user.type(search, "ada");
    expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open Evening Service/i })).not.toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "camera - roving");
    expect(await screen.findByRole("button", { name: /Open Evening Service/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open Sunday Gathering/i })).not.toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "amazing grace");
    expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open Evening Service/i })).not.toBeInTheDocument();
  });

  it.each([
    ["accepted", "Accept", "Accepted"],
    ["declined", "Decline", "Declined"],
  ] as const)("shows an individual %s response confirmed while searching", async (_response, action, expectedStatus) => {
    const user = userEvent.setup();
    let current = responseOccurrence();
    mockGetMyTeamAssignments.mockImplementation(async (_churchId, options) => {
      const query = options?.search?.toLowerCase();
      return {
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: query
          ? [current].filter((item) => `${item.name} ${item.serving.map((slot) => slot.positionName).join(" ")}`.toLowerCase().includes(query))
            .map((item) => ({ ...item, serving: item.serving.filter((slot) => slot.isMe), plan: null, plans: [], hasPlan: false }))
          : [current],
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>;
    });
    mockRespondToMyAssignment.mockImplementation(async (_churchId, body) => {
      current = responseOccurrence({ serving: [me({ response: body.response }), other()] });
      return { success: true, response: body.response } as Awaited<ReturnType<typeof respondToMyAssignment>>;
    });
    renderPage();

    const search = await screen.findByRole("textbox", { name: /Search/i });
    await user.type(search, "director");
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${action} Director`, "i") }));

    expect(await screen.findByText(expectedStatus)).toBeInTheDocument();
    expect(screen.queryByText("You have 1 assignment waiting for a response.")).not.toBeInTheDocument();
    expect(mockRespondToMyAssignment).toHaveBeenCalledTimes(1);
  });

  it("keeps a confirmed response when an older in-flight server search returns", async () => {
    const user = userEvent.setup();
    const searchResult = deferred<Awaited<ReturnType<typeof getMyTeamAssignments>>>();
    const responseWrite = deferred<Awaited<ReturnType<typeof respondToMyAssignment>>>();
    const capturedBeforeResponse = responseOccurrence();
    let searchCalls = 0;
    mockGetMyTeamAssignments.mockImplementation(async (_churchId, options) => {
      if (options?.search) {
        searchCalls += 1;
        return searchResult.promise;
      }
      return {
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [capturedBeforeResponse],
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>;
    });
    mockRespondToMyAssignment.mockReturnValueOnce(responseWrite.promise);
    renderPage();

    const search = await screen.findByRole("textbox", { name: /Search/i });
    await user.click(await screen.findByRole("button", { name: /Decline Director . Media/i }));
    await user.type(search, "director");
    await waitFor(() => expect(searchCalls).toBe(1));

    await act(async () => {
      responseWrite.resolve({ success: true, response: "declined" } as Awaited<ReturnType<typeof respondToMyAssignment>>);
      await responseWrite.promise;
    });
    await act(async () => {
      searchResult.resolve({
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [capturedBeforeResponse],
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      await searchResult.promise;
    });

    expect(await screen.findByText("Declined")).toBeInTheDocument();
    expect(screen.queryByText("You have 1 assignment waiting for a response.")).not.toBeInTheDocument();
    expect(mockRespondToMyAssignment).toHaveBeenCalledTimes(1);
  });

  it("ignores an older server search response after the selected range changes", async () => {
    const user = userEvent.setup();
    const current = responseOccurrence({ name: "Current month Gathering" });
    const nextMonthDate = new Date();
    nextMonthDate.setHours(12, 0, 0, 0);
    nextMonthDate.setDate(1);
    nextMonthDate.setMonth(nextMonthDate.getMonth() + 1);
    nextMonthDate.setDate(6);
    const nextStartsAt = nextMonthDate.toISOString();
    const nextMonthStart = nextStartsAt.slice(0, 7) + "-01";
    const next = occurrence({
      occurrenceId: `next-month@${nextStartsAt}`,
      name: "Next month Gathering",
      date: nextStartsAt.slice(0, 10),
      startsAt: nextStartsAt,
    });
    const staleSearch = deferred<Awaited<ReturnType<typeof getMyTeamAssignments>>>();
    let searchCalls = 0;
    mockGetMyTeamAssignments.mockImplementation(async (_churchId, options) => {
      const member = { memberId: "m1", updatedAt: STAMP };
      if (options?.search) {
        searchCalls += 1;
        if (searchCalls === 1) return staleSearch.promise;
        const result = options.start === nextMonthStart ? next : current;
        return {
          success: true,
          member,
          occurrences: [{ ...result, serving: result.serving.filter((slot) => slot.isMe), plan: null, plans: [], hasPlan: false }],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>;
      }
      const result = options?.start === nextMonthStart ? next : current;
      return { success: true, member, occurrences: [result] } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>;
    });
    renderPage();

    await screen.findByRole("button", { name: /Open Current month Gathering/i });
    await user.type(screen.getByRole("textbox", { name: /Search/i }), "gathering");
    await waitFor(() => expect(searchCalls).toBe(1));
    await user.click(screen.getByRole("button", { name: "Next period" }));
    expect(await screen.findByRole("button", { name: /Open Next month Gathering/i })).toBeInTheDocument();

    await act(async () => {
      staleSearch.resolve({
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [current],
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      await staleSearch.promise;
    });

    expect(screen.getByRole("button", { name: /Open Next month Gathering/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open Current month Gathering/i })).not.toBeInTheDocument();
    expect(searchCalls).toBeGreaterThanOrEqual(2);
  });

  it("loads a light range summary, then fetches the selected roster and plan separately", async () => {
    const user = userEvent.setup();
    const summary = occurrence({ hasPlan: true, serving: [me()], plan: null, plans: [] });
    const roster = occurrence({ hasPlan: true, serving: [me(), other()], plan: null, plans: [] });
    const plan = occurrence({ hasPlan: true, serving: [me()], plan: {
      planId: "plan-selected", name: "Selected plan", sections: [{ name: "Music", elements: [
        { type: "song", title: "Selected plan song", startTime: "", durationSeconds: 0 },
      ] }],
    } });
    const operations: MyScheduleOperations = {
      load: jest.fn(async (range, occurrenceId, options) => ({
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: options?.detail === "roster" ? [roster] : options?.detail === "plan" ? [plan] : [summary],
        ...(range ? { range } : {}),
      })),
      respond: jest.fn(), saveBlockouts: jest.fn(), acceptUnanswered: jest.fn(),
    } as unknown as MyScheduleOperations;
    renderPersonalPage(operations);

    const tile = await screen.findByRole("button", { name: /Open Sunday Gathering/i });
    expect(operations.load).toHaveBeenNthCalledWith(1,
      expect.objectContaining({ start: expect.any(String), end: expect.any(String) }), undefined,
      { summary: true, includePlanAvailability: true },
    );
    await user.click(tile);
    await waitFor(() => expect(operations.load).toHaveBeenCalledWith(undefined, summary.occurrenceId, {
      detail: "roster", scheduleId: "sched-1",
    }));
    expect(operations.load).not.toHaveBeenCalledWith(undefined, summary.occurrenceId, {
      detail: "plan", scheduleId: "sched-1",
    });
    await user.click(screen.getByRole("tab", { name: "Service plan" }));
    expect(await screen.findByText("Selected plan song")).toBeInTheDocument();
    expect(operations.load).toHaveBeenCalledWith(undefined, summary.occurrenceId, {
      detail: "plan", scheduleId: "sched-1",
    });
  });

  it("discards an in-flight plan read and reloads plan content after a successful range refresh", async () => {
    jest.useFakeTimers({ doNotFake: ["performance"] });
    jest.setSystemTime(new Date("2099-09-01T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const september = occurrence({
      occurrenceId: "september-plan@2099-09-06",
      name: "September Gathering",
      date: "2099-09-06",
      startsAt: "2099-09-06T15:00:00.000Z",
      hasPlan: true,
      serving: [me()],
      plan: null,
      plans: [],
    });
    const october = occurrence({
      occurrenceId: "october-plan@2099-10-06",
      name: "October Gathering",
      date: "2099-10-06",
      startsAt: "2099-10-06T15:00:00.000Z",
      serving: [me()],
    });
    const roster = occurrence({ ...september, serving: [me(), other()] });
    const freshPlan = occurrence({
      ...september,
      plan: { planId: "fresh-plan", name: "Fresh plan", sections: [{ name: "Music", elements: [{ title: "Fresh plan song" }] }] },
    });
    const member = { memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP };
    const stalePlanRequest = deferred<Awaited<ReturnType<MyScheduleOperations["load"]>>>();
    let planReads = 0;
    const operations: MyScheduleOperations = {
      load: jest.fn(async (range, _occurrenceId, options) => {
        if (options?.detail === "plan") {
          planReads += 1;
          if (planReads === 1) return stalePlanRequest.promise;
          return { success: true, member, occurrences: [freshPlan] };
        }
        if (options?.detail === "roster") {
          return { success: true, member, occurrences: [roster] };
        }
        return {
          success: true,
          member,
          occurrences: [range?.start === "2099-10-01" ? october : september],
        };
      }),
      respond: jest.fn(), saveBlockouts: jest.fn(), acceptUnanswered: jest.fn(),
    };
    renderPersonalPage(operations);

    await user.click(await screen.findByRole("button", { name: /Open September Gathering/i }));
    await user.click(screen.getByRole("tab", { name: "Service plan" }));
    await waitFor(() => expect(planReads).toBe(1));
    await user.click(screen.getByRole("button", { name: "Back to My Schedule" }));
    await user.click(screen.getByRole("button", { name: "Next period" }));
    await screen.findByRole("button", { name: /Open October Gathering/i });

    await act(async () => {
      stalePlanRequest.resolve({
        success: true,
        member,
        occurrences: [occurrence({ ...september, plan: { planId: "stale-plan", name: "Stale plan", sections: [{ name: "Music", elements: [{ title: "Stale plan song" }] }] } })],
      });
      await stalePlanRequest.promise;
    });
    expect(screen.queryByText("Stale plan song")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Previous period" }));
    await user.click(await screen.findByRole("button", { name: /Open September Gathering/i }));
    await user.click(screen.getByRole("tab", { name: "Service plan" }));
    expect(await screen.findByText("Fresh plan song")).toBeInTheDocument();
    expect(screen.queryByText("Stale plan song")).not.toBeInTheDocument();
    expect(planReads).toBe(2);
  });

  it("reloads full-range roster data before showing or exporting it after a summary refresh", async () => {
    jest.useFakeTimers({ doNotFake: ["performance"] });
    jest.setSystemTime(new Date("2099-09-01T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const september = occurrence({
      occurrenceId: "september-full@2099-09-06",
      name: "September Gathering",
      date: "2099-09-06",
      startsAt: "2099-09-06T15:00:00.000Z",
      serving: [me()],
      hasPlan: false,
    });
    const october = occurrence({
      occurrenceId: "october-full@2099-10-06",
      name: "October Gathering",
      date: "2099-10-06",
      startsAt: "2099-10-06T15:00:00.000Z",
      serving: [me()],
      hasPlan: false,
    });
    const serviceRoster = occurrence({ ...september, serving: [me(), other({ name: "Service teammate" })] });
    const firstFullRange = occurrence({ ...september, serving: [me(), other({ name: "First full-range teammate" })] });
    const secondFullRange = occurrence({ ...september, serving: [me(), other({ name: "Updated full-range teammate" })] });
    const member = { memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP };
    let fullRangeReads = 0;
    const operations: MyScheduleOperations = {
      load: jest.fn(async (range, _occurrenceId, options) => {
        if (options?.detail === "roster" && range) {
          fullRangeReads += 1;
          return {
            success: true,
            member,
            occurrences: [fullRangeReads === 1 ? firstFullRange : secondFullRange],
          };
        }
        if (options?.detail === "roster") {
          return { success: true, member, occurrences: [serviceRoster] };
        }
        return {
          success: true,
          member,
          occurrences: [range?.start === "2099-10-01" ? october : september],
        };
      }),
      respond: jest.fn(), saveBlockouts: jest.fn(), acceptUnanswered: jest.fn(),
    };
    renderPersonalPage(operations);

    await user.click(await screen.findByRole("button", { name: /Open September Gathering/i }));
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "View full schedule" }));
    expect(await screen.findByText("First full-range teammate")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to My Schedule" }));
    await user.click(screen.getByRole("button", { name: "Next period" }));
    await screen.findByRole("button", { name: /Open October Gathering/i });
    await user.click(screen.getByRole("button", { name: "Previous period" }));
    await user.click(await screen.findByRole("button", { name: /Open September Gathering/i }));
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "View full schedule" }));

    expect(await screen.findByText("Updated full-range teammate")).toBeInTheDocument();
    expect(screen.queryByText("First full-range teammate")).not.toBeInTheDocument();
    expect(fullRangeReads).toBe(2);
    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("menuitem", { name: "Save full schedule as PDF" })).toBeInTheDocument();
  });

  it("resets unavailable team and service filters after a successful range change", async () => {
    jest.useFakeTimers({ doNotFake: ["performance"] });
    jest.setSystemTime(new Date("2099-09-01T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const makeOccurrence = (id: string, teamId: string, teamName: string, serviceId: string, name: string) => occurrence({
      occurrenceId: `${id}@2099-${serviceId === "service-a" || serviceId === "service-b" ? "09" : "10"}-06`,
      serviceIds: [serviceId],
      name,
      date: serviceId === "service-a" || serviceId === "service-b" ? "2099-09-06" : "2099-10-06",
      startsAt: serviceId === "service-a" || serviceId === "service-b" ? "2099-09-06T15:00:00.000Z" : "2099-10-06T15:00:00.000Z",
      serving: [me({ teamId, teamName })],
    });
    const september = [
      makeOccurrence("september-a", "team-a", "Team A", "service-a", "September Service A"),
      makeOccurrence("september-b", "team-b", "Team B", "service-b", "September Service B"),
    ];
    const october = [
      makeOccurrence("october-c", "team-c", "Team C", "service-c", "October Service C"),
      makeOccurrence("october-d", "team-d", "Team D", "service-d", "October Service D"),
    ];
    const operations: MyScheduleOperations = {
      load: jest.fn(async (range) => ({
        success: true,
        member: { memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP },
        serviceTimeZone: "UTC",
        occurrences: range?.start === "2099-10-01" ? october : september,
      })),
      respond: jest.fn(),
      saveBlockouts: jest.fn(),
      acceptUnanswered: jest.fn(),
    };
    renderPersonalPage(operations);

    await screen.findByRole("button", { name: /Open September Service A/i });
    await user.click(screen.getByRole("combobox", { name: /Team/i }));
    await user.click(screen.getByRole("option", { name: "Team A" }));
    await user.click(screen.getByRole("combobox", { name: /Service/i }));
    await user.click(screen.getByRole("option", { name: "September Service A" }));
    await user.click(screen.getByRole("button", { name: "Next period" }));

    await screen.findByRole("button", { name: /Open October Service C/i });
    expect(screen.getByRole("combobox", { name: /Team/i })).toHaveTextContent("All teams");
    expect(screen.getByRole("combobox", { name: /Service/i })).toHaveTextContent("All services");
    expect(screen.getByRole("button", { name: /Open October Service D/i })).toBeInTheDocument();
    jest.useRealTimers();
  });

  it("resolves Upcoming to the month of the next personal assignment when this month is empty", async () => {
    const next = occurrence({ date: FUTURE.slice(0, 10), startsAt: FUTURE });
    const operations: MyScheduleOperations = {
      load: jest.fn(async (range, _occurrenceId, options) => {
        const occurrences = options?.upcoming || range?.start === "2099-09-01" ? [next] : [];
        return { success: true, member: { memberId: "m1", updatedAt: STAMP }, occurrences, serviceTimeZone: "UTC" };
      }),
      respond: jest.fn(), saveBlockouts: jest.fn(), acceptUnanswered: jest.fn(),
    } as unknown as MyScheduleOperations;
    renderPersonalPage(operations);

    expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
    await waitFor(() => expect(operations.load).toHaveBeenCalledWith(
      { start: "2099-09-01", end: "2099-09-30" }, undefined,
      { summary: true, includePlanAvailability: true },
    ));
  });

  it("offers retry after an Upcoming lookup fails and distinguishes a confirmed empty result", async () => {
    jest.useFakeTimers({ doNotFake: ["performance"] });
    jest.setSystemTime(new Date("2099-09-01T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    let upcomingCalls = 0;
    const operations: MyScheduleOperations = {
      load: jest.fn(async (_range, _occurrenceId, options) => {
        if (options?.upcoming) {
          upcomingCalls += 1;
          if (upcomingCalls === 1) throw new Error("Temporary lookup failure");
        }
        return { success: true, member: { memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP }, occurrences: [], serviceTimeZone: "UTC" };
      }),
      respond: jest.fn(), saveBlockouts: jest.fn(), acceptUnanswered: jest.fn(),
    };
    renderPersonalPage(operations);

    await screen.findByRole("button", { name: /Time off/i });
    const retry = await screen.findByRole("button", { name: "Retry upcoming search" });
    expect(screen.queryByText("You are not scheduled for anything coming up.")).not.toBeInTheDocument();
    expect(screen.queryByText("No upcoming assignments were found.")).not.toBeInTheDocument();
    await user.click(retry);
    expect(await screen.findByText("No upcoming assignments were found.")).toBeInTheDocument();
    expect(screen.queryByText("You are not scheduled for anything coming up.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry upcoming search" })).not.toBeInTheDocument();
    expect(upcomingCalls).toBe(2);
    jest.useRealTimers();
  });

  it("rediscovers newly published upcoming assignments after a successful resume refresh", async () => {
    jest.useFakeTimers({ doNotFake: ["performance"] });
    jest.setSystemTime(new Date("2099-09-01T12:00:00.000Z"));
    const next = occurrence({
      occurrenceId: "october-service@2099-10-06",
      name: "October Gathering",
      date: "2099-10-06",
      startsAt: "2099-10-06T15:00:00.000Z",
    });
    const member = { memberId: "m1", firstName: "Kevin", lastName: "Cheddar", churchId: "church-1", blockoutDates: [], updatedAt: STAMP };
    let assignmentPublished = false;
    let fallbackCalls = 0;
    const operations: MyScheduleOperations = {
      load: jest.fn(async (range, _occurrenceId, options) => {
        if (options?.upcoming) {
          fallbackCalls += 1;
          return { success: true, member, occurrences: assignmentPublished ? [next] : [], serviceTimeZone: "UTC" };
        }
        return {
          success: true,
          member,
          occurrences: range?.start === "2099-10-01" ? [next] : [],
          serviceTimeZone: "UTC",
        };
      }),
      respond: jest.fn(), saveBlockouts: jest.fn(), acceptUnanswered: jest.fn(),
    };
    renderPersonalPage(operations);

    expect(await screen.findByText("No upcoming assignments were found.")).toBeInTheDocument();
    assignmentPublished = true;
    await act(async () => { window.dispatchEvent(new Event("offline")); });
    jest.setSystemTime(new Date("2099-09-01T12:00:11.000Z"));
    await act(async () => { window.dispatchEvent(new Event("online")); });

    await waitFor(() => expect(fallbackCalls).toBe(2));
    expect(await screen.findByRole("button", { name: /Open October Gathering/i })).toBeInTheDocument();
    jest.useRealTimers();
  });

  it("ignores a cancelled Upcoming fallback after the volunteer selects another range", async () => {
    jest.useFakeTimers({ doNotFake: ["performance"] });
    jest.setSystemTime(new Date("2099-09-01T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const oldFallback = deferred<Awaited<ReturnType<MyScheduleOperations["load"]>>>();
    const october = occurrence({
      occurrenceId: "october-service@2099-10-06",
      name: "October Gathering",
      date: "2099-10-06",
      startsAt: "2099-10-06T15:00:00.000Z",
    });
    const november = occurrence({
      occurrenceId: "november-service@2099-11-06",
      name: "November Gathering",
      date: "2099-11-06",
      startsAt: "2099-11-06T15:00:00.000Z",
    });
    let fallbackStarted = false;
    const operations: MyScheduleOperations = {
      load: jest.fn((range, _occurrenceId, options) => {
        if (options?.upcoming) {
          fallbackStarted = true;
          return oldFallback.promise;
        }
        return Promise.resolve({
          success: true,
          member: { memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP },
          serviceTimeZone: "UTC",
          occurrences: range?.start === "2099-10-01" ? [october] : range?.start === "2099-11-01" ? [november] : [],
        });
      }),
      respond: jest.fn(), saveBlockouts: jest.fn(), acceptUnanswered: jest.fn(),
    };
    renderPersonalPage(operations);

    await screen.findByText("Looking for your next upcoming assignment.");
    expect(screen.queryByText("You are not scheduled for anything coming up.")).not.toBeInTheDocument();
    expect(fallbackStarted).toBe(true);
    await user.click(screen.getByRole("button", { name: "Next period" }));
    await screen.findByRole("button", { name: /Open October Gathering/i });
    await act(async () => {
      oldFallback.resolve({
        success: true,
        member: { memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP },
        occurrences: [november],
        serviceTimeZone: "UTC",
      });
      await oldFallback.promise;
    });

    expect(screen.getByRole("button", { name: /Open October Gathering/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open November Gathering/i })).not.toBeInTheDocument();
    jest.useRealTimers();
  });

  it("keeps past services behind a toggle so the next one is not buried", async () => {
    const earlierThisMonth = new Date(Date.now() - 60_000).toISOString();
    respond([
      occurrence({
        occurrenceId: `s@${earlierThisMonth}`,
        date: earlierThisMonth.slice(0, 10),
        startsAt: earlierThisMonth,
        name: "Old Service",
      }),
      occurrence(),
    ]);
    renderPage();

    expect(
      await screen.findByRole("button", { name: /Show 1 past service/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Open Sunday Gathering/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Open Old Service/i }),
    ).not.toBeInTheDocument();
  });

  it("shows legacy assignments with a valid date even when their time is missing", async () => {
    const user = userEvent.setup();
    respond([
      occurrence({
        occurrenceId: "legacy-service@2099-09-08",
        serviceIds: ["legacy-service"],
        name: "Legacy Dated Service",
        date: "2099-09-08",
        startsAt: "",
      }),
      occurrence(),
    ]);
    renderPage();

    expect(
      await screen.findByRole("button", { name: /Open Legacy Dated Service/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Open Sunday Gathering/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Open Legacy Dated Service/i }));
    expect(screen.getByText(/Time not available/)).toBeInTheDocument();
  });

  it("hides legacy assignments without a valid date or start time", async () => {
    respond([
      occurrence({
        occurrenceId: "legacy-service",
        serviceIds: ["legacy-service"],
        name: "Legacy Undated Service",
        date: "2026-02-30",
        startsAt: "",
      }),
      occurrence(),
    ]);
    renderPage();

    expect(await screen.findByRole("button", { name: /Open Sunday Gathering/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open Legacy Undated Service/i })).not.toBeInTheDocument();
  });

  it("explains an unlinked account rather than showing an empty list", async () => {
    respond([], null);
    renderPage();

    expect(
      await screen.findByText(/Ask an admin to link you/),
    ).toBeInTheDocument();
  });

  it("tells an admin to link themselves instead of asking an admin", async () => {
    respond([], null);
    renderPage("admin");

    // "Ask an admin" is useless advice when you are the admin, and linking is
    // something they can do themselves.
    expect(
      await screen.findByText(/Link your account to a member in Teams/),
    ).toBeInTheDocument();
  });

  it("distinguishes an empty search from an empty schedule", async () => {
    const user = userEvent.setup();
    respond([occurrence()]);
    mockGetMyTeamAssignments.mockImplementation(async (_churchId, options) => ({
      success: true,
      member: { memberId: "m1", updatedAt: STAMP },
      occurrences: options?.search ? [] : [occurrence()],
    } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>));
    renderPage();

    await screen.findByRole("button", { name: /Open Sunday Gathering/i });
    await user.click(screen.getByRole("button", { name: "Filters and organize" }));
    await user.type(screen.getByLabelText(/Search/i), "zzzz");

    expect(await screen.findByText("Nothing matches that search.")).toBeInTheDocument();
  });

  describe("time off", () => {
    afterEach(() => jest.useRealTimers());

    const away = { startDate: "2099-09-06", endDate: "2099-09-06", notes: "Away" };

    const expandTimeOff = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole("button", { name: /Time off/i }));
    };

    it("stays collapsed until asked for, so the schedule keeps the space", async () => {
      const user = userEvent.setup();
      respond([occurrence()]);
      renderPage();

      expect(
        screen.queryByRole("button", { name: /Add single day/i }),
      ).not.toBeInTheDocument();

      await expandTimeOff(user);

      expect(
        screen.getByRole("button", { name: /Add single day/i }),
      ).toBeInTheDocument();
      expect(screen.getAllByText("No upcoming time off")).toHaveLength(1);
      expect(screen.queryByRole("button", { name: /Save time off/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Discard changes/i })).not.toBeInTheDocument();
    });

    it("keeps a dirty date and notes draft through collapse and reopen", async () => {
      const user = userEvent.setup();
      const date = futureCalendarDate(3);
      const dateIso = [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0"),
      ].join("-");
      const dateValue = `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}/${date.getFullYear()}`;
      respond([occurrence()], { memberId: "m1", updatedAt: STAMP, blockoutDates: [] });
      renderPage();

      await expandTimeOff(user);
      await user.click(screen.getByRole("button", { name: "Add single day" }));
      await user.click(screen.getByRole("textbox", { name: "Day you're away" }));
      await selectCalendarDay(user, date);
      await user.type(screen.getByRole("textbox", { name: /Notes/i }), "Draft trip");

      await user.click(screen.getAllByRole("button", { name: /Time off/i })[0]);
      expect(screen.queryByRole("textbox", { name: "Day you're away" })).not.toBeInTheDocument();
      expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

      await user.click(screen.getAllByRole("button", { name: /Time off/i })[0]);
      expect(screen.getByText(formatBlockoutDateRangeLabel({ startDate: dateIso, endDate: dateIso }))).toBeInTheDocument();
      expect(screen.getByText("Draft trip")).toBeInTheDocument();
      await user.click(screen.getByRole("button", {
        name: "Edit time off: " + formatBlockoutDateRangeLabel({ startDate: dateIso, endDate: dateIso }),
      }));
      expect(screen.getByRole("textbox", { name: "Day you're away" })).toHaveValue(dateValue);
      expect(screen.getByRole("textbox", { name: /Notes/i })).toHaveValue("Draft trip");
      expect(screen.getByRole("button", { name: "Save time off" })).toBeEnabled();
      expect(mockUpdateMyBlockoutDates).not.toHaveBeenCalled();
    });

    it("keeps a dirty Time Off draft when application navigation is canceled", async () => {
      const user = userEvent.setup();
      respond([occurrence()], { memberId: "m1", updatedAt: STAMP, blockoutDates: [away] });
      renderPage();

      await expandTimeOff(user);
      await user.click(screen.getByRole("button", { name: /Remove blockout/i }));
      expect(screen.getByRole("button", { name: "Save time off" })).toBeEnabled();
      await user.click(screen.getByRole("button", { name: "Open menu" }));
      const menu = await screen.findByRole("dialog", { name: "Menu" });
      await user.click(within(menu).getByRole("link", { name: "Home" }));

      const navigationWarning = await screen.findByRole("dialog", { name: "Unsaved changes" });
      expect(screen.getByTestId("current-location")).toHaveTextContent("/my-schedule");
      await user.click(within(navigationWarning).getByRole("button", { name: "Stay" }));
      await user.keyboard("{Escape}");

      expect(screen.getByRole("button", { name: "Save time off" })).toBeEnabled();
      expect(screen.getByTestId("current-location")).toHaveTextContent("/my-schedule");
      expect(mockUpdateMyBlockoutDates).not.toHaveBeenCalled();
    it("keeps an unsaved Time Off editor through a range change and service detail", async () => {
      jest.useFakeTimers({ doNotFake: ["performance"] });
      jest.setSystemTime(new Date("2027-09-01T12:00:00.000Z"));
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const september = occurrence({
        occurrenceId: "september-service@2027-09-06",
        name: "September Gathering",
        date: "2027-09-06",
        startsAt: "2027-09-06T15:00:00.000Z",
      });
      const october = occurrence({
        occurrenceId: "october-service@2027-10-06",
        name: "October Gathering",
        date: "2027-10-06",
        startsAt: "2027-10-06T15:00:00.000Z",
      });
      const operations: MyScheduleOperations = {
        load: jest.fn(async (range) => {
          const current = range?.start === "2027-10-01" ? october : september;
          return {
            success: true,
            member: { memberId: "m1", updatedAt: STAMP, blockoutDates: [away] },
            serviceTimeZone: "UTC",
            occurrences: [current],
          };
        }),
        respond: jest.fn(),
        saveBlockouts: jest.fn(),
        acceptUnanswered: jest.fn(),
      } as unknown as MyScheduleOperations;
      renderPersonalPage(operations);

      await expandTimeOff(user);
      await user.click(screen.getByRole("button", { name: "Add single day" }));
      await user.click(screen.getByRole("textbox", { name: "Day you're away" }));
      await selectCalendarDay(user, futureCalendarDate(5));
      await user.type(screen.getByRole("textbox", { name: /Notes/i }), "Unsent family trip");
      expect(screen.getByRole("button", { name: "Save time off" })).toBeEnabled();

      await user.click(screen.getByRole("button", { name: "Next period" }));
      await screen.findByRole("button", { name: /Open October Gathering/i });
      await user.click(screen.getByRole("button", { name: /Open October Gathering/i }));
      await screen.findByRole("heading", { name: "October Gathering" });
      await user.click(screen.getByRole("button", { name: "Back to My Schedule" }));

      expect(screen.getByRole("textbox", { name: "Day you're away" })).toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: /Notes/i })).toHaveValue("Unsent family trip");
      expect(screen.getByRole("button", { name: "Save time off" })).toBeEnabled();
      jest.useRealTimers();
    });

    // Blocking a date you are already on is allowed — refusing would leave the
    // owner believing the slot is covered. Both sides see the clash instead.
    it("flags a service the member is already scheduled for", async () => {
      const user = userEvent.setup();
      respond([occurrence()], { memberId: "m1", blockoutDates: [away] });
      renderPage();

      // Visible before expanding: a clash is worth interrupting for.
      expect(await screen.findByText("1 conflict")).toBeInTheDocument();

      await expandTimeOff(user);

      const conflictList = screen.getByRole("list", {
        name: /You are scheduled on some of these dates/i,
      });
      expect(within(conflictList).getByText(/Sunday Gathering/)).toBeInTheDocument();
      expect(screen.getByText(/Your team lead sees the conflict/i)).toBeInTheDocument();
    });

    it("does not flag a blockout that misses every scheduled date", async () => {
      const user = userEvent.setup();
      respond([occurrence()], {
        memberId: "m1",
        blockoutDates: [{ startDate: "2099-10-01", endDate: "2099-10-05" }],
      });
      renderPage();

      await expandTimeOff(user);

      expect(
        screen.queryByText(/You are scheduled on some of these dates/i),
      ).not.toBeInTheDocument();
    });

    it("saves an edit and keeps what the server normalized", async () => {
      const user = userEvent.setup();
      const second = { startDate: "2099-10-01", endDate: "2099-10-05" };
      respond([occurrence()], {
        memberId: "m1",
        updatedAt: STAMP,
        blockoutDates: [away, second],
      });
      mockUpdateMyBlockoutDates.mockResolvedValue({
        success: true,
        member: { memberId: "m1", blockoutDates: [second] },
        memberSnapshot: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: [second] },
      } as unknown as Awaited<ReturnType<typeof updateMyBlockoutDates>>);
      renderPage();

      await expandTimeOff(user);
      expect(screen.queryByRole("button", { name: /Save time off/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Discard changes/i })).not.toBeInTheDocument();

      const removeButtons = screen.getAllByRole("button", {
        name: /Remove blockout/i,
      });
      await user.click(removeButtons[0]);
      const save = screen.getByRole("button", { name: /Save time off/i });
      expect(save).toBeEnabled();

      await user.click(save);

      expect(mockUpdateMyBlockoutDates).toHaveBeenCalledWith(
        "church-1",
        [second],
        STAMP,
      );
      // The conflicting entry is gone, so the header count clears.
      expect(screen.queryByText("1 conflict")).not.toBeInTheDocument();
    });

    it("locks the Time Off draft while its save is pending", async () => {
      const user = userEvent.setup();
      const saveRequest = deferred<Awaited<ReturnType<typeof updateMyBlockoutDates>>>();
      respond([occurrence()], {
        memberId: "m1",
        updatedAt: STAMP,
        blockoutDates: [away],
      });
      mockUpdateMyBlockoutDates.mockReturnValue(saveRequest.promise);
      renderPage();

      await expandTimeOff(user);
      await user.click(screen.getByRole("button", { name: /Remove blockout/i }));
      await user.click(screen.getByRole("button", { name: /Save time off/i }));

      expect(screen.getByRole("button", { name: /Add single day/i })).toBeDisabled();
      expect(screen.getByRole("button", { name: /Add date range/i })).toBeDisabled();

      await act(async () => {
        saveRequest.resolve({
          success: true,
          member: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: [] },
          memberSnapshot: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: [] },
        } as unknown as Awaited<ReturnType<typeof updateMyBlockoutDates>>);
      });
      expect(screen.queryByRole("button", { name: /^Save time off$/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Discard changes/i })).not.toBeInTheDocument();
      expect(mockUpdateMyBlockoutDates).toHaveBeenCalledTimes(1);
    });

    // A volunteer of several years would otherwise scroll past dozens of dead
    // trips to reach next summer. Hidden is not deleted: the entries go back to
    // the server untouched on the next save.
    it("hides finished trips from the editor but still saves them", async () => {
      const user = userEvent.setup();
      const over = { startDate: "2000-01-01", endDate: "2000-01-05" };
      const ahead = { startDate: "2099-10-01", endDate: "2099-10-05" };
      respond([occurrence()], {
        memberId: "m1",
        updatedAt: STAMP,
        blockoutDates: [over, ahead],
      });
      mockUpdateMyBlockoutDates.mockResolvedValue({
        success: true,
        member: { memberId: "m1", blockoutDates: [over] },
        memberSnapshot: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: [over] },
      } as unknown as Awaited<ReturnType<typeof updateMyBlockoutDates>>);
      renderPage();

      // The header counts what is ahead, not the whole history.
      expect(await screen.findByText("1 upcoming")).toBeInTheDocument();

      await expandTimeOff(user);

      // One editable row, for the upcoming trip only.
      const removeButtons = screen.getAllByRole("button", {
        name: /Remove blockout/i,
      });
      expect(removeButtons).toHaveLength(1);

      await user.click(removeButtons[0]);
      await user.click(screen.getByRole("button", { name: /Save time off/i }));

      expect(mockUpdateMyBlockoutDates).toHaveBeenCalledWith(
        "church-1",
        [over],
        STAMP,
      );
    });

    it("lets the member reveal past dates when needed", async () => {
      const user = userEvent.setup();
      const over = { startDate: "2000-01-01", endDate: "2000-01-05" };
      const ahead = { startDate: "2099-10-01", endDate: "2099-10-05" };
      respond([occurrence()], {
        memberId: "m1",
        blockoutDates: [over, ahead],
      });
      renderPage();

      await expandTimeOff(user);
      expect(screen.getByRole("button", { name: "Show past dates" })).toBeInTheDocument();
      expect(
        screen.getAllByRole("button", { name: /Remove blockout/i }),
      ).toHaveLength(1);
      expect(screen.queryByRole("button", { name: "Save time off" })).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Show past dates" }));
      expect(screen.getByText("Jan 1, 2000 – Jan 5, 2000")).toBeInTheDocument();
      expect(
        screen.getAllByRole("button", { name: /Remove blockout/i }),
      ).toHaveLength(1);
      expect(
        screen.getByRole("button", { name: "Hide past dates" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Save time off" })).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Hide past dates" }));
      expect(screen.queryByText("Jan 1, 2000 – Jan 5, 2000")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Save time off" })).not.toBeInTheDocument();
    });

    it.each([false, true])(
      "keeps an edited single-day draft removable and preserves saved dates (history: %s)",
      async (withHistory) => {
        const user = userEvent.setup();
        const saved = { startDate: "2099-11-20", endDate: "2099-11-20", notes: "Family trip" };
        const history = { startDate: "2000-01-01", endDate: "2000-01-05", notes: "Old trip" };
        const selectedDate = futureCalendarDate(3);
        const selectedRange = {
          startDate: `${selectedDate.getFullYear()}-${String(selectedDate.getMonth() + 1).padStart(2, "0")}-${String(selectedDate.getDate()).padStart(2, "0")}`,
          endDate: `${selectedDate.getFullYear()}-${String(selectedDate.getMonth() + 1).padStart(2, "0")}-${String(selectedDate.getDate()).padStart(2, "0")}`,
        };
        const initialDates = withHistory ? [saved, history] : [saved];
        respond([occurrence()], { memberId: "m1", updatedAt: STAMP, blockoutDates: initialDates });
        mockUpdateMyBlockoutDates.mockResolvedValue({
          success: true,
          member: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: withHistory ? [history] : [] },
          memberSnapshot: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: withHistory ? [history] : [] },
        } as unknown as Awaited<ReturnType<typeof updateMyBlockoutDates>>);
        renderPage();

        await expandTimeOff(user);
        await user.click(screen.getByRole("button", { name: "Add single day" }));

        expect(screen.getByRole("textbox", { name: "Day you're away" })).toBeInTheDocument();
        expect(screen.getByRole("alert")).toHaveTextContent(/complete or remove each unfinished date/i);
        expect(screen.getByRole("button", { name: "Save time off" })).toBeDisabled();
        expect(screen.getByRole("button", { name: /Remove blockout without dates/i })).toBeInTheDocument();

        await user.click(screen.getByRole("textbox", { name: "Day you're away" }));
        await selectCalendarDay(user, selectedDate);
        await user.type(screen.getByRole("textbox", { name: /Notes/i }), "Draft trip");
        const selectedLabel = formatBlockoutDateRangeLabel(selectedRange);
        await user.click(screen.getByRole("button", { name: `Remove blockout ${selectedLabel}` }));

        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Save time off" })).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: /Edit time off: Nov 20, 2099/i })).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: /Remove blockout.*Nov 20, 2099/i }));
        await user.click(screen.getByRole("button", { name: "Save time off" }));
        expect(mockUpdateMyBlockoutDates).toHaveBeenCalledWith(
          "church-1",
          withHistory ? [history] : [],
          STAMP,
        );
      },
    );

    it("says there is no upcoming time off when only history remains", async () => {
      respond([occurrence()], {
        memberId: "m1",
        blockoutDates: [{ startDate: "2000-01-01", endDate: "2000-01-05", notes: "Old trip" }],
      });
      renderPage();

      expect(await screen.findByText("No upcoming time off")).toBeInTheDocument();
    });

    it("adds, edits and saves one single date without duplicating entries", async () => {
      const user = userEvent.setup();
      const existing = { startDate: "2099-11-20", endDate: "2099-11-20", notes: "Family trip" };
      const firstDate = futureCalendarDate(3);
      const editedDate = futureCalendarDate(4);
      const toPlainDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      const added = { startDate: toPlainDate(editedDate), endDate: toPlainDate(editedDate), notes: "Updated trip" };
      respond([occurrence()], { memberId: "m1", updatedAt: STAMP, blockoutDates: [existing] });
      mockUpdateMyBlockoutDates.mockResolvedValue({
        success: true,
        member: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: [existing, added] },
        memberSnapshot: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: [existing, added] },
      } as unknown as Awaited<ReturnType<typeof updateMyBlockoutDates>>);
      renderPage();

      await expandTimeOff(user);
      await user.click(screen.getByRole("button", { name: "Add single day" }));
      expect(screen.getByRole("button", { name: /^Time off/i })).toHaveTextContent("1 upcoming");
      await user.click(screen.getByRole("textbox", { name: "Day you're away" }));
      await selectCalendarDay(user, firstDate);
      expect(screen.getByRole("button", { name: /^Time off/i })).toHaveTextContent("2 upcoming");

      expect(screen.getByRole("textbox", { name: "Day you're away" })).toHaveValue(
        `${String(firstDate.getMonth() + 1).padStart(2, "0")}/${String(firstDate.getDate()).padStart(2, "0")}/${firstDate.getFullYear()}`,
      );
      await user.click(screen.getByRole("textbox", { name: "Day you're away" }));
      await selectCalendarDay(user, editedDate);
      await user.type(screen.getByRole("textbox", { name: /Notes/i }), "Updated trip");
      await user.click(screen.getByRole("button", { name: "Save time off" }));

      expect(mockUpdateMyBlockoutDates).toHaveBeenCalledWith("church-1", [existing, added], STAMP);
      expect(mockUpdateMyBlockoutDates.mock.calls[0][1]).toHaveLength(2);
    });

    it("edits a saved intake-form date range without changing its dates or duplicating it", async () => {
      const user = userEvent.setup();
      const imported = {
        startDate: "2099-10-01",
        endDate: "2099-10-05",
        notes: "Imported from availability form",
      };
      const updated = { ...imported, notes: "Updated travel note" };
      respond([occurrence()], { memberId: "m1", updatedAt: STAMP, blockoutDates: [imported] });
      mockUpdateMyBlockoutDates.mockResolvedValue({
        success: true,
        member: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: [updated] },
        memberSnapshot: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: [updated] },
      } as unknown as Awaited<ReturnType<typeof updateMyBlockoutDates>>);
      renderPage();

      await expandTimeOff(user);
      expect(screen.getByText(formatBlockoutDateRangeLabel(imported))).toBeInTheDocument();
      expect(screen.getByText(imported.notes)).toBeInTheDocument();
      await user.click(screen.getByRole("button", {
        name: `Edit time off: ${formatBlockoutDateRangeLabel(imported)}`,
      }));

      expect(screen.getByRole("textbox", { name: "Dates you're away" })).toBeInTheDocument();
      const notes = screen.getByRole("textbox", { name: /Notes/i });
      expect(notes).toHaveValue(imported.notes);
      await user.clear(notes);
      await user.type(notes, updated.notes);
      await user.click(screen.getByRole("button", { name: "Save time off" }));

      expect(mockUpdateMyBlockoutDates).toHaveBeenCalledWith("church-1", [updated], STAMP);
      expect(mockUpdateMyBlockoutDates.mock.calls[0][1]).toHaveLength(1);
    });

    it("keeps a partially completed date range visible and blocks saving until complete", async () => {
      const user = userEvent.setup();
      const start = futureCalendarDate(3);
      const end = futureCalendarDate(5);
      respond([occurrence()], { memberId: "m1", updatedAt: STAMP, blockoutDates: [] });
      mockUpdateMyBlockoutDates.mockResolvedValue({
        success: true,
        member: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: [] },
        memberSnapshot: { memberId: "m1", updatedAt: "2099-02-02T00:00:00.000Z", blockoutDates: [] },
      } as unknown as Awaited<ReturnType<typeof updateMyBlockoutDates>>);
      renderPage();

      await expandTimeOff(user);
      await user.click(screen.getByRole("button", { name: "Add date range" }));
      await user.click(screen.getByRole("textbox", { name: "Dates you're away" }));
      await selectCalendarDay(user, start);

      expect(screen.getByRole("textbox", { name: "Dates you're away" })).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(/complete or remove each unfinished date/i);
      expect(screen.getByRole("button", { name: "Save time off" })).toBeDisabled();

      await user.keyboard("{Escape}");
      await user.click(screen.getByRole("button", { name: /^Time off/i }));
      expect(screen.getByRole("button", { name: /^Time off/i })).toHaveTextContent("No upcoming time off");
      expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: /^Time off/i }));
      expect(screen.getByRole("textbox", { name: "Dates you're away" })).toBeInTheDocument();

      if (!screen.queryByRole("dialog")) {
        await user.click(screen.getByRole("button", { name: "Open date range calendar" }));
      }
      await selectCalendarDay(user, end);
      expect(screen.getByRole("textbox", { name: "Dates you're away" })).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save time off" })).toBeEnabled();
      expect(screen.getByRole("button", { name: /^Time off/i })).toHaveTextContent("1 upcoming");
      await user.click(screen.getByRole("button", { name: "Save time off" }));

      const expectedDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      expect(mockUpdateMyBlockoutDates).toHaveBeenCalledWith("church-1", [{
        startDate: expectedDate(start), endDate: expectedDate(end),
      }], STAMP);
    });

    // Time off is collapsed by default, so without this the page contradicts
    // itself: the schedule shows you serving and nothing says you are away.
    it("marks a scheduled service the member has blocked out", async () => {
      const user = userEvent.setup();
      respond([occurrence()], { memberId: "m1", blockoutDates: [away] });
      renderPage();

      expect(
        await screen.findByRole("button", {
          name: /Open Sunday Gathering.*blocked out/i,
        }),
      ).toBeInTheDocument();

      // Opening the tile must not drop the warning it carried.
      await openFirstService(user);
      expect(
        screen.getByText(/marked yourself away/i),
      ).toBeInTheDocument();
    });

    it("leaves services outside a blockout unmarked", async () => {
      respond([occurrence()], {
        memberId: "m1",
        blockoutDates: [{ startDate: "2099-10-01", endDate: "2099-10-05" }],
      });
      renderPage();

      await screen.findByRole("button", { name: /Open Sunday Gathering/i });
      expect(
        screen.queryByRole("button", { name: /blocked out/i }),
      ).not.toBeInTheDocument();
    });

    // The write replaces the whole array, so a save built on a stale page would
    // silently discard whatever changed underneath it.
    it("keeps a dirty draft through a 409 and requires explicit reconciliation", async () => {
      const user = userEvent.setup();
      const otherDraftDate = {
        startDate: "2099-10-01",
        endDate: "2099-10-05",
      };
      const adminDate = {
        startDate: "2099-11-20",
        endDate: "2099-11-20",
        notes: "Added by your team lead",
      };
      const latestStamp = "2099-02-01T00:00:00.000Z";
      const savedStamp = "2099-03-01T00:00:00.000Z";
      mockGetMyTeamAssignments
        .mockResolvedValueOnce({
          success: true,
          member: {
            memberId: "m1",
            updatedAt: STAMP,
            blockoutDates: [away, otherDraftDate],
          },
          occurrences: [occurrence()],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>)
        .mockResolvedValueOnce({
          success: true,
          member: {
            memberId: "m1",
            updatedAt: latestStamp,
            blockoutDates: [away, otherDraftDate, adminDate],
          },
          occurrences: [occurrence()],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      const conflict = Object.assign(new Error("Your time off changed"), {
        status: 409,
      });
      mockUpdateMyBlockoutDates
        .mockRejectedValueOnce(conflict)
        .mockResolvedValueOnce({
          success: true,
          member: {
            memberId: "m1",
            updatedAt: savedStamp,
            blockoutDates: [otherDraftDate],
          },
          memberSnapshot: {
            memberId: "m1",
            updatedAt: savedStamp,
            blockoutDates: [otherDraftDate],
          },
        } as unknown as Awaited<ReturnType<typeof updateMyBlockoutDates>>)
        .mockResolvedValueOnce({
          success: true,
          member: {
            memberId: "m1",
            updatedAt: "2099-04-01T00:00:00.000Z",
            blockoutDates: [],
          },
          memberSnapshot: {
            memberId: "m1",
            updatedAt: "2099-04-01T00:00:00.000Z",
            blockoutDates: [],
          },
        } as unknown as Awaited<ReturnType<typeof updateMyBlockoutDates>>);
      renderPage();

      await expandTimeOff(user);
      await user.click(
        screen.getAllByRole("button", { name: /Remove blockout/i })[0],
      );
      await user.click(screen.getByRole("button", { name: /Save time off/i }));
      await screen.findByRole("alert");

      // Refetched so the reader is comparing against what is actually stored.
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(2);
      // The draft survives — discarding an edit to report a conflict would
      // trade one kind of loss for another.
      expect(
        screen.getByRole("button", { name: /Save time off/i }),
      ).toBeDisabled();

      expect(screen.getByText(/Your unsaved dates are kept/)).toBeInTheDocument();

    });

    it("offers time off even when nothing is scheduled yet", async () => {
      respond([]);
      renderPage();

      expect(
        await screen.findByRole("button", { name: /Time off/i }),
      ).toBeInTheDocument();
      expect(
        await screen.findByText("No upcoming assignments were found."),
      ).toBeInTheDocument();
    });
  });

  // Catching up on return rather than staying live: nobody watches this page,
  // but a PWA resumed days later would otherwise read a stale snapshot.
  describe("refresh on return", () => {
    const returnToPage = async (awayMs: number) => {
      const hidden = jest
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("hidden");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      hidden.mockReturnValue("visible");
      jest.setSystemTime(Date.now() + awayMs);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      hidden.mockRestore();
    };

    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ["performance"] });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it("refetches after a long absence but not a quick tab switch", async () => {
      respond([occurrence()]);
      renderPage();
      await screen.findByRole("button", { name: /Open Sunday Gathering/i });
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(1);

      await returnToPage(2_000);
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(1);

      await returnToPage(60_000);
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(2);
    });

    it("moves Upcoming to the new church-local month after a PWA crosses midnight", async () => {
      jest.setSystemTime(new Date("2099-12-31T23:30:00.000Z"));
      const december = occurrence({
        occurrenceId: "december-service@2099-12-31",
        name: "December Gathering",
        date: "2099-12-31",
        startsAt: "2099-12-31T23:45:00.000Z",
      });
      const january = occurrence({
        occurrenceId: "january-service@2100-01-04",
        name: "January Gathering",
        date: "2100-01-04",
        startsAt: "2100-01-04T17:00:00.000Z",
      });
      const operations: MyScheduleOperations = {
        load: jest.fn(async (range, _occurrenceId, options) => ({
          success: true,
          member: { memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP },
          serviceTimeZone: "America/Los_Angeles",
          occurrences: options?.upcoming || range?.start === "2100-01-01" ? [january] : [december],
        })),
        respond: jest.fn(),
        saveBlockouts: jest.fn(),
        acceptUnanswered: jest.fn(),
      };
      renderPersonalPage(operations);

      await screen.findByRole("button", { name: /Open December Gathering/i });
      expect(operations.load).toHaveBeenNthCalledWith(1,
        { start: "2099-12-01", end: "2099-12-31" },
        undefined,
        { summary: true, includePlanAvailability: true },
      );

      jest.setSystemTime(new Date("2100-01-01T08:30:00.000Z"));
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      await screen.findByRole("button", { name: /Open January Gathering/i });
      await waitFor(() => expect(operations.load).toHaveBeenCalledWith(
        { start: "2100-01-01", end: "2100-01-31" },
        undefined,
        { summary: true, includePlanAvailability: true },
      ));
      expect(screen.queryByRole("button", { name: /Open December Gathering/i })).not.toBeInTheDocument();
      jest.useRealTimers();
    });

    // The editor stays mounted across a refresh. If its draft kept the old
    // snapshot it would read as edited, freeze further refreshes, and — worst —
    // save the stale dates back over the newer ones carrying the refreshed
    // write stamp, which the server's 409 guard would have no reason to reject.
    it("adopts refreshed blockouts instead of inventing an edit", async () => {
      const first = { startDate: "2099-09-06", endDate: "2099-09-06" };
      const second = { startDate: "2099-11-20", endDate: "2099-11-22" };
      mockGetMyTeamAssignments
        .mockResolvedValueOnce({
          success: true,
          member: { memberId: "m1", updatedAt: STAMP, blockoutDates: [first] },
          occurrences: [occurrence()],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>)
        .mockResolvedValue({
          success: true,
          member: {
            memberId: "m1",
            updatedAt: "2099-02-02T00:00:00.000Z",
            blockoutDates: [first, second],
          },
          occurrences: [occurrence()],
        } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      renderPage();

      expect(await screen.findByText("1 upcoming")).toBeInTheDocument();

      await returnToPage(60_000);
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(2);

      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      await user.click(screen.getByRole("button", { name: /Time off/i }));

      // The editor shows what came back, not the snapshot it opened with.
      expect(
        screen.getAllByRole("button", { name: /Remove blockout/i }),
      ).toHaveLength(2);
      // No user edit happened, so there is nothing to save.
      expect(screen.queryByRole("button", { name: /Save time off/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Discard changes/i })).not.toBeInTheDocument();

      // And the refresh is not frozen by a phantom dirty flag.
      await returnToPage(60_000);
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(3);
    });

    it("refreshes assignments after resume without replacing a dirty time off draft", async () => {
      respond([occurrence()], {
        memberId: "m1",
        updatedAt: STAMP,
        blockoutDates: [{ startDate: "2099-09-06", endDate: "2099-09-06" }],
      });
      renderPage();

      // userEvent needs the fake-timer advance function to resolve its waits.
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      await user.click(await screen.findByRole("button", { name: /Time off/i }));
      await user.click(
        screen.getAllByRole("button", { name: /Remove blockout/i })[0],
      );
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(1);

      await returnToPage(60_000);

      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("button", { name: /Save time off/i })).toBeEnabled();
      expect(screen.queryByRole("button", { name: /Remove blockout/i })).not.toBeInTheDocument();
    });
  });

  describe("accept and decline", () => {
    it("keeps a pending individual response scoped across date-range changes", async () => {
      jest.useFakeTimers({ doNotFake: ["performance"] });
      jest.setSystemTime(new Date("2099-09-01T12:00:00.000Z"));
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const write = deferred<{ success: boolean; response: "accepted" | "declined" }>();
      const september = responseOccurrence();
      const october = occurrence({
        occurrenceId: "october-service@2099-10-06",
        name: "October Gathering",
        date: "2099-10-06",
        startsAt: "2099-10-06T15:00:00.000Z",
      });
      const operations: MyScheduleOperations = {
        load: jest.fn(async (range) => ({
          success: true,
          member: { memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP },
          serviceTimeZone: "UTC",
          occurrences: range?.start === "2099-10-01" ? [october] : [september],
        })),
        respond: jest.fn(() => write.promise),
        saveBlockouts: jest.fn(),
        acceptUnanswered: jest.fn().mockResolvedValue({ newlyAccepted: 0 }),
      } as unknown as MyScheduleOperations;
      renderPersonalPage(operations);

      const accept = await screen.findByRole("button", { name: /^Accept Director/i });
      await user.click(accept);
      expect(screen.getByRole("status")).toHaveTextContent("Saving");
      await user.click(screen.getByRole("button", { name: "Next period" }));
      await screen.findByRole("button", { name: /Open October Gathering/i });
      expect(screen.getByRole("button", { name: /Accept remaining assignments/i })).toBeDisabled();
      expect(screen.queryByRole("region", { name: "Individual response status" })).not.toBeInTheDocument();
      expect(operations.respond).toHaveBeenCalledTimes(1);

      await act(async () => {
        write.resolve({ success: true, response: "accepted" });
        await write.promise;
      });
      await waitFor(() => expect(screen.queryByRole("region", { name: "Individual response status" })).not.toBeInTheDocument());
      expect(operations.respond).toHaveBeenCalledTimes(1);
      jest.useRealTimers();
    });

    it("offers read-only recovery after an assignment is removed and the current-range refresh fails", async () => {
      const user = userEvent.setup();
      const assignment = responseOccurrence();
      let summaryReads = 0;
      let searchReads = 0;
      const operations: MyScheduleOperations = {
        load: jest.fn(async (_range, occurrenceId, options) => {
          if (occurrenceId) {
            return {
              success: true,
              member: { memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP },
              occurrences: [],
              assignmentVerification: { status: "removed" as const },
            };
          }
          if (options?.upcoming) {
            return { success: true, member: { memberId: "m1" }, occurrences: [] };
          }
          if (options?.search) {
            searchReads += 1;
            return {
              success: true,
              member: { memberId: "m1", updatedAt: STAMP },
              occurrences: summaryReads >= 3 ? [] : [assignment],
            };
          }
          summaryReads += 1;
          if (summaryReads === 2) throw new Error("Current range refresh failed");
          return {
            success: true,
            member: { memberId: "m1", churchId: "church-1", firstName: "Kevin", lastName: "Cheddar", blockoutDates: [], updatedAt: STAMP },
            occurrences: summaryReads === 1 ? [assignment] : [],
          };
        }),
        respond: jest.fn().mockRejectedValue(new Error("The write outcome is unknown")),
        saveBlockouts: jest.fn(),
        acceptUnanswered: jest.fn(),
      } as unknown as MyScheduleOperations;
      renderPersonalPage(operations);

      await user.type(await screen.findByRole("textbox", { name: /Search/i }), "director");
      await user.click(await screen.findByRole("button", { name: /^Accept Director/i }));
      const recovery = await screen.findByRole("button", { name: "Refresh response status" });
      expect(screen.queryByRole("button", { name: /^Accept Director/i })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Retry refresh for your response/ })).toBeInTheDocument();
      expect(screen.getByText("This assignment was removed. Your response was not confirmed.")).toBeInTheDocument();
      expect(operations.respond).toHaveBeenCalledTimes(1);

      await user.click(recovery);
      await waitFor(() => expect(screen.queryByRole("region", { name: "Individual response status" })).not.toBeInTheDocument());
      expect(await screen.findByText("Nothing matches that search.")).toBeInTheDocument();
      expect(searchReads).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText("Accepted")).not.toBeInTheDocument();
      expect(operations.respond).toHaveBeenCalledTimes(1);
      expect(summaryReads).toBeGreaterThanOrEqual(3);
    });

    it("offers a response on the service card and posts the answer without opening details", async () => {
      const user = userEvent.setup();
      respond([occurrence()]);
      mockRespondToMyAssignment.mockResolvedValue({
        success: true,
        response: "accepted",
      } as unknown as Awaited<ReturnType<typeof respondToMyAssignment>>);
      renderPage();

      await user.click(await screen.findByRole("button", { name: /Accept Director . Media/i }));

      expect(mockRespondToMyAssignment).toHaveBeenCalledWith("church-1", {
        scheduleId: "sched-1",
        occurrenceId: `service-1@${FUTURE}`,
        cellKey: "pos-director::0",
        response: "accepted",
      });
      // The immediate server confirmation closes the response picker.
      expect(await screen.findByText("Accepted")).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Sunday Gathering" })).not.toBeInTheDocument();
    });

    it("keeps the persisted answer and pending count unchanged while a response is saving", async () => {
      const user = userEvent.setup();
      const pendingWrite = deferred<Awaited<ReturnType<typeof respondToMyAssignment>>>();
      respond([occurrence()]);
      mockRespondToMyAssignment.mockReturnValueOnce(pendingWrite.promise);
      renderPage();

      await user.click(await screen.findByRole("button", { name: /Accept Director . Media/i }));

      expect(screen.getByRole("status")).toHaveTextContent("Saving");
      expect(screen.queryByText("Accepted")).not.toBeInTheDocument();
      expect(screen.getByText("You have 1 assignment waiting for a response.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Accept remaining assignments/i })).toBeDisabled();
      expect(mockRespondToMyAssignment).toHaveBeenCalledTimes(1);

      await act(async () => {
        pendingWrite.resolve({ success: true, response: "accepted" } as Awaited<ReturnType<typeof respondToMyAssignment>>);
      });

      expect(await screen.findByText("Accepted")).toBeInTheDocument();
      expect(screen.queryByText("You have 1 assignment waiting for a response.")).not.toBeInTheDocument();
    });

    it("keeps an uncertain response separate and retries only the refresh", async () => {
      const user = userEvent.setup();
      respond([responseOccurrence()]);
      mockRespondToMyAssignment.mockRejectedValueOnce(new Error("The acknowledgement was lost"));
      renderPage();

      const accept = await screen.findByRole("button", { name: /Accept Director . Media/i });
      mockGetMyTeamAssignments.mockRejectedValueOnce(new Error("Schedule refresh failed"));
      await user.click(accept);

      expect(await screen.findByText(/Couldn't confirm your response\. It will not be submitted again automatically\./i)).toBeInTheDocument();
      const retry = screen.getByRole("button", { name: /Retry refresh for your response/i });
      expect(screen.queryByText("Accepted")).not.toBeInTheDocument();
      expect(screen.getByText("You have 1 assignment waiting for a response.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Accept remaining assignments/i })).toBeDisabled();
      expect(mockRespondToMyAssignment).toHaveBeenCalledTimes(1);

      mockGetMyTeamAssignments.mockResolvedValueOnce({
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [responseOccurrence()],
        assignmentVerification: { status: "assigned", response: "pending", scheduleId: "sched-1" },
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      await user.click(retry);

      expect(await screen.findByRole("button", { name: /Accept Director . Media/i })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Retry refresh for your response/i })).not.toBeInTheDocument();
      expect(screen.getByText("You have 1 assignment waiting for a response.")).toBeInTheDocument();
      expect(mockRespondToMyAssignment).toHaveBeenCalledTimes(1);
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(3);
    });

    it("keeps the authoritative pending response after an unexpected success body", async () => {
      const user = userEvent.setup();
      respond([responseOccurrence()]);
      renderPage();

      const accept = await screen.findByRole("button", { name: /Accept Director . Media/i });
      mockRespondToMyAssignment.mockResolvedValueOnce({
        success: false,
        response: "accepted",
      } as unknown as Awaited<ReturnType<typeof respondToMyAssignment>>);
      mockGetMyTeamAssignments.mockResolvedValueOnce({
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [responseOccurrence()],
        assignmentVerification: { status: "assigned", response: "pending", scheduleId: "sched-1" },
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);

      await user.click(accept);

      expect(screen.queryByText("Accepted")).not.toBeInTheDocument();
      expect(await screen.findByText("Your response is currently Awaiting response. We did not change it to accept.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Retry refresh for your response/i })).toBeInTheDocument();
      expect(screen.getByText("You have 1 assignment waiting for a response.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Accept remaining assignments/i })).toBeDisabled();
      expect(mockRespondToMyAssignment).toHaveBeenCalledTimes(1);
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(2);
    });

    it("confirms a lost acknowledgement from the refreshed schedule without resubmitting", async () => {
      const user = userEvent.setup();
      respond([responseOccurrence()]);
      renderPage();

      const accept = await screen.findByRole("button", { name: /Accept Director . Media/i });
      mockRespondToMyAssignment.mockRejectedValueOnce(new Error("The acknowledgement was lost"));
      mockGetMyTeamAssignments.mockResolvedValueOnce({
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [responseOccurrence({ serving: [me({ response: "accepted" }), other()] })],
        assignmentVerification: { status: "assigned", response: "accepted", scheduleId: "sched-1" },
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      await user.click(accept);

      expect(await screen.findByText("Accepted")).toBeInTheDocument();
      expect(screen.queryByText("You have 1 assignment waiting for a response.")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Retry refresh/i })).not.toBeInTheDocument();
      expect(mockRespondToMyAssignment).toHaveBeenCalledTimes(1);
    });

    it("uses the same lost-ack readback flow for personal-link access", async () => {
      const user = userEvent.setup();
      const personalOperations: MyScheduleOperations = {
        load: jest.fn()
          .mockResolvedValueOnce({ success: true, member: { memberId: "m1", updatedAt: STAMP }, occurrences: [responseOccurrence()] })
          .mockResolvedValueOnce({ success: true, member: { memberId: "m1", updatedAt: STAMP }, occurrences: [responseOccurrence({ serving: [me({ response: "declined" }), other()] })], assignmentVerification: { status: "assigned", response: "declined", scheduleId: "sched-1" } }),
        respond: jest.fn().mockRejectedValueOnce(new Error("The acknowledgement was lost")),
        saveBlockouts: jest.fn(),
        acceptUnanswered: jest.fn(),
      };
      renderPersonalPage(personalOperations);

      await user.click(await screen.findByRole("button", { name: /Decline Director . Media/i }));

      expect(await screen.findByText("Declined")).toBeInTheDocument();
      expect(personalOperations.respond).toHaveBeenCalledTimes(1);
      expect(personalOperations.load).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("button", { name: /Retry refresh/i })).not.toBeInTheDocument();
    });

    it("does not apply an old church response after the volunteer identity changes", async () => {
      const user = userEvent.setup();
      const pendingWrite = deferred<Awaited<ReturnType<typeof respondToMyAssignment>>>();
      respond([occurrence()]);
      mockRespondToMyAssignment.mockReturnValueOnce(pendingWrite.promise);
      const view = renderPage("member", "church-1");

      await user.click(await screen.findByRole("button", { name: /Accept Director . Media/i }));
      view.rerender(pageElement("member", "church-2"));
      const newChurchAnswer = await screen.findByRole("button", { name: /Accept Director . Media/i });

      await act(async () => {
        pendingWrite.resolve({ success: true, response: "accepted" } as Awaited<ReturnType<typeof respondToMyAssignment>>);
      });

      expect(screen.queryByText("Accepted")).not.toBeInTheDocument();
      expect(newChurchAnswer).toBeInTheDocument();
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(2);
      expect(mockRespondToMyAssignment).toHaveBeenCalledWith("church-1", expect.objectContaining({ response: "accepted" }));
    });

    it("keeps read-only recovery available after navigating away during a response", async () => {
      const user = userEvent.setup();
      const pendingWrite = deferred<Awaited<ReturnType<typeof respondToMyAssignment>>>();
      respond([responseOccurrence()]);
      mockRespondToMyAssignment.mockReturnValueOnce(pendingWrite.promise);
      const view = renderPage();

      await user.click(await screen.findByRole("button", { name: /Accept Director . Media/i }));
      view.unmount();

      await act(async () => {
        pendingWrite.resolve({ success: true, response: "accepted" } as Awaited<ReturnType<typeof respondToMyAssignment>>);
      });

      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(1);
      renderPage();
      expect(await screen.findByRole("region", { name: "Individual response status" })).toBeInTheDocument();
      mockGetMyTeamAssignments.mockResolvedValueOnce({
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [responseOccurrence({ serving: [me({ response: "accepted" }), other()] })],
        assignmentVerification: { status: "assigned", response: "accepted", scheduleId: "sched-1" },
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>);
      await user.click(screen.getByRole("button", { name: "Refresh response status" }));
      expect(await screen.findByText("Accepted")).toBeInTheDocument();
      expect(mockRespondToMyAssignment).toHaveBeenCalledTimes(1);
    });

    it("shows only the volunteer's real assigned positions and teams", async () => {
      const user = userEvent.setup();
      const secondAssignment = me({
        scheduleId: "sched-2",
        teamId: "team-audio",
        teamName: "Audio",
        positionId: "pos-audio",
        positionName: "Audio Engineer",
        columnKey: "pos-audio::0",
      });
      const unrelatedAssignment = other({ teamId: "team-worship", teamName: "Worship", positionName: "Singer" });
      respond([
        occurrence({ serving: [me(), secondAssignment, unrelatedAssignment] }),
      ]);
      renderPage();

      expect(await screen.findByText("Media")).toHaveClass("text-[10px]");
      expect(screen.getByText("Director")).toHaveClass("text-[13px]", "sm:text-sm", "font-medium", "whitespace-normal", "break-words");
      const assignmentCard = screen.getByRole("article");
      expect(within(assignmentCard).getByText("Audio")).toHaveClass("text-[10px]");
      expect(within(assignmentCard).getByText("Audio Engineer")).toBeInTheDocument();
      expect(within(assignmentCard).queryByText("Singer")).not.toBeInTheDocument();
      expect(within(assignmentCard).queryByText("Worship")).not.toBeInTheDocument();
      expect(
        within(assignmentCard).getAllByText(/^(Media|Director)$/)
          .map((element) => element.textContent),
      ).toEqual(["Media", "Director"]);
      const openService = screen.getByRole("button", { name: /Open Sunday Gathering/i });
      expect(openService).toHaveClass("items-center", "gap-2", "w-full");
      expect(screen.getByRole("list", { name: "My scheduled services" })).toHaveClass(
        "grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))]",
        "w-full",
      );
      expect(screen.getByRole("list", { name: "My scheduled services" })).not.toHaveClass(
        "max-w-[90rem]",
      );
      expect(screen.getByText("6")).toHaveClass("text-[21px]");

      mockRespondToMyAssignment.mockResolvedValue({
        success: true,
        response: "accepted",
      } as unknown as Awaited<ReturnType<typeof respondToMyAssignment>>);
      await user.click(screen.getByRole("button", { name: /Accept Audio Engineer . Audio/i }));
      expect(mockRespondToMyAssignment).toHaveBeenCalledWith("church-1", {
        scheduleId: "sched-2",
        occurrenceId: `service-1@${FUTURE}`,
        cellKey: "pos-audio::0",
        response: "accepted",
      });
      expect(await screen.findByText("Accepted")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Accept Director . Media/i })).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Filters and organize" }));
      const teamFilter = screen.getByRole("combobox", { name: /Team/i });
      await user.click(teamFilter);
      expect(screen.getByRole("option", { name: "Media" })).toBeInTheDocument();
      expect(screen.getByRole("option", { name: "Audio" })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: "Worship" })).not.toBeInTheDocument();
      expect(mockGetMyVolunteerAvailability).toHaveBeenCalledTimes(1);
      expect(mockGetMyVolunteerAvailability).toHaveBeenCalledWith("church-1", { summary: true });
    });

    it("keeps plan availability secondary to volunteer response status", async () => {
      const earlierStartsAt = "2099-09-05T15:00:00.000Z";
      respond([
        occurrence({
          occurrenceId: `earlier@${earlierStartsAt}`,
          name: "Earlier Service",
          date: earlierStartsAt.slice(0, 10),
          startsAt: earlierStartsAt,
        }),
        occurrence({ plan: { planId: "plan-1", name: "Sunday Gathering", sections: [] } }),
      ]);
      renderPage();

      const openService = await screen.findByRole("button", { name: /Open Sunday Gathering.*service plan available/i });
      const card = openService.parentElement;
      expect(card).not.toBeNull();
      expect(card).toHaveClass("border-gray-600/70");
      expect(card).not.toHaveClass("border-emerald-500/30");
      expect(card).toHaveClass(
        "has-[>button:hover]:border-orange-400/35",
        "has-[>button:focus-visible]:border-orange-400/35",
      );
      expect(openService).toHaveAccessibleName(/service plan available/i);
      expect(screen.queryByText("Accepted")).not.toBeInTheDocument();
    });

    it("shows an existing answer and still allows changing it", async () => {
      const user = userEvent.setup();
      respond([occurrence({ serving: [me({ response: "declined" }), other()] })]);
      mockRespondToMyAssignment.mockResolvedValue({
        success: true,
        response: "accepted",
      } as unknown as Awaited<ReturnType<typeof respondToMyAssignment>>);
      renderPage();

      const declined = await screen.findByText("Declined");
      const position = screen.getByText("Director");
      expect(position.closest(".grid")).toContainElement(declined);
      expect(declined).toHaveClass("bg-red-700", "text-white");

      // Answered cards state the decision rather than leaving two equal
      // buttons, which would read as though nothing had been recorded.
      expect(
        screen.queryByRole("button", { name: /Accept Director . Media/i }),
      ).not.toBeInTheDocument();

      // Changing your mind is one click away on the card.
      await user.click(
        screen.getByRole("button", { name: /Change your response/i }),
      );
      await user.click(
        screen.getByRole("button", { name: /Accept Director . Media/i }),
      );

      const accepted = await screen.findByText("Accepted");
      expect(position.closest(".grid")).toContainElement(accepted);
      // And it collapses back rather than leaving the picker open.
      expect(
        screen.queryByRole("button", { name: /Accept Director . Media/i }),
      ).not.toBeInTheDocument();
    });

    it("keeps rejected different readback explicit until a refresh-only retry", async () => {
      const user = userEvent.setup();
      const current = responseOccurrence();
      mockGetMyTeamAssignments.mockImplementation(async (_churchId, options) => ({
        success: true,
        member: { memberId: "m1", updatedAt: STAMP },
        occurrences: [current],
        ...(options?.verificationCellKey
          ? { assignmentVerification: { status: "assigned", response: "pending", scheduleId: "sched-1" } }
          : {}),
      } as unknown as Awaited<ReturnType<typeof getMyTeamAssignments>>));
      mockRespondToMyAssignment.mockRejectedValue(
        Object.assign(new Error("That assignment changed"), { status: 409 }),
      );
      renderPage();

      await user.click(await screen.findByRole("button", { name: /Decline Director . Media/i }));

      expect(await screen.findByText("Your response is currently Awaiting response. We did not change it to decline.")).toBeInTheDocument();
      const retry = screen.getByRole("button", { name: /Retry refresh for your response/i });
      expect(retry).toBeInTheDocument();
      await user.click(retry);
      await waitFor(() => expect(screen.queryByRole("button", { name: /Retry refresh for your response/i })).not.toBeInTheDocument());
      expect(screen.getByRole("button", { name: /Decline Director . Media/i })).toBeInTheDocument();
      expect(mockGetMyTeamAssignments).toHaveBeenCalledTimes(3);
    });

    it("does not offer a response on a past service", async () => {
      const user = userEvent.setup();
      const earlierThisMonth = new Date(Date.now() - 60_000).toISOString();
      respond([
        occurrence({
          occurrenceId: `service-1@${earlierThisMonth}`,
          date: earlierThisMonth.slice(0, 10),
          startsAt: earlierThisMonth,
          name: "Old Service",
        serving: [me({ response: "declined" }), other()],
        }),
      ]);
      renderPage();

      await user.click(
        await screen.findByRole("button", { name: /Show 1 past service/ }),
      );
      await user.click(screen.getByRole("button", { name: /Open Old Service/i }));

      expect(
        screen.queryByRole("button", { name: /^Accept Director/i }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Decline Director/i })).not.toBeInTheDocument();
      expect(screen.getByText("Declined")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Change your response/i })).not.toBeInTheDocument();
    });
  });

  });

  it("surfaces a load failure with a next step", async () => {
    mockGetMyTeamAssignments.mockRejectedValue(new Error("nope"));
    mockGetMyVolunteerAvailability.mockResolvedValue({
      success: true,
      requests: [],
      requestSummaries: [{
        recipientId: "recipient-1",
        formId: "form-1",
        name: "November availability",
        responseDeadline: "2099-11-01",
        respondedAt: "",
        submissionId: "",
        editable: true,
      }],
      schedulingPreferences: null,
    } as never);
    renderPage();

    expect(
      await screen.findByText(/Could not load your schedule/),
    ).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Respond November availability" })).toBeInTheDocument();
  });
});
