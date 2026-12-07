import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { GlobalInfoContext } from "../../context/globalInfo";
import { createMockGlobalContext } from "../../test/mocks";
import type { DBItem } from "../../types";
import type { ServicePlan, ServicePlanPayload, ServicePlanSummary } from "../../types/servicePlan";
import { getServicePlan, listServicePlans, saveServicePlan } from "../../api/auth";
import AddSongToServicePlanDialog from "./AddSongToServicePlanDialog";

jest.mock("../../api/auth", () => ({
  getServicePlan: jest.fn(),
  listServicePlans: jest.fn(),
  saveServicePlan: jest.fn(),
}));

const mockedGetServicePlan = jest.mocked(getServicePlan);
const mockedListServicePlans = jest.mocked(listServicePlans);
const mockedSaveServicePlan = jest.mocked(saveServicePlan);

const song = {
  _id: "song-1",
  name: "Build My Life",
  type: "song",
  songMetadata: { source: "manual", trackName: "Build My Life", artistName: "Housefires", key: "G" },
} as DBItem;

const servicePlan = (overrides: Partial<ServicePlan> = {}): ServicePlan => ({
  planId: "plan-id",
  churchId: "church-1",
  planKey: "plan-1",
  serviceId: "service-1",
  date: "2026-12-20",
  name: "Sunday Worship",
  revision: 3,
  sections: [
    { id: "music", name: "Music", phase: "main", elements: [] },
    { id: "reading", name: "Reading", elements: [] },
  ],
  ...overrides,
});

const summaries: ServicePlanSummary[] = [{
  planKey: "plan-1",
  serviceId: "service-1",
  date: "2026-12-20",
  startsAt: "2026-12-20T10:00:00-05:00",
  name: "Sunday Worship",
}];

const renderDialog = (contextOverrides: Record<string, unknown> = {}) => render(
  <GlobalInfoContext.Provider value={createMockGlobalContext(contextOverrides) as never}>
    <MemoryRouter>
      <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={jest.fn()} />
    </MemoryRouter>
  </GlobalInfoContext.Provider>,
);

