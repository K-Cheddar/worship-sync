import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { ContextType } from "react";
import TeamsPlansPage from "./TeamsPlansPage";
import { resolveRangePreset } from "../rangeSelection";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { ToastProvider } from "../../../context/toastContext";
import { createMockGlobalContext } from "../../../test/mocks";
import {
  applyServicePlanTemplateBulk,
  getServicePlan,
  getServicePlanAssignments,
  getServicePlanAssignmentHistory,
  getServicePlanMicrophones,
  getServiceEquipment,
  listServicePlanTemplates,
  listServicePlans,
  saveServicePlan,
  updateTeamScheduleAssignmentMicrophones,
  updateTeamScheduleAssignmentIems,
} from "../../../api/auth";
import type { TeamService } from "../../../api/authTypes";
import type { ServicePlanTemplate } from "../../../types/servicePlan";
import { plainTextToRichText } from "../../../types/richText";
import { setServerTimeOffset } from "../../../utils/serverTime";
import { formatResolvedDateRange } from "../rangeSelection";
import { writePlansFilterPreferences } from "../plansFilterPersistence";
import { getNextOccurrenceForService } from "../../../utils/serviceTimes";
import { calendarDateInTimeZone } from "../../../utils/teamScheduleOccurrences";
import { getUpcomingServiceRange } from "../servicePeriodRange";

jest.mock("../../../api/auth", () => ({
  // Autosave's conflict check does `error instanceof AuthApiError`.
  AuthApiError: class AuthApiError extends Error {
    status?: number;
    details?: unknown;
  },
  applyServicePlanTemplateBulk: jest.fn(),
  listServicePlans: jest.fn(),
  // The nested ServicePlanEditor still uses this API outside the bulk flow.
  listServicePlanTemplates: jest.fn(),
  getServicePlan: jest.fn(),
  getServicePlanAssignments: jest.fn(),
  getServicePlanAssignmentHistory: jest.fn(),
  saveServicePlan: jest.fn(),
  saveServicePlanAssignmentHistory: jest.fn(),
  // The editor loads the church microphone catalog on mount and chains off the
  // result, so this has to resolve rather than return undefined.
  getServicePlanMicrophones: jest.fn(async () => ({
    success: true,
    microphones: [],
    audiences: [],
  })),
  getServiceEquipment: jest.fn(async () => ({ success: true, equipment: [] })),
  updateTeamScheduleAssignmentMicrophones: jest.fn(),
  updateTeamScheduleAssignmentIems: jest.fn(),
  publishServicePlan: jest.fn(),
  unpublishServicePlan: jest.fn(),
  updateServicePlanPublicLive: jest.fn(),
  saveServicePlanTemplate: jest.fn(),
  deleteServicePlanTemplate: jest.fn(),
  getSongAudioUrl: jest.fn(),
}));

jest.mock("../../../hooks", () => ({
  useSelector: (selector: (state: unknown) => unknown) =>
    selector({
      allDocs: { allSongDocs: [] },
      undoable: { present: { preferences: { scrollbarWidth: "thin" } } },
    }),
  useDispatch: () => jest.fn(),
}));

const sabbath: TeamService = {
  id: "sabbath",
  serviceId: "sabbath",
  churchId: "church-1",
  name: "Sabbath Service",
  timerType: "countdown",
  reccurence: "weekly",
  dayOfWeek: 6,
  time: "10:00",
};

/** Keep this one-time fixture in the month selected by the next Sabbath. */
const upcomingOneTimeDate = (now: Date) => {
  const nextSabbathDate = getNextOccurrenceForService(sabbath, now, "America/New_York");
  if (!nextSabbathDate) throw new Error("Expected the weekly Sabbath fixture to have an upcoming occurrence");
  return new Date(nextSabbathDate.getTime() + 4 * 60 * 60 * 1000);
};
const oneTimeDate = upcomingOneTimeDate(new Date());
const oneTimePlainDate = calendarDateInTimeZone(oneTimeDate, "America/New_York");
const oneTimeStartsAt = oneTimeDate.toISOString();

const easterOneTime: TeamService = {
  id: "easter",
  serviceId: "easter",
  churchId: "church-1",
  name: "Easter Sunday",
  timerType: "countdown",
  reccurence: "one_time",
  dateTimeISO: oneTimeStartsAt,
};

/** Occurrences for a one-time service are keyed `<serviceId>@<startsAt>`. */
const oneTimeOccurrenceId = `easter@${oneTimeStartsAt}`;

const oneTimeService = (
  serviceId: string,
  name: string,
  date: string,
  archivedAt: string | null = null,
): TeamService => ({
  id: serviceId,
  serviceId,
  churchId: "church-1",
  name,
  timerType: "countdown",
  reccurence: "one_time",
  dateTimeISO: `${date}T14:00:00.000Z`,
  archivedAt,
});

const octoberService = oneTimeService("october", "October Service", "2026-10-10");
const novemberService = oneTimeService("november", "November Service", "2026-11-10");
const template = (templateId: string, name = templateId, serviceId?: string): ServicePlanTemplate => ({
  templateId,
  churchId: "church-1",
  name,
  ...(serviceId ? { serviceId } : {}),
  sections: [],
});
const expectDisplayedRange = (start: string, end: string) => {
  expect(screen.getByText(formatResolvedDateRange({ start, end }))).toBeInTheDocument();
};

const useServices = (services: TeamService[]) => {
  mockUseTeamsPage.mockReturnValue({
    ...mockUseTeamsPage(),
    pageData: {
      ...mockUseTeamsPage().pageData,
      services,
    },
  });
};

const mockUseTeamsPage = jest.fn();
let mockTemplatesResource: {
  data: ServicePlanTemplate[];
  loaded: boolean;
  loading: boolean;
  error: unknown | null;
  ensureLoaded: jest.Mock;
  refresh: jest.Mock;
  upsert: jest.Mock;
  remove: jest.Mock;
};
const mockHydrateSchedules = jest.fn();
const mockUpsertData = jest.fn();
const mockTrackTeamsSave = jest.fn(<T,>(promise: Promise<T>) => promise);
jest.mock("../TeamsPageContext", () => ({
  useTeamsPage: () => ({ ...mockUseTeamsPage(), templates: mockTemplatesResource }),
}));

const mockChurchServiceTimeZone = {
  status: "ready" as "loading" | "ready" | "error",
  timeZone: "America/New_York" as string | null,
  isConfigured: true,
  legacyTimeZoneSuggestion: null,
  refresh: jest.fn(),
};
jest.mock("../../../context/churchServiceTimeZone", () => ({
  useChurchServiceTimeZone: () => mockChurchServiceTimeZone,
}));

const mockGetServicePlan = jest.mocked(getServicePlan);
const mockApplyServicePlanTemplateBulk = jest.mocked(applyServicePlanTemplateBulk);
const mockGetServicePlanMicrophones = jest.mocked(getServicePlanMicrophones);
const mockGetServiceEquipment = jest.mocked(getServiceEquipment);
const mockUpdateTeamScheduleAssignmentMicrophones = jest.mocked(updateTeamScheduleAssignmentMicrophones);
const mockUpdateTeamScheduleAssignmentIems = jest.mocked(updateTeamScheduleAssignmentIems);
const mockGetServicePlanAssignmentHistory = jest.mocked(getServicePlanAssignmentHistory);
const mockGetServicePlanAssignments = jest.mocked(getServicePlanAssignments);
const mockListServicePlanTemplates = jest.mocked(listServicePlanTemplates);
const mockListServicePlans = jest.mocked(listServicePlans);
const mockSaveServicePlan = jest.mocked(saveServicePlan);

const originalMatchMedia = window.matchMedia;
const makeMatchMedia = (matches: boolean): typeof window.matchMedia =>
  jest.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })) as unknown as typeof window.matchMedia;

