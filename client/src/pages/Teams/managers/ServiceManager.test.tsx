import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import type { ContextType } from "react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import ServiceManager from "./ServiceManager";
import { ToastProvider } from "../../../context/toastContext";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { TeamsNavigationGuardProvider } from "../TeamsNavigationGuardContext";
import type { TeamPosition, TeamRecord, TeamService } from "../../../api/authTypes";
import type { ServiceTime } from "../../../types";
import type { ServicePlanTemplate } from "../../../types/servicePlan";
import { toTeamService } from "../teamsUtils";
import { listPlanningCenterServiceTypes } from "../../../api/planningCenter";

jest.mock("../../../api/planningCenter", () => ({
  listPlanningCenterServiceTypes: jest.fn(),
}));

const mockListPlanningCenterServiceTypes = jest.mocked(listPlanningCenterServiceTypes);

const mockDispatch = jest.fn();
let mockSelectorState: unknown = {};

jest.mock("../../../hooks", () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: unknown) => unknown) => selector(mockSelectorState),
}));

jest.mock("../../../context/churchServiceTimeZone", () => ({
  useChurchServiceTimeZone: () => ({
    status: "ready",
    timeZone: "America/New_York",
    isConfigured: true,
    legacyTimeZoneSuggestion: null,
    refresh: jest.fn(),
  }),
}));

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

let originalMatchMedia: typeof window.matchMedia;

const service = (overrides: Partial<TeamService>): TeamService => ({
  id: overrides.serviceId || "service",
  serviceId: overrides.serviceId || "service",
  churchId: "church-1",
  name: "Service",
  timerType: "countdown",
  reccurence: "weekly",
  dayOfWeek: 0,
  time: "10:00",
  ...overrides,
});

const roundTripPersistedService = (service: ServiceTime): ServiceTime =>
  JSON.parse(
    JSON.stringify(service, (_key, value: unknown) =>
      value === undefined ? null : value,
    ),
  ) as ServiceTime;

const toPersistedTeamService = (service: ServiceTime) =>
  toTeamService(roundTripPersistedService(service));

const simulateFirebaseRtdbPersistence = <T,>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map(simulateFirebaseRtdbPersistence) as T;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).filter(([, nestedValue]) =>
        nestedValue !== undefined && !(Array.isArray(nestedValue) && nestedValue.length === 0),
      ).map(([key, nestedValue]) => [key, simulateFirebaseRtdbPersistence(nestedValue)]),
    ) as T;
  }
  return value;
};

const toFirebasePersistedTeamService = (service: ServiceTime) =>
  toTeamService(simulateFirebaseRtdbPersistence(service));

const sundayMorning = service({
  serviceId: "first",
  name: "First Service",
  dayOfWeek: 0,
  time: "09:00",
});
const sundayLate = service({
  serviceId: "second",
  name: "Second Service",
  dayOfWeek: 0,
  time: "11:00",
});
const midweek = service({
  serviceId: "midweek",
  name: "Midweek Service",
  dayOfWeek: 3,
  time: "18:30",
});

const managerElement = (
  services: TeamService[],
  positions: TeamPosition[] = [],
  teams: TeamRecord[] = [],
  planTemplates: ServicePlanTemplate[] = [],
  planningCenterConnected = false,
  planningCenterAccountId = "org-a",
  planningCenterConnectionRevision = "rev-1",
) => (
    <MemoryRouter>
      <ToastProvider>
        <GlobalInfoContext.Provider
          value={{
            churchId: "church-1",
            ...(planningCenterConnected ? {
              churchIntegrations: {
                planningCenter: {
                  enabled: true,
                  connected: true,
                  accountLabel: "Example Church",
                  accountId: planningCenterAccountId,
                  connectionRevision: planningCenterConnectionRevision,
                },
              },
            } : {}),
          } as NonNullable<ContextType<typeof GlobalInfoContext>>}
        >
          <TeamsNavigationGuardProvider>
            <ServiceManager
              services={services}
              positions={positions}
              teams={teams}
              planTemplates={planTemplates}
              canEdit
            />
          </TeamsNavigationGuardProvider>
        </GlobalInfoContext.Provider>
      </ToastProvider>
    </MemoryRouter>
  );