describe("AddSongToServicePlanDialog", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(window.navigator, "onLine", { configurable: true, value: true });
    mockedListServicePlans.mockResolvedValue({ success: true, servicePlans: summaries });
    mockedGetServicePlan.mockResolvedValue({ success: true, servicePlan: servicePlan() });
    mockedSaveServicePlan.mockImplementation(async (_churchId, _planKey, payload: ServicePlanPayload & { saveOperationId?: string }) => ({
      success: true,
      servicePlan: servicePlan({ sections: payload.sections, revision: 4 }),
    }));
  });

  it("attaches to the selected section for a read-only song user with service-plan edit access", async () => {
    const user = userEvent.setup();
    const onAttached = jest.fn();
    render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ access: "view", canEditServices: true }) as never}>
        <MemoryRouter>
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={onAttached} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    expect(await screen.findByText(/Sunday Worship/)).toBeInTheDocument();
    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("combobox", { name: "Add to section:" }));
    await user.click(await screen.findByRole("option", { name: "Reading" }));
    await user.click(screen.getByRole("button", { name: "Add to plan" }));

    expect(await screen.findByText("Song added to the service plan")).toBeInTheDocument();
    expect(mockedSaveServicePlan).toHaveBeenCalledTimes(1);
    expect(mockedSaveServicePlan).toHaveBeenCalledWith("church-1", "plan-1", expect.objectContaining({
      baseRevision: 3,
      sections: [
        expect.objectContaining({ id: "music", elements: [] }),
        expect.objectContaining({
          id: "reading",
          elements: [expect.objectContaining({
            songRefs: [expect.objectContaining({ songId: song._id, key: "G" })],
          })],
        }),
      ],
    }));
    expect(onAttached).toHaveBeenCalledWith(expect.objectContaining({
      churchId: "church-1",
      planKey: "plan-1",
      planName: "Sunday Worship",
    }));
  });

  it("does not load or attach plans when service-plan edit permission is absent", async () => {
    renderDialog({ canEditServices: false });

    expect(await screen.findByRole("alert")).toHaveTextContent("You no longer have permission to edit service plans.");
    expect(mockedListServicePlans).not.toHaveBeenCalled();
    expect(mockedGetServicePlan).not.toHaveBeenCalled();
    expect(mockedSaveServicePlan).not.toHaveBeenCalled();
  });

  it("shows progress and blocks a second attachment while the first save is pending", async () => {
    const user = userEvent.setup();
    let finishSave!: (value: { success: true; servicePlan: ServicePlan }) => void;
    mockedSaveServicePlan.mockImplementationOnce((_churchId, _planKey, _payload) => new Promise((resolve) => {
      finishSave = resolve;
    }));
    renderDialog({ canEditServices: true });

    await screen.findByRole("combobox", { name: "Add to section:" });
    const addButton = screen.getByRole("button", { name: "Add to plan" });
    await user.click(addButton);

    const pendingButton = await screen.findByRole("button", { name: /Adding song/ });
    expect(pendingButton).toBeDisabled();
    await user.click(pendingButton);
    expect(mockedSaveServicePlan).toHaveBeenCalledTimes(1);

    const payload = mockedSaveServicePlan.mock.calls[0][2];
    await act(async () => finishSave({
      success: true,
      servicePlan: servicePlan({ sections: payload.sections, revision: 4 }),
    }));
    expect(await screen.findByText("Song added to the service plan")).toBeInTheDocument();
  });

  it("keeps an uncertain attachment retry on the same plan item and reference", async () => {
    const user = userEvent.setup();
    mockedSaveServicePlan.mockRejectedValueOnce(new Error("Temporary plan save failure"));
    renderDialog({ canEditServices: true });

    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Temporary plan save failure");
    await user.click(screen.getByRole("button", { name: "Retry attach" }));

    expect(await screen.findByText("Song added to the service plan")).toBeInTheDocument();
    expect(mockedSaveServicePlan).toHaveBeenCalledTimes(2);
    const firstPayload = mockedSaveServicePlan.mock.calls[0][2];
    const retryPayload = mockedSaveServicePlan.mock.calls[1][2];
    expect(retryPayload.saveOperationId).toBe(firstPayload.saveOperationId);
    expect(retryPayload.sections[0].elements[0].id).toBe(firstPayload.sections[0].elements[0].id);
    expect(retryPayload.sections[0].elements[0].songRefs?.[0].id)
      .toBe(firstPayload.sections[0].elements[0].songRefs?.[0].id);
  });

  it("does not show an old church's attachment result after the church changes during save", async () => {
    const user = userEvent.setup();
    let finishSave!: (value: { success: true; servicePlan: ServicePlan }) => void;
    const onAttached = jest.fn();
    mockedGetServicePlan.mockImplementation(async (churchId, _planKey) => ({
      success: true,
      servicePlan: servicePlan({ churchId }),
    }));
    mockedSaveServicePlan.mockImplementationOnce((_churchId, _planKey, _payload) => new Promise((resolve) => {
      finishSave = resolve;
    }));
    const context = (churchId: string) => createMockGlobalContext({ churchId, canEditServices: true });
    const view = render(
      <GlobalInfoContext.Provider value={context("church-1") as never}>
        <MemoryRouter>
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={onAttached} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    await screen.findByRole("button", { name: /Adding song/ });
    const payload = mockedSaveServicePlan.mock.calls[0][2];
    expect(mockedSaveServicePlan).toHaveBeenCalledWith("church-1", "plan-1", expect.any(Object));

    view.rerender(
      <GlobalInfoContext.Provider value={context("church-2") as never}>
        <MemoryRouter>
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={onAttached} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );
    await waitFor(() => expect(mockedListServicePlans).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mockedGetServicePlan).toHaveBeenCalledWith("church-2", "plan-1"));

    await act(async () => finishSave({
      success: true,
      servicePlan: servicePlan({ churchId: "church-1", sections: payload.sections, revision: 4 }),
    }));

    expect(onAttached).not.toHaveBeenCalled();
    expect(screen.queryByText("Song added to the service plan")).not.toBeInTheDocument();
  });

  it("ignores a plan-list response from the previous church", async () => {
    let resolveFirst!: (result: { success: true; servicePlans: ServicePlanSummary[] }) => void;
    mockedListServicePlans
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce({ success: true, servicePlans: summaries });
    mockedGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: servicePlan({ churchId: "church-2" }),
    });
    const context = (churchId: string) => createMockGlobalContext({ churchId, canEditServices: true });
    const view = render(
      <GlobalInfoContext.Provider value={context("church-1") as never}>
        <MemoryRouter>
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={jest.fn()} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    await waitFor(() => expect(mockedListServicePlans).toHaveBeenCalledTimes(1));
    view.rerender(
      <GlobalInfoContext.Provider value={context("church-2") as never}>
        <MemoryRouter>
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={jest.fn()} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );
    await waitFor(() => expect(mockedListServicePlans).toHaveBeenCalledTimes(2));

    await act(async () => resolveFirst({
      success: true,
      servicePlans: [{ ...summaries[0], planKey: "stale-plan", name: "Old church plan" }],
    }));
    expect(await screen.findByText(/Sunday Worship/)).toBeInTheDocument();
    expect(screen.queryByText(/Old church plan/)).not.toBeInTheDocument();
    expect(mockedGetServicePlan).toHaveBeenCalledWith("church-2", "plan-1");
  });
});