const renderPage = (
  initialEntry: string | { pathname: string; state?: unknown } = "/teams-and-services/plans",
) =>
  render(
    <GlobalInfoContext.Provider
      value={
        createMockGlobalContext({ churchId: "church-1" }) as ContextType<
          typeof GlobalInfoContext
        >
      }
    >
      <ToastProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route path="/teams-and-services/plans" element={<TeamsPlansPage />} />
            <Route path="/teams-and-services/services" element={<TeamsPlansPage />} />
            <Route
              path="/teams-and-services/schedules"
              element={<div>Schedules page</div>}
            />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </GlobalInfoContext.Provider>,
  );

describe("TeamsPlansPage", () => {
  beforeAll(() => {
    window.matchMedia = makeMatchMedia(false);
  });

  afterAll(() => {
    window.matchMedia = originalMatchMedia;
  });

  afterEach(() => {
    // Fake-timer tests must not leave the suite stuck on a fixed July date —
    // the one-time Easter fixture is anchored to the real "today" month.
    jest.useRealTimers();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockChurchServiceTimeZone.status = "ready";
    mockChurchServiceTimeZone.timeZone = "America/New_York";
    mockChurchServiceTimeZone.isConfigured = true;
    localStorage.clear();
    mockTemplatesResource = {
      data: [],
      loaded: true,
      loading: false,
      error: null,
      ensureLoaded: jest.fn().mockResolvedValue(undefined),
      refresh: jest.fn().mockResolvedValue(undefined),
      upsert: jest.fn(),
      remove: jest.fn(),
    };
    mockUseTeamsPage.mockReturnValue({
      pageData: {
        services: [sabbath, easterOneTime],
        positions: [],
        teams: [],
        schedules: [],
        members: [],
      },
      serviceTimeZone: "America/New_York",
      canEditTeams: true,
      hasTeamsWorkspaceAccess: true,
      hydrateSchedules: mockHydrateSchedules,
      hydratingScheduleIds: [],
      upsertData: mockUpsertData,
      trackTeamsSave: mockTrackTeamsSave,
    });
    mockListServicePlans.mockResolvedValue({ success: true, servicePlans: [] });
    mockListServicePlanTemplates.mockResolvedValue({ success: true, templates: [] });
    mockApplyServicePlanTemplateBulk.mockResolvedValue({
      success: true,
      created: [],
      skippedExisting: [],
      skippedNoTemplate: [],
      failed: [],
    });
    mockGetServicePlan.mockResolvedValue({ success: true, servicePlan: null });
    mockGetServicePlanAssignments.mockResolvedValue({ success: true, assignments: [] });
    mockGetServicePlanAssignmentHistory.mockResolvedValue({ success: true, values: [] });
    mockSaveServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {} as never,
    });
    mockGetServiceEquipment.mockResolvedValue({ success: true, equipment: [] });
    mockUpdateTeamScheduleAssignmentMicrophones.mockReset();
    mockUpdateTeamScheduleAssignmentIems.mockReset();
  });

  it("uses complete calendar months and quarters for range presets", () => {
    const lateQuarterDate = new Date("2026-09-28T12:00:00");

    expect(resolveRangePreset("thisMonth", lateQuarterDate)).toEqual({
      start: "2026-09-01",
      end: "2026-09-30",
    });
    expect(resolveRangePreset("nextMonth", lateQuarterDate)).toEqual({
      start: "2026-10-01",
      end: "2026-10-31",
    });
    expect(resolveRangePreset("thisQuarter", lateQuarterDate)).toEqual({
      start: "2026-07-01",
      end: "2026-09-30",
    });
    expect(resolveRangePreset("nextQuarter", lateQuarterDate)).toEqual({
      start: "2026-10-01",
      end: "2026-12-31",
    });
  });

  it("loads shared templates when opening bulk apply only if they are not loaded yet", async () => {
    const user = userEvent.setup();
    mockTemplatesResource.loaded = false;
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Apply template" }));

    expect(await screen.findByRole("heading", { name: "Create plans from templates" })).toBeInTheDocument();
    expect(mockTemplatesResource.ensureLoaded).toHaveBeenCalledTimes(1);
    expect(mockListServicePlanTemplates).not.toHaveBeenCalled();
  });

  it("keeps existing plans readable when no church time zone is available", async () => {
    const user = userEvent.setup();
    mockChurchServiceTimeZone.status = "error";
    mockChurchServiceTimeZone.timeZone = null;
    mockChurchServiceTimeZone.isConfigured = false;
    mockUseTeamsPage.mockReturnValue({
      ...mockUseTeamsPage(),
      serviceTimeZone: "",
    });
    mockListServicePlans.mockResolvedValue({
      success: true,
      servicePlans: [{
        planKey: "sabbath@2026-10-10",
        serviceId: "sabbath",
        date: "2026-10-10",
        startsAt: "2026-10-10T14:00:00.000Z",
        name: "Saved Sabbath plan",
      }],
    });
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::sabbath@2026-10-10",
        churchId: "church-1",
        planKey: "sabbath@2026-10-10",
        serviceId: "sabbath",
        date: "2026-10-10",
        startsAt: "2026-10-10T14:00:00.000Z",
        timezone: "America/New_York",
        name: "Saved Sabbath plan",
        sections: [{
          id: "saved-section",
          name: "Saved order",
          elements: [{
            id: "saved-item",
            type: "free",
            title: plainTextToRichText("Saved order content"),
          }],
        }],
      } as never,
    });

    renderPage();

    expect(await screen.findByRole("heading", { name: "Saved plans" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Saved Sabbath plan.*2026-10-10/ })).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/date-based Service Plans actions are unavailable/i);
    await user.click(screen.getByRole("button", { name: /Saved Sabbath plan.*2026-10-10/ }));

    expect(await screen.findByRole("heading", { name: "Saved Sabbath plan" })).toBeInTheDocument();
    expect(mockGetServicePlan).toHaveBeenCalledWith("church-1", "sabbath@2026-10-10");
  });

  it("opens the specific service plan requested by the Home dashboard", async () => {
    mockListServicePlans.mockResolvedValue({
      success: true,
      servicePlans: [{
        planKey: "sabbath@2026-10-10",
        serviceId: "sabbath",
        date: "2026-10-10",
        startsAt: "2026-10-10T14:00:00.000Z",
        name: "Saved Sabbath plan",
      }],
    });
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::sabbath@2026-10-10",
        churchId: "church-1",
        planKey: "sabbath@2026-10-10",
        serviceId: "sabbath",
        date: "2026-10-10",
        startsAt: "2026-10-10T14:00:00.000Z",
        timezone: "America/New_York",
        name: "Saved Sabbath plan",
        sections: [],
      } as never,
    });

    renderPage({
      pathname: "/teams-and-services/services",
      state: { openServicePlan: { churchId: "church-1", planKey: "sabbath@2026-10-10" } },
    });

    expect(await screen.findByRole("heading", { name: "Saved Sabbath plan" })).toBeInTheDocument();
    expect(mockGetServicePlan).toHaveBeenCalledWith("church-1", "sabbath@2026-10-10");
  });

  it("shows one compact editable custom range input and opens its calendar", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-02T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(screen.getByRole("button", { name: "Range preset: Upcoming" }));
    await user.click(within(screen.getByTestId("range-preset-dropdown-options")).getByRole("button", { name: /^Custom$/i }));

    const customRangeInput = screen.getByRole("textbox", { name: "Custom date range" });
    expect(customRangeInput).toBeInTheDocument();
    expect(screen.getAllByRole("textbox", { name: "Custom date range" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Range preset: Custom" })).toBeInTheDocument();
    expect(screen.queryByLabelText("From")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("To")).not.toBeInTheDocument();
    await user.click(customRangeInput);
    expect(screen.getByRole("grid")).toBeInTheDocument();
    await user.click(screen.getByText("8", { selector: "button" }));
    await user.click(await screen.findByText("12", { selector: "button" }));
    expect(customRangeInput).toHaveValue("10/08/2026 – 10/12/2026");
    jest.useRealTimers();
  });

  it("keeps segmented keyboard editing available for the Custom range", async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest.setSystemTime(new Date("2026-10-02T12:00:00.000Z"));
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(screen.getByRole("button", { name: "Range preset: Upcoming" }));
    await user.click(within(screen.getByTestId("range-preset-dropdown-options")).getByRole("button", { name: /^Custom$/i }));
    const input = screen.getByRole("textbox", { name: "Custom date range" }) as HTMLInputElement;
    const initialValue = input.value;
    await user.click(input);
    await user.keyboard("{ArrowUp}");

    expect(input.value).not.toBe(initialValue);
    expect(input.value).toMatch(/^\d{2}\/\d{2}\/\d{4} – \d{2}\/\d{2}\/\d{4}$/);
    expect(screen.queryByRole("textbox", { name: "Date range" })).not.toBeInTheDocument();
    jest.useRealTimers();
  });

  it("defaults to by-date order with an organize control when multiple services exist", async () => {
    const user = userEvent.setup();
    renderPage();

    const results = screen.getByRole("region", { name: "Service results" });
    expect(within(results).getByRole("heading", { name: "All services" })).toBeInTheDocument();
    expect(within(results).getByRole("group", { name: /Organize services/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^By date$/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Service filter" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Range preset: Upcoming" })).toBeInTheDocument();
    expect(within(results).queryByRole("button", { name: "Service filter" })).not.toBeInTheDocument();
    expect(within(results).queryByRole("button", { name: "Range preset: Upcoming" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Range preset: Upcoming" }));
    expect(within(screen.getByTestId("range-preset-dropdown-options")).getByRole("button", { name: "Upcoming" })).toBeInTheDocument();
    expect(screen.queryByText("Add plan")).not.toBeInTheDocument();
    const planTiles = await screen.findAllByRole("button", { name: /Add plan for /i });
    expect(planTiles.length).toBeGreaterThan(0);
    expect(planTiles[0]).toHaveClass("items-center", "gap-2", "w-full");
    expect(screen.getAllByRole("article").length).toBe(planTiles.length);
    const serviceDateLists = screen.getAllByRole("list", {
      name: /Service occurrences for /,
    });
    expect(serviceDateLists.length).toBeGreaterThan(0);
    serviceDateLists.forEach((list) => {
      expect(list).toHaveClass(
        "grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))]",
        "w-full",
      );
      expect(list).not.toHaveClass("max-w-[90rem]");
    });
    // Service names land on tiles in date order instead of separate section headers.
    expect(
      screen.getAllByText("Sabbath Service").length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("Easter Sunday")).toBeInTheDocument();
  });

  it("keeps the one-time fixture inside Upcoming when the next service is near month end", () => {
    const now = new Date("2026-10-17T16:00:00.000Z");
    const upcomingRange = getUpcomingServiceRange([sabbath], now, "America/New_York");
    const fixtureDate = calendarDateInTimeZone(upcomingOneTimeDate(now), "America/New_York");

    expect(fixtureDate >= upcomingRange.start && fixtureDate <= upcomingRange.end).toBe(true);
    expect(fixtureDate).toBe("2026-10-24");
  });

  it("can switch to by-service cards", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole("heading", { name: "All services" });
    await user.click(screen.getByRole("button", { name: /^By service$/i }));

    expect(screen.getByRole("heading", { name: "Sabbath Service" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Easter Sunday" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "All services" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: /Organize services/i })).toBeInTheDocument();
    const serviceDateLists = screen.getAllByRole("list", {
      name: /Service occurrences for /,
    });
    expect(serviceDateLists.length).toBeGreaterThan(0);
    serviceDateLists.forEach((list) => {
      expect(list).toHaveClass(
        "grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))]",
        "w-full",
      );
      expect(list).not.toHaveClass("max-w-[90rem]");
    });
  });

  it("scopes By service Apply template to that service", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole("heading", { name: "All services" });
    await user.click(screen.getByRole("button", { name: /^By service$/i }));
    await screen.findByRole("heading", { name: "Sabbath Service" });
    const applyTemplateButton = screen.getAllByRole("button", { name: "Apply template" })[0];
    expect(applyTemplateButton).toHaveAttribute("data-variant", "presentPrimary");
    await user.click(applyTemplateButton);

    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    expect(within(dialog).getByRole("checkbox", { name: /Sabbath Service/ })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Easter Sunday/ })).not.toBeChecked();
  });

  it("selects or deselects every service in the Apply template dialog", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole("heading", { name: "All services" });
    await user.click(screen.getByRole("button", { name: /^By service$/i }));
    await screen.findByRole("heading", { name: "Sabbath Service" });
    await user.click(screen.getAllByRole("button", { name: "Apply template" })[0]);

    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    const selectAllButton = within(dialog).getByRole("button", { name: "Select all" });
    expect(within(dialog).getByRole("checkbox", { name: /Sabbath Service/ })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Easter Sunday/ })).not.toBeChecked();

    await user.click(selectAllButton);
    expect(within(dialog).getByRole("checkbox", { name: /Sabbath Service/ })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Easter Sunday/ })).toBeChecked();

    await user.click(within(dialog).getByRole("button", { name: "Deselect all" }));
    expect(within(dialog).getByRole("checkbox", { name: /Sabbath Service/ })).not.toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Easter Sunday/ })).not.toBeChecked();
  });

  it("scopes By date Apply template to selected service filters", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole("heading", { name: "All services" });
    await user.click(screen.getByRole("button", { name: "Service filter" }));
    await user.click(await screen.findByRole("checkbox", { name: "Sabbath Service" }));
    const applyTemplateButton = screen.getByRole("button", { name: "Apply template" });
    expect(applyTemplateButton).toHaveAttribute("data-variant", "presentPrimary");
    await user.click(applyTemplateButton);

    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    expect(within(dialog).getByRole("checkbox", { name: /Sabbath Service/ })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Easter Sunday/ })).not.toBeChecked();
  });

  it("prefers available service defaults once and lets the operator switch modes", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
    const preferred = template("preferred", "Sabbath order", "another-service");
    mockTemplatesResource.data = [preferred];
    useServices([{ ...octoberService, defaultPlanTemplateId: preferred.templateId }]);
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Apply template" }));
    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    const defaults = within(dialog).getByRole("button", { name: "Service defaults" });
    const specific = within(dialog).getByRole("button", { name: "Specific template" });
    await waitFor(() => expect(defaults).toHaveAttribute("aria-pressed", "true"));
    expect(within(dialog).getByText("Sabbath order")).toBeInTheDocument();

    await user.click(specific);
    expect(specific).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByRole("combobox", { name: /Template/ })).toHaveTextContent("Sabbath order");
    expect(defaults).toHaveAttribute("aria-pressed", "false");
  });

  it("shows occurrence rows only for services with occurrences in the inherited range", async () => {
    useServices([oneTimeService("past", "Past service", "2020-01-01"), easterOneTime]);
    mockTemplatesResource.data = [template("any", "Any service")];
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Apply template" }));
    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    expect(within(dialog).queryByRole("checkbox", { name: /Past service/ })).not.toBeInTheDocument();
    expect(within(dialog).getByRole("checkbox", { name: /Easter Sunday/ })).toBeInTheDocument();
    expect(within(dialog).getByText("Date range")).toBeInTheDocument();
  });

  it("reports missing and unavailable defaults without creating those dates", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
    useServices([
      { ...oneTimeService("missing", "Missing default", "2026-10-10"), defaultPlanTemplateId: "deleted-template" },
      oneTimeService("none", "No default", "2026-10-10"),
    ]);
    mockTemplatesResource.data = [template("available", "Available template")];
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Apply template" }));
    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    expect(within(dialog).getByRole("checkbox", { name: /Unavailable default/ })).toBeInTheDocument();
    expect(within(dialog).getByRole("checkbox", { name: /No default template/ })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Service defaults" }));
    expect(within(dialog).getByText("Dates skipped because of missing or unavailable defaults: 2")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Create 0 plans" })).toBeDisabled();
    expect(mockApplyServicePlanTemplateBulk).not.toHaveBeenCalled();
  });

  it("keeps confirmed existing plans out of the preview and request", async () => {
    useServices([easterOneTime]);
    const existingKey = `easter@${oneTimePlainDate}`;
    mockListServicePlans.mockResolvedValue({
      success: true,
      servicePlans: [{ planKey: existingKey, serviceId: "easter", date: oneTimePlainDate, name: "Existing empty plan" }],
    });
    mockTemplatesResource.data = [template("any", "Any service")];
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Apply template" }));
    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    expect(within(dialog).getByText("Existing plans skipped: 1")).toBeInTheDocument();
    expect(within(dialog).getByText(/New plans to create: 0/)).toBeInTheDocument();
    expect(within(dialog).getByRole("checkbox", { name: /1 occurrence · 0 unplanned/ })).toBeChecked();
    expect(within(dialog).getByRole("button", { name: "Create 0 plans" })).toBeDisabled();
    expect(mockApplyServicePlanTemplateBulk).not.toHaveBeenCalled();
  });

  it("shows template loading failures and lets the operator retry the shared resource", async () => {
    mockTemplatesResource.loaded = false;
    mockTemplatesResource.error = new Error("Offline");
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Apply template" }));
    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Could not load service plan templates");
    expect(within(dialog).getByRole("button", { name: "Checking…" })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "Retry template loading" }));
    expect(mockTemplatesResource.refresh).toHaveBeenCalledTimes(1);
  });

  it("blocks creation after plan-status failure until retry confirms the saved plans", async () => {
    useServices([easterOneTime]);
    const existingKey = `easter@${oneTimePlainDate}`;
    mockListServicePlans
      .mockRejectedValueOnce(new Error("Network unavailable"))
      .mockResolvedValueOnce({
        success: true,
        servicePlans: [{ planKey: existingKey, serviceId: "easter", date: oneTimePlainDate, name: "Concurrent plan" }],
      });
    mockTemplatesResource.data = [template("any", "Any service")];
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Apply template" }));
    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not check existing plans");
    expect(within(dialog).getByRole("button", { name: "Checking…" })).toBeDisabled();

    await user.click(within(dialog).getByRole("button", { name: "Retry plan check" }));
    await waitFor(() => expect(within(dialog).getByText("Existing plans skipped: 1")).toBeInTheDocument());
    expect(mockListServicePlans).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByRole("button", { name: "Create 0 plans" })).toBeDisabled();
  });

  it("submits one shared combined occurrence and independent group-service occurrences", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
    const groupA: TeamService = {
      ...sabbath,
      serviceId: "group-a",
      id: "group-a",
      name: "Group A",
      serviceGroupId: "shared-group",
      defaultPlanTemplateId: "group-primary-default",
    };
    const groupB: TeamService = {
      ...oneTimeService("group-b", "Group B", "2026-10-10"),
      serviceGroupId: "shared-group",
      defaultPlanTemplateId: "group-secondary-default",
    };
    useServices([groupA, groupB]);
    mockTemplatesResource.data = [
      template("group-primary-default", "Primary service template"),
      template("group-secondary-default", "Secondary service template"),
      template("other-service-template", "Other service template", "elsewhere"),
    ];
    mockApplyServicePlanTemplateBulk.mockResolvedValue({
      success: true,
      created: [
        "group-a@2026-10-03",
        "group-a@2026-10-17",
      ],
      skippedExisting: ["group-a@2026-10-24"],
      skippedNoTemplate: ["group-a@2026-10-31"],
      failed: [{ planKey: "group:shared-group@2026-10-10", error: "Template was removed" }],
    });
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Apply template" }));
    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    expect(within(dialog).getAllByRole("checkbox", { name: /Group A/ })[0]).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Group A & Group B.*Primary service template/ })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Group A & Group B/ })).not.toHaveAccessibleName(/Secondary service template/);
    await user.click(within(dialog).getByRole("button", { name: "Specific template" }));
    await user.click(within(dialog).getByRole("combobox", { name: /Template/ }));
    await user.click(screen.getByRole("option", { name: "Other service template" }));
    expect(within(dialog).getByRole("button", { name: "Create 5 plans" })).toBeEnabled();

    await user.click(within(dialog).getByRole("button", { name: "Create 5 plans" }));
    await waitFor(() => expect(mockApplyServicePlanTemplateBulk).toHaveBeenCalledTimes(1));
    const [churchId, request] = mockApplyServicePlanTemplateBulk.mock.calls[0];
    expect(churchId).toBe("church-1");
    expect(request.targets).toHaveLength(5);
    expect(request.targets.find((target) => target.groupId)).toMatchObject({
      serviceId: "group-a",
      serviceIds: ["group-a", "group-b"],
      groupId: "shared-group",
      occurrenceId: "group:shared-group@2026-10-10",
    });
    expect(request.targets.filter((target) => !target.groupId).map((target) => target.serviceId)).toEqual([
      "group-a", "group-a", "group-a", "group-a",
    ]);
    expect(request.existingPlanMode).toBe("skip");
    expect(request.templateId).toBe("other-service-template");
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Created 2 service plans. 1 existing plan was skipped. 1 plan was skipped because a template was unavailable. 1 could not be created.",
    );
  });

  it("never submits a partial combined target containing an archived group member", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
    const activeMember: TeamService = {
      ...sabbath,
      serviceId: "active-member-a",
      id: "active-member-a",
      name: "Active member A",
      serviceGroupId: "archived-group",
    };
    const secondActiveMember: TeamService = {
      ...activeMember,
      serviceId: "active-member-b",
      id: "active-member-b",
      name: "Active member B",
      serviceGroupId: "archived-group",
    };
    const archivedMember: TeamService = {
      ...oneTimeService("archived-member", "Archived member", "2026-10-10", "2026-10-11T00:00:00.000Z"),
      serviceGroupId: "archived-group",
    };
    useServices([activeMember, secondActiveMember, archivedMember]);
    mockTemplatesResource.data = [template("any", "Any service")];
    mockApplyServicePlanTemplateBulk.mockResolvedValue({
      success: true,
      created: [],
      skippedExisting: [],
      skippedNoTemplate: [],
      failed: [],
    });
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Apply template" }));
    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    expect(within(dialog).queryByRole("checkbox", { name: /Archived member/ })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Create 4 plans" }));
    await waitFor(() => expect(mockApplyServicePlanTemplateBulk).toHaveBeenCalledTimes(1));
    const request = mockApplyServicePlanTemplateBulk.mock.calls[0][1];
    expect(request.targets).toHaveLength(4);
    expect(request.targets.every((target) => target.groupId === "archived-group")).toBe(true);
    expect(request.targets.every((target) => target.serviceIds.length === 2)).toBe(true);
    expect(request.targets.every((target) => !target.serviceIds.includes("archived-member"))).toBe(true);
  });

  it("does not show or create a service that has no occurrences in the selected range", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
    const activeMember: TeamService = {
      ...sabbath,
      serviceId: "active-member",
      id: "active-member",
      name: "Active member",
      serviceGroupId: "archived-group",
    };
    useServices([activeMember, oneTimeService("no-occurrences", "No occurrences", "2020-01-01")]);
    mockTemplatesResource.data = [template("any", "Any service")];
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Apply template" }));
    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    expect(within(dialog).getByRole("checkbox", { name: /Active member/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole("checkbox", { name: /No occurrences/ })).not.toBeInTheDocument();
  });

  it("blocks actual target sets above the 100-plan API limit", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2027-01-01T12:00:00.000Z"));
    const manyServices = Array.from({ length: 8 }, (_, index): TeamService => ({
      ...sabbath,
      id: `limit-${index}`,
      serviceId: `limit-${index}`,
      name: `Limit service ${index}`,
    }));
    useServices(manyServices);
    mockTemplatesResource.data = [template("any", "Any service")];
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Range preset: Upcoming" }));
    await user.click(within(screen.getByTestId("range-preset-dropdown-options")).getByRole("button", { name: "This quarter" }));
    await user.click(screen.getByRole("button", { name: "Apply template" }));
    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("limit is 100");
    expect(within(dialog).getByRole("button", { name: "Create 104 plans" })).toBeDisabled();
    expect(mockApplyServicePlanTemplateBulk).not.toHaveBeenCalled();
  });

  it("disables every modal edit control while the create request is pending", async () => {
    useServices([easterOneTime]);
    let finishCreate!: (value: {
      success: true;
      created: string[];
      skippedExisting: string[];
      skippedNoTemplate: string[];
      failed: [];
    }) => void;
    mockTemplatesResource.data = [template("any", "Any service")];
    mockApplyServicePlanTemplateBulk.mockReturnValue(new Promise((resolve) => {
      finishCreate = resolve as typeof finishCreate;
    }));
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Apply template" }));
    const dialog = await screen.findByRole("dialog", { name: "Create plans from templates" });
    const create = within(dialog).getByRole("button", { name: "Create 1 plan" });
    await user.click(create);
    expect(await within(dialog).findByRole("button", { name: "Creating…" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Service defaults" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Specific template" })).toBeDisabled();
    expect(within(dialog).getByRole("combobox", { name: /Template/ })).toBeDisabled();
    expect(within(dialog).getByRole("checkbox", { name: /Easter Sunday/ })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();

    await act(async () => finishCreate({
      success: true,
      created: [`easter@${oneTimePlainDate}`],
      skippedExisting: [],
      skippedNoTemplate: [],
      failed: [],
    }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Create plans from templates" })).not.toBeInTheDocument());
  });

  it("lists each service's occurrences as date tiles without repeating Add plan labels", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole("heading", { name: "All services" });
    await user.click(screen.getByRole("button", { name: /^By service$/i }));

    expect(screen.getByRole("heading", { name: "Sabbath Service" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Easter Sunday" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Service filter" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Range preset: Upcoming" })).toBeInTheDocument();
    expect(screen.queryByText("Add plan")).not.toBeInTheDocument();
    expect(
      (await screen.findAllByRole("button", { name: /Add plan for /i })).length,
    ).toBeGreaterThan(0);
  });

  it("shows mild plan-status placeholders until service plans load", async () => {
    let resolvePlans!: (value: {
      success: true;
      servicePlans: [];
    }) => void;
    mockListServicePlans.mockReturnValue(
      new Promise((resolve) => {
        resolvePlans = resolve;
      }),
    );

    renderPage();

    expect(
      await screen.findByRole("status", { name: /Loading plan status/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText("None planned")).not.toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^Plan for /i }).length,
    ).toBeGreaterThan(0);

    await act(async () => {
      resolvePlans({ success: true, servicePlans: [] });
    });

    expect(
      (await screen.findAllByText("None planned")).length,
    ).toBeGreaterThan(0);
    expect(
      (await screen.findAllByRole("button", { name: /Add plan for /i })).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole("status", { name: /Loading plan status/i }),
    ).not.toBeInTheDocument();
  });

  it("marks an occurrence that already has a saved plan as Open plan", async () => {
    mockListServicePlans.mockResolvedValue({
      success: true,
      servicePlans: [
        {
          planKey: `easter@${oneTimePlainDate}`,
          serviceId: "easter",
          date: oneTimePlainDate,
          name: "Easter Sunday",
        },
      ],
    });

    renderPage();

    const openPlan = await screen.findByRole("button", { name: /Open plan for /i });
    expect(openPlan).toBeInTheDocument();
    const planCard = screen.getAllByRole("article").find((article) =>
      within(article).queryByRole("button", { name: /Open plan for /i }),
    );
    expect(planCard).toHaveClass("border-emerald-500/30");
  });

  it("opens a saved plan in read mode from the plan list", async () => {
    const user = userEvent.setup();
    mockListServicePlans.mockResolvedValue({
      success: true,
      servicePlans: [
        {
          planKey: `easter@${oneTimePlainDate}`,
          serviceId: "easter",
          date: oneTimePlainDate,
          name: "Easter Sunday",
        },
      ],
    });
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: `church-1::easter@${oneTimePlainDate}`,
        churchId: "church-1",
        planKey: `easter@${oneTimePlainDate}`,
        serviceId: "easter",
        date: oneTimePlainDate,
        name: "Easter Sunday",
        sections: [{ id: "section-1", name: "Worship", elements: [] }],
      } as never,
    });

    renderPage();
    await user.click(await screen.findByRole("button", { name: /Open plan for /i }));

    expect(await screen.findByRole("button", { name: /^Edit$/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Done$/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Edit$/i }));
    expect(screen.getByRole("button", { name: /^Done$/i })).toBeInTheDocument();
  });

  it("shows Services-only users plan-scoped serving names without schedule access", async () => {
    const user = userEvent.setup();
    mockListServicePlans.mockResolvedValue({
      success: true,
      servicePlans: [{
        planKey: `easter@${oneTimePlainDate}`,
        serviceId: "easter",
        date: oneTimePlainDate,
        name: "Easter Sunday",
      }],
    });
    mockGetServicePlanAssignments.mockResolvedValue({
      success: true,
      assignments: [{
        teamId: "worship",
        teamName: "Worship",
        role: "Keys",
        name: "Avery Stone",
      }],
    });
    mockUseTeamsPage.mockReturnValue({
      ...mockUseTeamsPage(),
      hasTeamsWorkspaceAccess: false,
    });

    renderPage();
    await user.click(await screen.findByRole("button", { name: /Open plan for .*Easter Sunday/i }));
    await user.click(await screen.findByRole("tab", { name: "People / Who's serving" }));

    expect(await screen.findByText("Avery Stone")).toBeInTheDocument();
    expect(screen.getByText("Worship")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "View schedule" })).not.toBeInTheDocument();
    expect(mockGetServicePlanAssignments).toHaveBeenCalledWith(
      "church-1",
      `easter@${oneTimePlainDate}`,
    );
  });

  it("opens the plan editor for a clicked date and can navigate back to the list", async () => {
    const user = userEvent.setup();
    // Only the one-time service, so the single tile below is unambiguously its
    // only occurrence — the weekly Sabbath can land on the same date and render
    // a tile with an identical label.
    mockUseTeamsPage.mockReturnValue({
      pageData: {
        services: [easterOneTime],
        positions: [],
        teams: [],
        schedules: [],
        members: [],
      },
      canEditTeams: true,
      hydrateSchedules: mockHydrateSchedules,
      hydratingScheduleIds: [],
    });
    mockTemplatesResource.loaded = false;
    renderPage();

    await screen.findByRole("heading", { name: "Easter Sunday" });
    const addPlanButtons = await screen.findAllByRole("button", {
      name: /Add plan for /i,
    });
    expect(addPlanButtons).toHaveLength(1);
    await user.click(addPlanButtons[0]);

    expect(
      await screen.findByRole("button", { name: /Back to Services/i }),
    ).toBeInTheDocument();
    await waitFor(() => expect(mockTemplatesResource.ensureLoaded).toHaveBeenCalledTimes(1));
    expect(mockListServicePlanTemplates).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    ).toBeInTheDocument();
    // Mobile keeps the serving roster inside the same four-tab workspace.
    expect(
      screen.getByRole("tab", { name: /Who's serving/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    // One-time Easter has a single occurrence in range — both ends disabled.
    expect(screen.getByRole("button", { name: /Previous plan/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Next plan/i })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /Back to Services/i }));
    expect(await screen.findByRole("heading", { name: "Easter Sunday" })).toBeInTheDocument();
  });

  it("navigates to the previous and next plan for the same service from the header", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-20T12:00:00"));
    // Plan navigation remains in the editing header on desktop; the mobile
    // editor intentionally hides those controls while editing.
    window.matchMedia = makeMatchMedia(true);
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    mockGetServicePlan.mockImplementation(async (_churchId, planKey) => ({
      success: true,
      servicePlan: {
        planId: `church-1::${planKey}`,
        churchId: "church-1",
        planKey,
        serviceId: "sabbath",
        date: planKey.split("@")[1],
        name: "Sabbath Service",
        sections: [{ id: "section-1", name: "Worship", elements: [] }],
      } as never,
    }));

    renderPage();
    // Flush listServicePlans microtasks so plan-status setState stays inside act
    // under fake timers.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await screen.findByRole("heading", { name: "All services" });
    await user.click(screen.getByRole("button", { name: "Service filter" }));
    await user.click(await screen.findByRole("checkbox", { name: "Sabbath Service" }));

    await screen.findByRole("heading", { name: "Sabbath Service" });
    const sabbathTiles = await screen.findAllByRole("button", {
      name: /Add plan for /i,
    });
    // Second Sabbath tile so both previous and next exist in the window.
    expect(sabbathTiles.length).toBeGreaterThan(2);
    await user.click(sabbathTiles[1]);

    expect(
      await screen.findByRole("heading", { name: "Sabbath Service" }),
    ).toBeInTheDocument();
    const previous = screen.getByRole("button", { name: /Previous plan/i });
    const next = screen.getByRole("button", { name: /Next plan/i });
    expect(previous).toBeEnabled();
    expect(next).toBeEnabled();
    expect(await screen.findByRole("button", { name: /^Edit$/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Edit$/i }));
    expect(screen.getByRole("button", { name: /^Done$/i })).toBeInTheDocument();

    const dateBeforeNext = screen.getByText(/2026/).textContent;
    await user.click(next);
    await waitFor(() => {
      expect(screen.getByText(/2026/).textContent).not.toBe(dateBeforeNext);
    });
    expect(await screen.findByRole("button", { name: /^Edit$/i })).toBeInTheDocument();
    const dateAfterNext = screen.getByText(/2026/).textContent;

    await user.click(screen.getByRole("button", { name: /Previous plan/i }));
    await waitFor(() => {
      expect(screen.getByText(/2026/).textContent).toBe(dateBeforeNext);
    });
    expect(await screen.findByRole("button", { name: /^Edit$/i })).toBeInTheDocument();
    expect(dateAfterNext).not.toBe(dateBeforeNext);

    jest.useRealTimers();
  });

  it("summarizes who's serving with a fill count and links a row into the schedule", async () => {
    const user = userEvent.setup();
    const occurrenceId = oneTimeOccurrenceId;
    mockUseTeamsPage.mockReturnValue({
      pageData: {
        services: [
          {
            ...easterOneTime,
            positionRequirements: [{ positionId: "position-vocal", count: 2 }],
          },
        ],
        positions: [
          {
            positionId: "position-vocal",
            churchId: "church-1",
            teamId: "team-1",
            name: "Vocal",
          },
        ],
        teams: [
          {
            teamId: "team-1",
            churchId: "church-1",
            name: "Worship",
            memberIds: [],
          },
        ],
        members: [
          {
            memberId: "member-1",
            churchId: "church-1",
            firstName: "Avery",
            lastName: "Stone",
            positionIds: [],
            blockoutDates: [],
          },
        ],
        schedules: [
          {
            scheduleId: "schedule-1",
            churchId: "church-1",
            name: "August",
            teamId: "team-1",
            serviceIds: ["easter"],
            occurrences: [
              {
                occurrenceId,
                serviceId: "easter",
                name: "Easter Sunday",
                startsAt: oneTimeStartsAt,
              },
            ],
            assignments: {
              [occurrenceId]: {
                "position-vocal::0": { primaryMemberId: "member-1" },
              },
            },
          },
        ],
      },
      canEditTeams: true,
      hydrateSchedules: mockHydrateSchedules,
      hydratingScheduleIds: [],
    });

    renderPage();
    const addPlanButtons = await screen.findAllByRole("button", {
      name: /Add plan for /i,
    });
    await user.click(addPlanButtons[addPlanButtons.length - 1]);

    await user.click(screen.getByRole("tab", { name: /Who's serving/i }));

    const servingSheet = await screen.findByRole("tabpanel", {
      name: /Who's serving/i,
    });
    expect(within(servingSheet).getByText("Avery Stone")).toBeInTheDocument();
    // Both vocal slots are required, only one is filled.
    expect(
      within(servingSheet).getByLabelText("1 of 2 positions filled"),
    ).toBeInTheDocument();

    await user.click(
      within(servingSheet).getByRole("button", {
        name: /Fill 1 open position for Worship/i,
      }),
    );
    expect(await screen.findByText("Schedules page")).toBeInTheDocument();
  });

  // The bootstrap only hydrates schedules around today. A plan outside that
  // window used to render the summary away and show an empty roster, which is
  // indistinguishable from nobody being scheduled.
  it("says who's serving hasn't loaded instead of showing an empty roster", async () => {
    const user = userEvent.setup();
    const summarySchedule = {
      scheduleId: "schedule-1",
      churchId: "church-1",
      name: "August",
      teamId: "team-1",
      serviceIds: ["easter"],
      occurrences: [
        {
          occurrenceId: oneTimeOccurrenceId,
          serviceId: "easter",
          name: "Easter Sunday",
          startsAt: oneTimeStartsAt,
        },
      ],
      // What the bootstrap ships for a schedule outside the hydration window.
      assignmentsOmitted: true,
    };
    mockUseTeamsPage.mockReturnValue({
      pageData: {
        services: [
          {
            ...easterOneTime,
            positionRequirements: [{ positionId: "position-vocal", count: 1 }],
          },
        ],
        positions: [
          {
            positionId: "position-vocal",
            churchId: "church-1",
            teamId: "team-1",
            name: "Vocal",
          },
        ],
        teams: [
          { teamId: "team-1", churchId: "church-1", name: "Worship", memberIds: [] },
        ],
        members: [],
        schedules: [summarySchedule],
      },
      canEditTeams: true,
      hydrateSchedules: mockHydrateSchedules,
      hydratingScheduleIds: [],
    });

    renderPage();
    const addPlanButtons = await screen.findAllByRole("button", {
      name: /Add plan for /i,
    });
    await user.click(addPlanButtons[addPlanButtons.length - 1]);
    await user.click(screen.getByRole("tab", { name: /Who's serving/i }));

    const servingSheet = await screen.findByRole("tabpanel", {
      name: /Who's serving/i,
    });
    expect(
      within(servingSheet).getByText(/hasn't loaded, so names may be missing/i),
    ).toBeInTheDocument();
    // And the missing cells are fetched rather than left as a dead end.
    expect(mockHydrateSchedules).toHaveBeenCalledWith(["schedule-1"]);
  });

  it("names the microphones a scheduled person is holding in Who's serving", async () => {
    const user = userEvent.setup();
    const occurrenceId = oneTimeOccurrenceId;
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [
        { id: "mic-lead", name: "Lead", type: "Handheld", color: "#22d3ee" },
      ],
      audiences: [],
    });
    mockUseTeamsPage.mockReturnValue({
      pageData: {
        services: [
          {
            ...easterOneTime,
            positionRequirements: [{ positionId: "position-vocal", count: 1 }],
          },
        ],
        positions: [
          {
            positionId: "position-vocal",
            churchId: "church-1",
            teamId: "team-1",
            name: "Vocal",
          },
        ],
        teams: [
          {
            teamId: "team-1",
            churchId: "church-1",
            name: "Worship",
            memberIds: [],
            usesMicrophoneAssignments: true,
          },
        ],
        members: [
          {
            memberId: "member-1",
            churchId: "church-1",
            firstName: "Avery",
            lastName: "Stone",
            positionIds: [],
            blockoutDates: [],
          },
        ],
        schedules: [
          {
            scheduleId: "schedule-1",
            churchId: "church-1",
            name: "August",
            teamId: "team-1",
            serviceIds: ["easter"],
            occurrences: [
              {
                occurrenceId,
                serviceId: "easter",
                name: "Easter Sunday",
                startsAt: oneTimeStartsAt,
              },
            ],
            assignments: {
              [occurrenceId]: {
                "position-vocal::0": { primaryMemberId: "member-1" },
              },
            },
            microphoneAssignments: {
              [occurrenceId]: { "position-vocal::0": ["mic-lead"] },
            },
          },
        ],
      },
      canEditTeams: true,
      hydrateSchedules: mockHydrateSchedules,
      hydratingScheduleIds: [],
    });

    renderPage();
    const addPlanButtons = await screen.findAllByRole("button", {
      name: /Add plan for /i,
    });
    await user.click(addPlanButtons[addPlanButtons.length - 1]);

    await user.click(screen.getByRole("tab", { name: /Who's serving/i }));

    const servingSheet = await screen.findByRole("tabpanel", {
      name: /Who's serving/i,
    });
    expect(within(servingSheet).getByText("Avery Stone")).toBeInTheDocument();
    expect(within(servingSheet).getByText("Vocal")).toBeInTheDocument();
    expect(within(servingSheet).getByText("Lead")).toBeInTheDocument();
    // Members are read-only; schedule edits go through the team Edit control.
    expect(
      within(servingSheet).getByRole("button", {
        name: /Edit Worship schedule/i,
      }),
    ).toBeInTheDocument();
    expect(
      within(servingSheet).queryByRole("button", {
        name: /Avery Stone on Vocal/i,
      }),
    ).not.toBeInTheDocument();
  });

  it("keeps the newer IEM response from being overwritten by an older mic response", async () => {
    const user = userEvent.setup();
    let resolveMicrophone!: (value: { success: boolean; schedule: Record<string, unknown> }) => void;
    let resolveIem!: (value: { success: boolean; schedule: Record<string, unknown> }) => void;
    const microphoneResponse = new Promise<{ success: boolean; schedule: Record<string, unknown> }>((resolve) => {
      resolveMicrophone = resolve;
    });
    const iemResponse = new Promise<{ success: boolean; schedule: Record<string, unknown> }>((resolve) => {
      resolveIem = resolve;
    });
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [{ id: "mic-orange", name: "Orange", type: "Handheld", color: "#f97316" }],
      audiences: [],
    });
    mockGetServiceEquipment.mockResolvedValue({
      success: true,
      equipment: [{ id: "iem-black", category: "iem", name: "Black", subtype: "wireless-beltpack" }],
    });
    mockUpdateTeamScheduleAssignmentMicrophones.mockReturnValue(microphoneResponse as never);
    mockUpdateTeamScheduleAssignmentIems.mockReturnValue(iemResponse as never);

    const occurrenceId = oneTimeOccurrenceId;
    const baseSchedule = {
      scheduleId: "schedule-1",
      churchId: "church-1",
      name: "August",
      teamId: "team-1",
      serviceIds: ["easter"],
      occurrences: [{ occurrenceId, serviceId: "easter", name: "Easter Sunday", startsAt: oneTimeStartsAt }],
      assignments: { [occurrenceId]: { "position-vocal::0": { primaryMemberId: "member-1" } } },
      microphoneAssignments: {},
      iemAssignments: {},
    };
    mockUseTeamsPage.mockReturnValue({
      pageData: {
        services: [{ ...easterOneTime, positionRequirements: [{ positionId: "position-vocal", count: 1 }] }],
        positions: [{ positionId: "position-vocal", churchId: "church-1", teamId: "team-1", name: "Vocal" }],
        teams: [{ teamId: "team-1", churchId: "church-1", name: "Worship", memberIds: [], usesMicrophoneAssignments: true, usesIemAssignments: true }],
        members: [{ memberId: "member-1", churchId: "church-1", firstName: "Avery", lastName: "Stone", positionIds: [], blockoutDates: [] }],
        schedules: [baseSchedule],
      },
      canEditTeams: true,
      hydrateSchedules: mockHydrateSchedules,
      hydratingScheduleIds: [],
      upsertData: mockUpsertData,
      trackTeamsSave: mockTrackTeamsSave,
    });

    renderPage();
    await user.click((await screen.findAllByRole("button", { name: /Add plan for /i }))[0]);
    await user.click(await screen.findByRole("tab", { name: /Equipment assignments/i }));

    await user.click(await screen.findByRole("combobox", { name: /Microphone for Avery Stone \(Vocal\)$/i }));
    await user.click(await screen.findByRole("option", { name: /Orange/i }));
    await user.click(await screen.findByRole("combobox", { name: /Microphone for Avery Stone \(Vocal\) IEM/i }));
    await user.click(await screen.findByRole("option", { name: /Black/i }));

    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentMicrophones).toHaveBeenCalledTimes(1));
    expect(mockUpdateTeamScheduleAssignmentIems).not.toHaveBeenCalled();
    resolveMicrophone({
      success: true,
      schedule: { ...baseSchedule, microphoneAssignments: { [occurrenceId]: { "position-vocal::0": ["mic-orange"] } } },
    });
    await Promise.resolve();
    await waitFor(() => expect(mockUpdateTeamScheduleAssignmentIems).toHaveBeenCalledTimes(1));
    resolveIem({
      success: true,
      schedule: {
        ...baseSchedule,
        microphoneAssignments: { [occurrenceId]: { "position-vocal::0": ["mic-orange"] } },
        iemAssignments: { [occurrenceId]: { "position-vocal::0": ["iem-black"] } },
      },
    });
    await Promise.resolve();

    expect(mockUpdateTeamScheduleAssignmentMicrophones).toHaveBeenCalledWith(
      "church-1",
      "schedule-1",
      { serviceId: occurrenceId, positionSlotKey: "position-vocal::0", microphoneIds: ["mic-orange"] },
    );
    expect(mockUpdateTeamScheduleAssignmentIems).toHaveBeenCalledWith(
      "church-1",
      "schedule-1",
      { serviceId: occurrenceId, positionSlotKey: "position-vocal::0", iemIds: ["iem-black"] },
    );
    await waitFor(() => expect(mockUpsertData).toHaveBeenCalledTimes(2));
    expect(mockUpsertData).toHaveBeenCalledWith("schedules", "scheduleId", expect.objectContaining({
      microphoneAssignments: { [occurrenceId]: { "position-vocal::0": ["mic-orange"] } },
      iemAssignments: { [occurrenceId]: { "position-vocal::0": ["iem-black"] } },
    }));
  });

  it("lists the positions the service needs when no schedule covers the date", async () => {
    const user = userEvent.setup();
    mockUseTeamsPage.mockReturnValue({
      pageData: {
        services: [
          {
            ...easterOneTime,
            positionRequirements: [
              { positionId: "position-vocal", count: 2 },
              { positionId: "position-foh", count: 1 },
            ],
          },
        ],
        positions: [
          {
            positionId: "position-vocal",
            churchId: "church-1",
            teamId: "team-1",
            name: "Vocal",
          },
          {
            positionId: "position-foh",
            churchId: "church-1",
            teamId: "team-2",
            name: "Front of House",
          },
        ],
        teams: [
          { teamId: "team-1", churchId: "church-1", name: "Worship", memberIds: [] },
          {
            teamId: "team-2",
            churchId: "church-1",
            name: "Technical",
            memberIds: [],
          },
        ],
        members: [],
        schedules: [],
      },
      canEditTeams: true,
      hydrateSchedules: mockHydrateSchedules,
      hydratingScheduleIds: [],
    });

    renderPage();
    const addPlanButtons = await screen.findAllByRole("button", {
      name: /Add plan for /i,
    });
    await user.click(addPlanButtons[addPlanButtons.length - 1]);

    await user.click(screen.getByRole("tab", { name: /Who's serving/i }));

    const servingSheet = await screen.findByRole("tabpanel", {
      name: /Who's serving/i,
    });
    // Requirements are grouped under the team that owns each position.
    expect(within(servingSheet).getByText("Worship")).toBeInTheDocument();
    expect(within(servingSheet).getByText("Technical")).toBeInTheDocument();
    expect(within(servingSheet).getByText("Vocal")).toBeInTheDocument();
    expect(within(servingSheet).getByText("×2")).toBeInTheDocument();
    expect(within(servingSheet).getByText("Front of House")).toBeInTheDocument();
    expect(within(servingSheet).getAllByText("Not scheduled yet")).toHaveLength(2);
    expect(
      within(servingSheet).getByLabelText("0 of 2 positions filled"),
    ).toBeInTheDocument();
    // Nothing to open, so the team header has no Edit control.
    expect(
      within(servingSheet).queryByRole("button", { name: /Edit .+ schedule/i }),
    ).not.toBeInTheDocument();
  });

  it("fetches the plan summary list for the current church on mount", async () => {
    renderPage();
    await waitFor(() => expect(mockListServicePlans).toHaveBeenCalledWith("church-1"));
    expect(
      await screen.findAllByRole("button", { name: /Add plan for /i }),
    ).not.toHaveLength(0);
  });

  it("filters the list to a single service", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole("heading", { name: "All services" });
    expect(screen.getByText("Easter Sunday")).toBeInTheDocument();
    await screen.findAllByRole("button", { name: /Add plan for /i });
    await user.click(screen.getByRole("button", { name: "Service filter" }));
    await user.click(await screen.findByRole("checkbox", { name: "Sabbath Service" }));

    expect(screen.getByRole("heading", { name: "Sabbath Service" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Easter Sunday" })).not.toBeInTheDocument();
  });

  it("resolves Upcoming from the selected service", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-09-15T12:00:00.000Z"));
    useServices([octoberService, novemberService]);
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    expectDisplayedRange("2026-10-01", "2026-10-31");
    await user.click(screen.getByRole("button", { name: "Service filter" }));
    await user.click(screen.getByRole("checkbox", { name: "November Service" }));
    expectDisplayedRange("2026-11-01", "2026-11-30");

    jest.useRealTimers();
    setServerTimeOffset(0);
  });

  it("resolves Upcoming from the server date across midnight", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-31T23:30:00-04:00"));
    setServerTimeOffset(2 * 60 * 60 * 1000);
    const lateOctoberService = oneTimeService("late-october", "Late October", "2026-10-31");
    lateOctoberService.dateTimeISO = new Date("2026-10-31T23:45:00-04:00").toISOString();
    useServices([lateOctoberService]);

    renderPage();

    expectDisplayedRange("2026-11-01", "2026-11-30");
  });

  it("resolves October when only the October service is selected", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-09-15T12:00:00.000Z"));
    useServices([octoberService, novemberService]);
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(screen.getByRole("button", { name: "Service filter" }));
    await user.click(screen.getByRole("checkbox", { name: "October Service" }));
    expectDisplayedRange("2026-10-01", "2026-10-31");

    jest.useRealTimers();
  });

  it("uses the earliest occurrence when multiple services are selected", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-09-15T12:00:00.000Z"));
    useServices([octoberService, novemberService]);
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(screen.getByRole("button", { name: "Service filter" }));
    await user.click(screen.getByRole("checkbox", { name: "November Service" }));
    await user.click(screen.getByRole("checkbox", { name: "October Service" }));
    expectDisplayedRange("2026-10-01", "2026-10-31");

    jest.useRealTimers();
  });

  it("returns Upcoming to all active services when the service filter is cleared", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-09-15T12:00:00.000Z"));
    useServices([octoberService, novemberService]);
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(screen.getByRole("button", { name: "Service filter" }));
    await user.click(screen.getByRole("checkbox", { name: "November Service" }));
    expectDisplayedRange("2026-11-01", "2026-11-30");
    await user.click(screen.getByRole("checkbox", { name: "All services" }));
    expectDisplayedRange("2026-10-01", "2026-10-31");

    jest.useRealTimers();
  });

  it("uses the restored service filter for the initial Upcoming range", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-09-15T12:00:00.000Z"));
    useServices([octoberService, novemberService]);
    writePlansFilterPreferences("church-1", {
      serviceIds: ["november"],
      organizeMode: "byDate",
    });

    renderPage();

    expectDisplayedRange("2026-11-01", "2026-11-30");
    expect(screen.getByRole("heading", { name: "November Service" })).toBeInTheDocument();
    jest.useRealTimers();
  });

  it("ignores inactive services left in the saved service filter", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-09-15T12:00:00.000Z"));
    const inactiveOctoberService = oneTimeService(
      "inactive-october",
      "Inactive October Service",
      "2026-10-10",
      "2026-08-01T00:00:00.000Z",
    );
    useServices([inactiveOctoberService, novemberService]);
    writePlansFilterPreferences("church-1", {
      serviceIds: ["inactive-october"],
      organizeMode: "byDate",
    });

    renderPage();

    expectDisplayedRange("2026-11-01", "2026-11-30");
    expect(screen.queryByText("Inactive October Service")).not.toBeInTheDocument();
    jest.useRealTimers();
  });

  it("keeps a custom range when the service filter changes", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-09-15T12:00:00.000Z"));
    useServices([octoberService, novemberService]);
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    renderPage();

    await user.click(screen.getByRole("button", { name: "Range preset: Upcoming" }));
    await user.click(within(screen.getByTestId("range-preset-dropdown-options")).getByRole("button", { name: "Custom" }));
    const rangeInput = screen.getByRole("textbox", { name: "Custom date range" });
    const originalCustomRange = (rangeInput as HTMLInputElement).value;
    await user.click(screen.getByRole("button", { name: "Service filter" }));
    await user.click(screen.getByRole("checkbox", { name: "November Service" }));

    expect(screen.getByRole("button", { name: "Range preset: Custom" })).toBeInTheDocument();
    expect(rangeInput).toHaveValue(originalCustomRange);

    jest.useRealTimers();
  });

  it("allows multiple services to be selected", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole("heading", { name: "All services" });
    await user.click(screen.getByRole("button", { name: "Service filter" }));
    await user.click(await screen.findByRole("checkbox", { name: "Sabbath Service" }));
    await user.click(await screen.findByRole("checkbox", { name: "Easter Sunday" }));

    expect(screen.getByRole("heading", { name: "2 services selected" })).toBeInTheDocument();
    expect(
      await screen.findAllByRole("button", { name: /Easter Sunday/i }),
    ).not.toHaveLength(0);
    expect(
      await screen.findAllByRole("button", { name: /Sabbath Service/i }),
    ).not.toHaveLength(0);
  });

  it("marks the soonest upcoming occurrence with an Up next badge", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-20T12:00:00"));

    renderPage();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(await screen.findByText(/Up next/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /up next/i }),
    ).toBeInTheDocument();
    await screen.findAllByRole("button", { name: /Add plan for /i });

    jest.useRealTimers();
  });

  it("marks a same-day occurrence that already started with a Today badge", async () => {
    // After the morning service starts it is no longer Up next, but operators
    // still need a same-day marker on the tile.
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-25T18:00:00"));

    renderPage();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    // Upcoming now targets the month of the next future service (August here).
    // Select July to keep this test focused on the same-day marker contract.
    await user.click(screen.getByRole("button", { name: "Range preset: Upcoming" }));
    await user.click(within(screen.getByTestId("range-preset-dropdown-options")).getByRole("button", { name: "This month" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(await screen.findByText(/^Today$/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /, today/i }),
    ).toBeInTheDocument();

    jest.useRealTimers();
  });

  it("excludes a one-time service whose fixed date falls outside the selected range", async () => {
    // Regression test: a one-time service's single occurrence used to always
    // show regardless of the selected Range preset, since only recurring
    // services were filtered by window — long-past one-time services (e.g.
    // old test data) would leak into the selected range forever.
    const longAgoOneTime: TeamService = {
      id: "long-ago",
      serviceId: "long-ago",
      churchId: "church-1",
      name: "Old Test Service",
      timerType: "countdown",
      reccurence: "one_time",
      dateTimeISO: "2020-01-01T14:00:00.000Z",
    };
    mockUseTeamsPage.mockReturnValue({
      pageData: {
        services: [sabbath, easterOneTime, longAgoOneTime],
        positions: [],
        teams: [],
        schedules: [],
        members: [],
      },
      canEditTeams: true,
      hydrateSchedules: mockHydrateSchedules,
      hydratingScheduleIds: [],
    });

    renderPage();

    await screen.findByRole("heading", { name: "All services" });
    expect(screen.getByText("Easter Sunday")).toBeInTheDocument();
    await screen.findAllByRole("button", { name: /Add plan for /i });
    expect(screen.queryByText("Old Test Service")).not.toBeInTheDocument();
  });
});