const renderManager = (
  services: TeamService[],
  positions: TeamPosition[] = [],
  teams: TeamRecord[] = [],
  planTemplates: ServicePlanTemplate[] = [],
  planningCenterConnected = false,
) => render(managerElement(services, positions, teams, planTemplates, planningCenterConnected));

const serviceFormSaveButton = () =>
  screen.getAllByRole("button", { name: /^(Create service|Save service|Saved|Created)$/ }).at(-1)!;

const findActions = (calls: unknown[][], type: string) =>
  calls
    .map((call) => call[0] as { type: string; payload: unknown })
    .filter((action) => action?.type === type);

beforeEach(() => {
  mockDispatch.mockClear();
  mockSelectorState = {};
  mockListPlanningCenterServiceTypes.mockResolvedValue({
    items: [{ id: "pco-type-new", name: "Sunday Worship" }],
  });
  originalMatchMedia = window.matchMedia;
  // Desktop default: max-width queries do not match, so the edit panel stays open.
  window.matchMedia = makeMatchMedia(false);
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

describe("ServiceManager combined services", () => {
  it("creates a service with defaults without opening the countdown appearance editor", async () => {
    const user = userEvent.setup();
    renderManager([sundayMorning, sundayLate, midweek]);

    await user.click(screen.getAllByRole("button", { name: "Create service" })[0]);
    await user.type(screen.getByLabelText(/^Name:?$/), "New Service");
    await user.click(serviceFormSaveButton());

    const [add] = findActions(mockDispatch.mock.calls, "serviceTimes/addService");
    expect(add?.payload).toMatchObject({
      name: "New Service",
      color: "#ffffff",
      background: "#000000a1",
      position: "top-right",
      nameFontSize: 12,
      timeFontSize: 35,
      shouldShowName: true,
    });
  });

  it("does not include countdown appearance in unrelated metadata edits", async () => {
    const user = userEvent.setup();
    const customized = service({
      serviceId: "first",
      name: "First Service",
      color: "#123456",
      background: "transparent",
      position: "center",
      nameFontSize: 18,
      timeFontSize: 42,
      shouldShowName: false,
    });
    renderManager([customized, sundayLate, midweek]);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "First Service Updated" },
    });
    await user.click(serviceFormSaveButton());

    const update = findActions(mockDispatch.mock.calls, "serviceTimes/updateService")[0];
    const changes = (update?.payload as { changes: Record<string, unknown> }).changes;
    expect(changes).toMatchObject({ name: "First Service Updated" });
    expect(changes).not.toHaveProperty("color");
    expect(changes).not.toHaveProperty("background");
    expect(changes).not.toHaveProperty("position");
    expect(changes).not.toHaveProperty("nameFontSize");
    expect(changes).not.toHaveProperty("timeFontSize");
    expect(changes).not.toHaveProperty("shouldShowName");
  });

  it("reloads an absolute one-time service in church local time without shifting it on save", async () => {
    const user = userEvent.setup();
    renderManager([service({ serviceId: "book-launch", name: "Book Launch 2026", reccurence: "one_time", dateTimeISO: "2026-11-07T21:30:00.000Z" })]);
    await user.click(screen.getByRole("button", { name: /Edit Book Launch 2026/i }));
    expect(screen.getByLabelText("Date & Time")).toHaveValue("11/07/2026 04:30 PM");
    fireEvent.change(screen.getByLabelText(/^Name:?$/), { target: { value: "Book Launch updated" } });
    await user.click(serviceFormSaveButton());
    expect(findActions(mockDispatch.mock.calls, "serviceTimes/updateService")).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ id: "book-launch", changes: expect.objectContaining({ dateTimeISO: "2026-11-07T21:30:00.000Z" }) }) }),
    ]);
  });

  it("reloads Planning Center service types when the connected account ID changes under the same label", async () => {
    mockListPlanningCenterServiceTypes.mockClear();
    const view = render(managerElement([sundayMorning], [], [], [], true, "org-a"));
    await waitFor(() => expect(mockListPlanningCenterServiceTypes).toHaveBeenCalledTimes(1));

    view.rerender(managerElement([sundayMorning], [], [], [], true, "org-b"));
    await waitFor(() => expect(mockListPlanningCenterServiceTypes).toHaveBeenCalledTimes(2));
    expect(mockListPlanningCenterServiceTypes).toHaveBeenNthCalledWith(1, "church-1");
    expect(mockListPlanningCenterServiceTypes).toHaveBeenNthCalledWith(2, "church-1");
  });

  it("reloads Planning Center service types when the same account reconnects", async () => {
    mockListPlanningCenterServiceTypes.mockClear();
    const view = render(managerElement([sundayMorning], [], [], [], true, "org-a", "rev-1"));
    await waitFor(() => expect(mockListPlanningCenterServiceTypes).toHaveBeenCalledTimes(1));

    view.rerender(managerElement([sundayMorning], [], [], [], true, "org-a", "rev-2"));
    await waitFor(() => expect(mockListPlanningCenterServiceTypes).toHaveBeenCalledTimes(2));
  });

  it("confirms before discarding unsaved service changes", async () => {
    const user = userEvent.setup();
    renderManager([sundayMorning, sundayLate, midweek]);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    // Set the name in one event — character-by-character typing burns the
    // default 5s test budget under full-suite load.
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "Unsaved Service" },
    });
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stay" }));
    expect(
      await screen.findByRole("heading", { name: "Edit service" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^Name:?$/)).toHaveValue("Unsaved Service");

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Discard changes" }));

    expect(screen.queryByRole("heading", { name: "Edit service" })).not.toBeInTheDocument();
  }, 15_000);

  it("only offers services that can fall on the same day", async () => {
    const user = userEvent.setup();
    renderManager([sundayMorning, sundayLate, midweek]);

    await user.click(screen.getAllByRole("button", { name: "Create service" })[0]);

    // A new service defaults to weekly Sunday, so only the Sunday services qualify.
    expect(
      screen.getByRole("checkbox", { name: /First Service/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: /Second Service/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: /Midweek Service/ }),
    ).not.toBeInTheDocument();
  });

  it("keeps the editor open after saving an edited service", async () => {
    const user = userEvent.setup();
    renderManager([sundayMorning, sundayLate, midweek]);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    expect(
      screen.getByRole("heading", { name: "Edit service" }),
    ).toBeInTheDocument();

    const nameInput = screen.getByLabelText(/^Name:?$/);
    await user.clear(nameInput);
    await user.type(nameInput, "Early Service");
    await user.click(serviceFormSaveButton());

    const updates = findActions(mockDispatch.mock.calls, "serviceTimes/updateService");
    expect(updates.length).toBeGreaterThan(0);
    expect(await screen.findByRole("button", { name: "Saved" })).toBeDisabled();
    expect(screen.getByTestId("form-save-success-icon")).toHaveClass("text-emerald-300");
    // The panel stays open on edit so services can be edited back-to-back, and
    // the form is re-seeded from the saved snapshot.
    expect(
      screen.getByRole("heading", { name: "Edit service" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^Name:?$/)).toHaveValue("Early Service");

    const savedButton = screen.getByRole("button", { name: "Saved" });
    expect(savedButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "Earlier Service" },
    });
    expect(screen.getByRole("button", { name: "Save service" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("disables save until a service setting changes", async () => {
    const user = userEvent.setup();
    renderManager([sundayMorning, sundayLate, midweek]);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    expect(serviceFormSaveButton()).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "First Service Updated" },
    });
    expect(screen.getByRole("button", { name: "Save service" })).toBeEnabled();
  });

  it("shows saving while service changes are awaiting persistence", async () => {
    const user = userEvent.setup();
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    const adaptedServices = [sundayMorning, sundayLate, midweek].map(toPersistedTeamService);
    const { rerender } = renderManager(adaptedServices);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "Early Service" },
    });
    await user.click(screen.getByRole("button", { name: "Save service" }));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();

    mockSelectorState = {
      autosaveIndicator: { debouncedSaveDepth: { "debounced/serviceTimes": 1 } },
    };
    rerender(managerElement(adaptedServices));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();

    const changes = (findActions(mockDispatch.mock.calls, "serviceTimes/updateService")[0].payload as {
      changes: Partial<ServiceTime>;
    }).changes;
    const persistedService = toPersistedTeamService({ ...sundayMorning, ...changes });
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    rerender(managerElement([persistedService, ...adaptedServices.slice(1)]));

    expect(screen.getByRole("button", { name: "Saved" })).toBeDisabled();
  });

  it("acknowledges a new service when Firebase omits empty position requirements", async () => {
    const user = userEvent.setup();
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    const initialServices = [sundayMorning, sundayLate].map(toFirebasePersistedTeamService);
    const { rerender } = renderManager(initialServices);

    await user.click(screen.getAllByRole("button", { name: "Create service" })[0]);
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "New Service Without Positions" },
    });
    await user.click(serviceFormSaveButton());
    expect(screen.getByRole("button", { name: "Saving\u2026" })).toBeDisabled();

    const [add] = findActions(mockDispatch.mock.calls, "serviceTimes/addService");
    const committedService = simulateFirebaseRtdbPersistence(add.payload as ServiceTime);
    expect(committedService).not.toHaveProperty("positionRequirements");

    mockSelectorState = {
      autosaveIndicator: { debouncedSaveDepth: { "debounced/serviceTimes": 1 } },
    };
    rerender(managerElement(initialServices));
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    rerender(managerElement([
      toTeamService(committedService),
      ...initialServices,
    ]));

    expect(await screen.findByRole("button", { name: "Saved" })).toBeDisabled();
    const editor = screen.getByRole("region", { name: "Edit service" });
    expect(within(editor).getByRole("button", { name: "Close" })).toBeEnabled();
    await user.click(within(editor).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Edit service" })).not.toBeInTheDocument();
  });

  it("acknowledges an edit without positions and switches services without a discard prompt", async () => {
    const user = userEvent.setup();
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    const initialServices = [sundayMorning, sundayLate].map(toFirebasePersistedTeamService);
    const { rerender } = renderManager(initialServices);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "First Service Updated" },
    });
    await user.click(screen.getByRole("button", { name: "Save service" }));
    expect(screen.getByRole("button", { name: "Saving\u2026" })).toBeDisabled();

    const [update] = findActions(mockDispatch.mock.calls, "serviceTimes/updateService");
    const changes = (update.payload as { changes: Partial<ServiceTime> }).changes;
    const committedService = simulateFirebaseRtdbPersistence({
      ...sundayMorning,
      ...changes,
    });
    expect(committedService).not.toHaveProperty("positionRequirements");

    mockSelectorState = {
      autosaveIndicator: { debouncedSaveDepth: { "debounced/serviceTimes": 1 } },
    };
    rerender(managerElement(initialServices));
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    rerender(managerElement([
      toTeamService(committedService),
      initialServices[1],
    ]));

    expect(await screen.findByRole("button", { name: "Saved" })).toBeDisabled();
    const editor = screen.getByRole("region", { name: "Edit service" });
    expect(within(editor).getByRole("button", { name: "Close" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: /Edit Second Service/i }));

    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Edit service" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Name:?$/)).toHaveValue("Second Service");
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "Second Service Updated" },
    });
    expect(screen.getByRole("button", { name: "Save service" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("acknowledges removing the final required position when Firebase omits the empty collection", async () => {
    const user = userEvent.setup();
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    const team: TeamRecord = {
      teamId: "media",
      churchId: "church-1",
      name: "Media",
      memberIds: [],
    };
    const position: TeamPosition = {
      positionId: "producer",
      churchId: "church-1",
      teamId: team.teamId,
      name: "Producer",
    };
    const staffedService = service({
      serviceId: "staffed",
      name: "Staffed service",
      positionRequirements: [{ positionId: position.positionId, count: 1 }],
    });
    const initialServices = [staffedService, sundayLate].map(toFirebasePersistedTeamService);
    const { rerender } = renderManager(initialServices, [position], [team]);

    await user.click(screen.getByRole("button", { name: "Edit Staffed service" }));
    await user.click(screen.getByRole("checkbox", { name: "Producer" }));
    await user.click(screen.getByRole("button", { name: "Save service" }));

    const [update] = findActions(mockDispatch.mock.calls, "serviceTimes/updateService");
    const changes = (update.payload as { changes: Partial<ServiceTime> }).changes;
    expect(changes.positionRequirements).toEqual([]);
    const committedService = simulateFirebaseRtdbPersistence({
      ...staffedService,
      ...changes,
    });
    expect(committedService).not.toHaveProperty("positionRequirements");

    mockSelectorState = {
      autosaveIndicator: { debouncedSaveDepth: { "debounced/serviceTimes": 1 } },
    };
    rerender(managerElement(initialServices, [position], [team]));
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    rerender(managerElement([
      toTeamService(committedService),
      initialServices[1],
    ], [position], [team]));

    expect(await screen.findByRole("button", { name: "Saved" })).toBeDisabled();
    const editor = screen.getByRole("region", { name: "Edit service" });
    expect(within(editor).getByRole("button", { name: "Close" })).toBeEnabled();
  });

  it.each(["omitted", "null", "empty"] as const)(
    "treats persisted %s position requirements as equivalent to an empty submission",
    async (persistedShape) => {
      const user = userEvent.setup();
      mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
      const initialServices = [sundayMorning, sundayLate].map(toFirebasePersistedTeamService);
      const { rerender } = renderManager(initialServices);

      await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
      fireEvent.change(screen.getByLabelText(/^Name:?$/), {
        target: { value: "First Service Updated" },
      });
      await user.click(screen.getByRole("button", { name: "Save service" }));

      const [update] = findActions(mockDispatch.mock.calls, "serviceTimes/updateService");
      const changes = (update.payload as { changes: Partial<ServiceTime> }).changes;
      const committedService = simulateFirebaseRtdbPersistence({
        ...sundayMorning,
        ...changes,
      });
      const persistedService = persistedShape === "null"
        ? { ...committedService, positionRequirements: null } as unknown as ServiceTime
        : persistedShape === "empty"
          ? { ...committedService, positionRequirements: [] }
          : committedService;

      mockSelectorState = {
        autosaveIndicator: { debouncedSaveDepth: { "debounced/serviceTimes": 1 } },
      };
      rerender(managerElement(initialServices));
      mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
      rerender(managerElement([
        toTeamService(persistedService),
        initialServices[1],
      ]));

      expect(await screen.findByRole("button", { name: "Saved" })).toBeDisabled();
      const editor = screen.getByRole("region", { name: "Edit service" });
      expect(within(editor).getByRole("button", { name: "Close" })).toBeEnabled();
    },
  );

  it("keeps a submitted save acknowledgment from replacing a newer local edit", async () => {
    const user = userEvent.setup();
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    const initialServices = [sundayMorning, sundayLate].map(toFirebasePersistedTeamService);
    const { rerender } = renderManager(initialServices);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "Submitted Service Name" },
    });
    await user.click(screen.getByRole("button", { name: "Save service" }));
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "Newer Local Edit" },
    });

    const [update] = findActions(mockDispatch.mock.calls, "serviceTimes/updateService");
    const changes = (update.payload as { changes: Partial<ServiceTime> }).changes;
    const committedService = simulateFirebaseRtdbPersistence({
      ...sundayMorning,
      ...changes,
    });
    mockSelectorState = {
      autosaveIndicator: { debouncedSaveDepth: { "debounced/serviceTimes": 1 } },
    };
    rerender(managerElement(initialServices));
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    rerender(managerElement([
      toTeamService(committedService),
      initialServices[1],
    ]));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Save service" })).toBeEnabled();
    });
    expect(screen.queryByRole("button", { name: "Saving\u2026" })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Name:?$/)).toHaveValue("Newer Local Edit");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("keeps mismatched nonempty position requirements dirty and retryable", async () => {
    const user = userEvent.setup();
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    const serviceWithPositions = service({
      serviceId: "first",
      name: "First Service",
      positionRequirements: [{ positionId: "lead", count: 1 }],
    });
    const initialServices = [serviceWithPositions, sundayLate].map(
      toFirebasePersistedTeamService,
    );
    const { rerender } = renderManager(initialServices);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "First Service Updated" },
    });
    await user.click(screen.getByRole("button", { name: "Save service" }));
    const [firstUpdate] = findActions(mockDispatch.mock.calls, "serviceTimes/updateService");
    const firstChanges = (firstUpdate.payload as { changes: Partial<ServiceTime> }).changes;

    mockSelectorState = {
      autosaveIndicator: { debouncedSaveDepth: { "debounced/serviceTimes": 1 } },
    };
    rerender(managerElement(initialServices));
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    rerender(managerElement([
      toFirebasePersistedTeamService({
        ...serviceWithPositions,
        ...firstChanges,
        positionRequirements: [{ positionId: "lead", count: 2 }],
      }),
      initialServices[1],
    ]));

    expect(screen.getByRole("button", { name: "Save service" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Save service" }));
    expect(findActions(mockDispatch.mock.calls, "serviceTimes/updateService")).toHaveLength(2);
  });

  it("acknowledges a persisted ServiceTime despite adapter metadata and closes cleanly", async () => {
    const user = userEvent.setup();
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    const persistedService: ServiceTime = {
      id: "first",
      name: "First Service",
      timerType: "countdown",
      reccurence: "multi_weekly",
      daysOfWeek: [
        { day: 0, time: "09:00" },
        { day: 3, time: "18:00" },
      ],
      positionRequirements: [
        { positionId: "lead", count: 1 },
        { positionId: "assistant", count: 2 },
      ],
    };
    const adaptedService = toPersistedTeamService(persistedService);
    const { rerender } = renderManager([
      adaptedService,
      toPersistedTeamService(sundayLate),
      toPersistedTeamService(midweek),
    ]);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    await user.click(screen.getAllByRole("combobox", { name: "Time" })[0]);
    await user.click(
      within(screen.getByRole("listbox", { name: "Select hour" })).getByRole(
        "option",
        { name: /^10$/ },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Save service" }));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();

    mockSelectorState = {
      autosaveIndicator: { debouncedSaveDepth: { "debounced/serviceTimes": 1 } },
    };
    rerender(managerElement([
      adaptedService,
      toPersistedTeamService(sundayLate),
      toPersistedTeamService(midweek),
    ]));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();

    const changes = (findActions(mockDispatch.mock.calls, "serviceTimes/updateService")[0].payload as {
      changes: Partial<ServiceTime>;
    }).changes;
    expect(changes.daysOfWeek?.[0].time).not.toBe(persistedService.daysOfWeek?.[0].time);
    expect(changes.positionRequirements).toHaveLength(2);
    expect(Object.keys(changes.positionRequirements?.[0] || {})).toEqual([
      "positionId",
      "count",
    ]);
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    const savedService = toPersistedTeamService({
      ...persistedService,
      ...changes,
      positionRequirements: changes.positionRequirements?.map((requirement) => ({
        count: requirement.count,
        positionId: requirement.positionId,
      })),
    });
    expect(Object.keys(savedService.positionRequirements?.[0] || {})).toEqual([
      "count",
      "positionId",
    ]);
    rerender(managerElement([
      savedService,
      toPersistedTeamService(sundayLate),
      toPersistedTeamService(midweek),
    ]));

    expect(await screen.findByRole("button", { name: "Saved" })).toBeDisabled();
    const editor = screen.getByRole("region", { name: "Edit service" });
    expect(within(editor).getByRole("button", { name: "Close" })).toBeEnabled();
    expect(within(editor).getByRole("button", { name: "Saved" })).toBeDisabled();

    await user.click(within(editor).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Edit service" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "First Service Updated" },
    });
    expect(screen.getByRole("button", { name: "Save service" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("keeps a rolled-back service edit dirty and retryable", async () => {
    const user = userEvent.setup();
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    const adaptedServices = [sundayMorning, sundayLate, midweek].map(toPersistedTeamService);
    const { rerender } = renderManager(adaptedServices);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    fireEvent.change(screen.getByLabelText(/^Name:?$/), {
      target: { value: "Rolled Back Service" },
    });
    await user.click(screen.getByRole("button", { name: "Save service" }));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();

    mockSelectorState = {
      autosaveIndicator: { debouncedSaveDepth: { "debounced/serviceTimes": 1 } },
    };
    rerender(managerElement(adaptedServices));
    mockSelectorState = { autosaveIndicator: { debouncedSaveDepth: {} } };
    rerender(managerElement(adaptedServices));

    expect(screen.getByRole("button", { name: "Save service" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Save service" }));
    expect(findActions(mockDispatch.mock.calls, "serviceTimes/updateService")).toHaveLength(2);
  });

  it("keeps the editor open after saving on narrow screens until Cancel", async () => {
    window.matchMedia = makeMatchMedia(true);
    const user = userEvent.setup();
    renderManager([sundayMorning, sundayLate, midweek]);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    expect(
      screen.getByRole("heading", { name: "Edit service" }),
    ).toBeInTheDocument();

    await user.click(serviceFormSaveButton());

    expect(
      screen.getByRole("heading", { name: "Edit service" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^Name:?$/)).toHaveValue("First Service");

    await user.click(
      within(screen.getByRole("region", { name: "Edit service" })).getByRole(
        "button",
        { name: "Close" },
      ),
    );
    expect(
      screen.queryByRole("heading", { name: "Edit service" }),
    ).not.toBeInTheDocument();
  });

  it("stamps a shared group id on the new service and its partner when saved", async () => {
    const user = userEvent.setup();
    renderManager([sundayMorning, sundayLate, midweek]);

    await user.click(screen.getAllByRole("button", { name: "Create service" })[0]);
    await user.type(screen.getByLabelText(/^Name:?$/), "Combined Sunday");
    await user.click(screen.getByRole("checkbox", { name: /First Service/ }));
    await user.click(serviceFormSaveButton());

    const mutations = findActions(mockDispatch.mock.calls, "serviceTimes/applyServiceGroupMutation");
    expect(mutations).toHaveLength(1);
    const firstMutation = mutations[0].payload as {
      primary: { mode: string; service: TeamService };
      partnerUpdates: Array<{ id: string; serviceGroupId: string | null }>;
      requiredPartnerIds: string[];
    };
    expect(firstMutation.primary.mode).toBe("add");
    const groupId = firstMutation.primary.service.serviceGroupId;
    expect(groupId).toBeTruthy();
    expect(firstMutation.primary.service).toMatchObject({
      color: "#ffffff",
      background: "#000000a1",
      position: "top-right",
      nameFontSize: 12,
      timeFontSize: 35,
      shouldShowName: true,
    });

    expect(firstMutation.partnerUpdates).toEqual([
      { id: "first", serviceGroupId: groupId },
    ]);
    expect(firstMutation.requiredPartnerIds).toEqual(["first"]);

    expect(screen.getByRole("heading", { name: "Edit service" })).toBeInTheDocument();
    const nameInput = screen.getByLabelText(/^Name:?$/);
    fireEvent.change(nameInput, {
      target: { value: "Combined Sunday Updated" },
    });
    await user.click(serviceFormSaveButton());
    const groupEdits = findActions(mockDispatch.mock.calls, "serviceTimes/applyServiceGroupMutation");
    expect(groupEdits).toHaveLength(2);
    expect((groupEdits[1].payload as { primary: { mode: string; service: TeamService } }).primary).toMatchObject({
      mode: "update",
      service: expect.objectContaining({ id: firstMutation.primary.service.id, name: "Combined Sunday Updated" }),
    });
  });

  it("deletes a combined service and its partner cleanup with one mutation", async () => {
    const user = userEvent.setup();
    renderManager([
      service({ ...sundayMorning, serviceGroupId: "combined-sunday" }),
      service({ ...sundayLate, serviceGroupId: "combined-sunday" }),
    ]);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    await user.click(screen.getByRole("button", { name: "Service actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove service" }));

    const mutations = findActions(mockDispatch.mock.calls, "serviceTimes/applyServiceGroupMutation");
    expect(mutations).toHaveLength(1);
    expect(mutations[0].payload).toEqual({
      primary: { mode: "delete", id: "first" },
      partnerUpdates: [{ id: "second", serviceGroupId: undefined }],
    });
    expect(findActions(mockDispatch.mock.calls, "serviceTimes/removeService")).toHaveLength(0);
    expect(findActions(mockDispatch.mock.calls, "serviceTimes/updateService")).toHaveLength(0);
  });
});

describe("ServiceManager position requirements", () => {
  it("keeps an empty position requirement draft clean when zero is committed", async () => {
    const user = userEvent.setup();
    const team: TeamRecord = {
      teamId: "media",
      churchId: "church-1",
      name: "Media",
      memberIds: [],
    };
    const position: TeamPosition = {
      positionId: "producer",
      churchId: "church-1",
      teamId: team.teamId,
      name: "Producer",
    };
    renderManager([sundayMorning], [position], [team]);

    await user.click(screen.getByRole("button", { name: "Edit First Service" }));
    const countInput = screen.getByRole("spinbutton", {
      name: "People needed for Producer",
    });
    fireEvent.change(countInput, { target: { value: "0" } });
    fireEvent.blur(countInput);

    expect(serviceFormSaveButton()).toBeDisabled();
    const editor = screen.getByRole("region", { name: "Edit service" });
    expect(within(editor).getByRole("button", { name: "Close" })).toBeEnabled();
  });

  it("marks unblurred position counts dirty and saves their current value", async () => {
    const user = userEvent.setup();
    const team: TeamRecord = {
      teamId: "media",
      churchId: "church-1",
      name: "Media",
      memberIds: [],
    };
    const position: TeamPosition = {
      positionId: "producer",
      churchId: "church-1",
      teamId: team.teamId,
      name: "Producer",
    };
    const staffedService = service({
      serviceId: "staffed",
      name: "Staffed service",
      positionRequirements: [{ positionId: position.positionId, count: 1 }],
    });
    renderManager([staffedService], [position], [team]);

    await user.click(screen.getByRole("button", { name: "Edit Staffed service" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "People needed for Producer" }), {
      target: { value: "2" },
    });
    expect(screen.getByRole("button", { name: "Save service" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Save service" }));

    expect(findActions(mockDispatch.mock.calls, "serviceTimes/updateService")).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({
          id: staffedService.id,
          changes: expect.objectContaining({
            positionRequirements: [{ positionId: "producer", count: 2 }],
          }),
        }),
      }),
    );
  });

  it("uses one heading and adjusts people needed with plus and minus buttons", async () => {
    const user = userEvent.setup();
    const team: TeamRecord = {
      teamId: "media",
      churchId: "church-1",
      name: "Media",
      memberIds: [],
    };
    const position: TeamPosition = {
      positionId: "producer",
      churchId: "church-1",
      teamId: team.teamId,
      name: "Producer",
      icon: { source: "lucide", name: "MicVocal" },
    };
    renderManager([sundayMorning], [position], [team]);

    await user.click(screen.getAllByRole("button", { name: "Create service" })[0]);

    expect(screen.getByText("People needed")).toBeInTheDocument();
    expect(screen.queryByText("People needed:")).not.toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "People needed for Producer" })).toHaveValue(0);
    const producerCheckbox = screen.getByRole("checkbox", { name: "Producer" });
    expect(screen.getByText("Producer")).toHaveClass("inline-flex", "gap-2");

    await user.click(screen.getByRole("button", { name: "Increase people needed for Producer" }));
    expect(screen.getByRole("spinbutton", { name: "People needed for Producer" })).toHaveValue(1);
    expect(producerCheckbox).toBeChecked();

    await user.click(screen.getByRole("button", { name: "Decrease people needed for Producer" }));
    expect(screen.getByRole("spinbutton", { name: "People needed for Producer" })).toHaveValue(0);
    expect(producerCheckbox).not.toBeChecked();
  });
});

describe("ServiceManager default plan template", () => {
  it("saves another service's template as this service's default", async () => {
    const user = userEvent.setup();
    const template: ServicePlanTemplate = {
      templateId: "template-standard",
      churchId: "church-1",
      serviceId: sundayLate.serviceId,
      name: "Standard service",
      sections: [],
    };
    renderManager([sundayMorning, sundayLate], [], [], [template]);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    await user.click(
      screen.getByRole("combobox", { name: /Default plan template/i }),
    );
    await user.click(screen.getByRole("option", { name: "Standard service" }));
    await user.click(serviceFormSaveButton());

    const updates = findActions(mockDispatch.mock.calls, "serviceTimes/updateService");
    expect(updates).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({
          id: sundayMorning.id,
          changes: expect.objectContaining({
            defaultPlanTemplateId: template.templateId,
          }),
        }),
      }),
    );
  });
});

describe("ServiceManager Planning Center service association", () => {
  it.each([
    [undefined, "Sunday Worship", "pco-type-new"],
    ["pco-type-old", "No association", undefined],
  ])("saves the explicitly selected Planning Center association", async (
    existingTypeId,
    selectedLabel,
    expectedTypeId,
  ) => {
    const user = userEvent.setup();
    const currentService = service({
      serviceId: "first",
      name: "First Service",
      planningCenterServiceTypeId: existingTypeId,
    });
    renderManager([currentService], [], [], [], true);

    await user.click(screen.getByRole("button", { name: /Edit First Service/i }));
    const serviceTypeSelect = await screen.findByRole("combobox", {
      name: /^Planning Center service type:/,
    });
    await user.click(serviceTypeSelect);
    await user.click(await screen.findByRole("option", { name: selectedLabel }));
    await user.click(serviceFormSaveButton());

    const update = findActions(mockDispatch.mock.calls, "serviceTimes/updateService")[0];
    expect(update).toBeDefined();
    expect(update.payload).toMatchObject({
      changes: { planningCenterServiceTypeId: expectedTypeId },
    });
    expect(mockListPlanningCenterServiceTypes).toHaveBeenCalledWith("church-1");
  });
});
