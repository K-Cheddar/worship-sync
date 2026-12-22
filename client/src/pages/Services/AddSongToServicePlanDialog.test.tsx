import "fake-indexeddb/auto";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { useState } from "react";
import { GlobalInfoContext } from "../../context/globalInfo";
import { createMockGlobalContext } from "../../test/mocks";
import type { DBItem } from "../../types";
import type { ServicePlan, ServicePlanPayload, ServicePlanSummary } from "../../types/servicePlan";
import { AuthApiError, getServicePlan, listServicePlans, saveServicePlan } from "../../api/auth";
import AddSongToServicePlanDialog from "./AddSongToServicePlanDialog";
import {
  clearServicePlanSongAttachmentRecoveriesForTests,
  readServicePlanSongAttachmentRecovery,
  saveServicePlanSongAttachmentRecovery,
  type ServicePlanSongAttachmentRecovery,
} from "./servicePlanSongAttachmentRecovery";
import { createServicePlanSongAttachmentIntent } from "./servicePlanSongQuickAttach";

if (typeof globalThis.structuredClone !== "function") {
  globalThis.structuredClone = ((value: unknown) => JSON.parse(JSON.stringify(value))) as typeof globalThis.structuredClone;
}

jest.mock("../../api/auth", () => ({
  AuthApiError: jest.requireActual("../../api/auth").AuthApiError,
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

const DialogLifecycleHarness = () => {
  const [open, setOpen] = useState(true);
  return (
    <>
      {!open ? <button type="button" onClick={() => setOpen(true)}>Reopen attachment</button> : null}
      <AddSongToServicePlanDialog song={open ? song : null} onClose={() => setOpen(false)} onAttached={jest.fn()} />
    </>
  );
};

const NavigateAwayButton = () => {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate("/other")}>Leave library</button>;
};

const renderDialog = (contextOverrides: Record<string, unknown> = {}) => render(
  <GlobalInfoContext.Provider value={createMockGlobalContext(contextOverrides) as never}>
    <MemoryRouter initialEntries={["/song-library"]}>
      <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={jest.fn()} />
    </MemoryRouter>
  </GlobalInfoContext.Provider>,
);

const seedLegacyAttachmentRecovery = (
  overrides: Partial<ServicePlanSongAttachmentRecovery> = {},
) => {
  const ownerKey = JSON.stringify([
    "church-1",
    "test-user-id",
    "test-host",
    "human",
    "success",
    "test",
    "admin",
    "",
    true,
  ]);
  const intent = createServicePlanSongAttachmentIntent(
    ownerKey,
    "church-1",
    "plan-1",
    song._id,
    { kind: "existing-section", sectionId: "music" },
    () => "migrated-dialog-operation",
  );
  const record: ServicePlanSongAttachmentRecovery = {
    version: 1,
    ownerKey,
    churchId: "church-1",
    planKey: "plan-1",
    songId: song._id,
    intent,
    priorReferenceIds: ["unresolved-legacy-reference"],
    status: "pre-commit-failure",
    everAttempted: true,
    updatedAt: 10,
    ...overrides,
  };
  const key = `worshipsync.service-plan-song-attachment.v1:${encodeURIComponent(JSON.stringify([
    ownerKey,
    record.churchId,
    record.planKey,
    record.songId,
  ]))}`;
  window.localStorage.setItem(key, JSON.stringify(record));
  return { key, record };
};

describe("AddSongToServicePlanDialog", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await clearServicePlanSongAttachmentRecoveriesForTests();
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
        <MemoryRouter initialEntries={["/song-library"]}>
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

  it("reports a failed local recovery transaction before changing the service plan", async () => {
    const user = userEvent.setup();
    const putSpy = jest.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function () {
      throw new DOMException("simulated storage quota failure", "QuotaExceededError");
    });
    renderDialog({ canEditServices: true });

    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("button", { name: "Add to plan" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This device could not save attachment recovery details. The service plan was not changed. Try again when device storage is available.",
    );
    expect(mockedSaveServicePlan).not.toHaveBeenCalled();
    putSpy.mockRestore();
  });

  it("reports an attempted-checkpoint transaction failure before the plan write", async () => {
    const user = userEvent.setup();
    const originalPut = IDBObjectStore.prototype.put;
    let putCount = 0;
    const putSpy = jest.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["put"]>
    ) {
      putCount += 1;
      if (putCount === 2) {
        throw new DOMException("simulated checkpoint quota failure", "QuotaExceededError");
      }
      return originalPut.apply(this, args);
    });
    renderDialog({ canEditServices: true });

    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("button", { name: "Add to plan" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This device could not confirm the attachment recovery checkpoint. The service plan was not changed. Try again when device storage is available.",
    );
    expect(mockedSaveServicePlan).not.toHaveBeenCalled();
    putSpy.mockRestore();
  });

  it("retries a failed service-plan list request and shows pending feedback", async () => {
    const user = userEvent.setup();
    let resolvePlans!: (result: { success: true; servicePlans: ServicePlanSummary[] }) => void;
    mockedListServicePlans
      .mockRejectedValueOnce(new Error("Temporary plan-list failure"))
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePlans = resolve; }));
    renderDialog({ canEditServices: true });

    expect(await screen.findByRole("alert")).toHaveTextContent("Temporary plan-list failure");
    await user.click(screen.getByRole("button", { name: "Retry loading plans" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Loading service plans");
    await waitFor(() => expect(mockedListServicePlans).toHaveBeenCalledTimes(2));
    await act(async () => resolvePlans({ success: true, servicePlans: summaries }));
    expect(await screen.findByRole("combobox", { name: "Service plan:" })).toBeInTheDocument();
  });

  it("recovers from an offline opening when the operator reconnects and retries", async () => {
    const user = userEvent.setup();
    Object.defineProperty(window.navigator, "onLine", { configurable: true, value: false });
    renderDialog({ canEditServices: true });

    expect(await screen.findByRole("alert")).toHaveTextContent("You're offline");
    expect(mockedListServicePlans).not.toHaveBeenCalled();
    Object.defineProperty(window.navigator, "onLine", { configurable: true, value: true });
    await user.click(screen.getByRole("button", { name: "Retry loading plans" }));

    expect(await screen.findByRole("combobox", { name: "Service plan:" })).toBeInTheDocument();
    expect(mockedListServicePlans).toHaveBeenCalledTimes(1);
  });

  it("checks a prior attachment when the successfully loaded plan list is empty", async () => {
    mockedListServicePlans.mockResolvedValue({ success: true, servicePlans: [] });
    mockedGetServicePlan.mockRejectedValue(new AuthApiError("Plan not found", { status: 404 }));
    const ownerKey = JSON.stringify([
      "church-1",
      "test-user-id",
      "test-host",
      "human",
      "success",
      "test",
      "admin",
      "",
      true,
    ]);
    const intent = createServicePlanSongAttachmentIntent(
      ownerKey,
      "church-1",
      "plan-1",
      song._id,
      { kind: "existing-section", sectionId: "music" },
      () => "recovery",
    );
    await saveServicePlanSongAttachmentRecovery({
      version: 1,
      ownerKey,
      churchId: "church-1",
      planKey: "plan-1",
      songId: song._id,
      intent,
      priorReferenceIds: [],
      status: "uncertain",
      everAttempted: true,
      updatedAt: 1,
    });

    renderDialog({ canEditServices: true });

    expect(await screen.findByText(/may have reached this plan, but the plan is no longer available/i)).toBeInTheDocument();
    expect(screen.getByText(/WorshipSync did not start another attachment/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry checking the original plan" })).toBeInTheDocument();
    expect(mockedGetServicePlan).toHaveBeenCalledWith("church-1", "plan-1");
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

  it("migrates legacy recovery and completes a successful retry through the attachment dialog", async () => {
    const user = userEvent.setup();
    const { key, record } = seedLegacyAttachmentRecovery();
    mockedSaveServicePlan
      .mockRejectedValueOnce(new AuthApiError("Permission changed before the save", { status: 403 }))
      .mockImplementationOnce(async (_churchId, _planKey, payload) => ({
        success: true,
        servicePlan: servicePlan({ sections: payload.sections, revision: 4 }),
      }));
    renderDialog({ canEditServices: true });

    await screen.findByRole("combobox", { name: "Add to section:" });
    expect(window.localStorage.getItem(key)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Permission changed before the save");
    await expect(readServicePlanSongAttachmentRecovery(record)).resolves.toMatchObject({
      status: "pre-commit-failure",
      everAttempted: true,
      priorReferenceIds: ["unresolved-legacy-reference"],
    });

    await user.click(screen.getByRole("button", { name: "Retry attach" }));
    expect(await screen.findByText("Song added to the service plan")).toBeInTheDocument();
    expect(mockedSaveServicePlan).toHaveBeenCalledTimes(2);
    const firstPayload = mockedSaveServicePlan.mock.calls[0][2];
    const retryPayload = mockedSaveServicePlan.mock.calls[1][2];
    expect(firstPayload.saveOperationId).toBe(record.intent.operationId);
    expect(retryPayload.saveOperationId).toBe(firstPayload.saveOperationId);
    expect(retryPayload.sections[0].elements[0].id).toBe(firstPayload.sections[0].elements[0].id);
    expect(retryPayload.sections[0].elements[0].songRefs?.[0].id)
      .toBe(firstPayload.sections[0].elements[0].songRefs?.[0].id);
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it("reconciles an empty-plan write with a lost response when the operator retries", async () => {
    const user = userEvent.setup();
    const emptyPlan = servicePlan({ sections: [] });
    let savedPlan = emptyPlan;
    let reads = 0;
    mockedGetServicePlan.mockImplementation(async () => {
      reads += 1;
      if (reads === 1 || reads === 2 || reads === 3) return { success: true, servicePlan: emptyPlan };
      return { success: true, servicePlan: savedPlan };
    });
    mockedSaveServicePlan.mockImplementationOnce(async (_churchId, _planKey, payload) => {
      savedPlan = servicePlan({ sections: payload.sections, revision: 4 });
      throw new Error("The plan saved, but the response was lost");
    });
    renderDialog({ canEditServices: true });

    await screen.findByText(/plan has no sections yet/i);
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("response was lost");
    expect(mockedSaveServicePlan).toHaveBeenCalledTimes(1);
    const firstPayload = mockedSaveServicePlan.mock.calls[0][2];
    const firstElement = firstPayload.sections[0].elements[0];
    expect(firstElement.songRefs?.[0].id).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Retry attach" }));
    expect(await screen.findByText(/was added to Service in Sunday Worship/i)).toBeInTheDocument();
    const occurrences = savedPlan.sections.flatMap((section) => section.elements)
      .flatMap((element) => element.songRefs ?? [])
      .filter((reference) => reference.kind === "library" && reference.songId === song._id);
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0].id).toBe(firstElement.songRefs?.[0].id);
    expect(mockedSaveServicePlan).toHaveBeenCalledTimes(1);
  });

  it("migrates recovery before a lost response and confirms it on the next dialog retry", async () => {
    const user = userEvent.setup();
    const { key, record } = seedLegacyAttachmentRecovery({ status: "uncertain" });
    let savedPlan = servicePlan();
    let reads = 0;
    mockedGetServicePlan.mockImplementation(async () => {
      reads += 1;
      if (reads <= 3) return { success: true, servicePlan: servicePlan() };
      return { success: true, servicePlan: savedPlan };
    });
    mockedSaveServicePlan.mockImplementationOnce(async (_churchId, _planKey, payload) => {
      savedPlan = servicePlan({ sections: payload.sections, revision: 4 });
      throw new Error("The plan saved, but the response was lost");
    });
    renderDialog({ canEditServices: true });

    await screen.findByRole("combobox", { name: "Add to section:" });
    expect(window.localStorage.getItem(key)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("response was lost");
    await expect(readServicePlanSongAttachmentRecovery(record)).resolves.toMatchObject({
      status: "uncertain",
      everAttempted: true,
      priorReferenceIds: ["unresolved-legacy-reference"],
    });

    await user.click(screen.getByRole("button", { name: "Retry attach" }));
    expect(await screen.findByText(/was added to Music in Sunday Worship/i)).toBeInTheDocument();
    expect(mockedSaveServicePlan).toHaveBeenCalledTimes(1);
    expect(mockedSaveServicePlan.mock.calls[0][2].saveOperationId).toBe(record.intent.operationId);
    const occurrences = savedPlan.sections.flatMap((section) => section.elements)
      .flatMap((element) => element.songRefs ?? [])
      .filter((reference) => reference.kind === "library" && reference.songId === song._id);
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0].id).toBe(record.intent.referenceId);
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it("keeps the empty-plan IDs after a definite pre-commit failure and retry", async () => {
    const user = userEvent.setup();
    let savedPlan = servicePlan({ sections: [] });
    const payloads: (ServicePlanPayload & { saveOperationId?: string })[] = [];
    mockedGetServicePlan.mockImplementation(async () => ({ success: true, servicePlan: savedPlan }));
    mockedSaveServicePlan.mockImplementation(async (_churchId, _planKey, payload) => {
      payloads.push(payload);
      if (payloads.length === 1) throw new AuthApiError("Permission changed before the save", { status: 403 });
      savedPlan = servicePlan({ sections: payload.sections, revision: 4 });
      return { success: true, servicePlan: savedPlan };
    });
    renderDialog({ canEditServices: true });

    await screen.findByText(/plan has no sections yet/i);
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Permission changed before the save");
    await user.click(screen.getByRole("button", { name: "Retry attach" }));

    expect(await screen.findByText(/was added to Service in Sunday Worship/i)).toBeInTheDocument();
    expect(payloads).toHaveLength(2);
    expect(payloads.map((payload) => payload.saveOperationId)).toEqual([
      payloads[0].saveOperationId,
      payloads[0].saveOperationId,
    ]);
    expect(payloads.map((payload) => payload.sections[0].id)).toEqual([
      payloads[0].sections[0].id,
      payloads[0].sections[0].id,
    ]);
    expect(payloads.map((payload) => payload.sections[0].elements[0].id)).toEqual([
      payloads[0].sections[0].elements[0].id,
      payloads[0].sections[0].elements[0].id,
    ]);
    expect(payloads.map((payload) => payload.sections[0].elements[0].songRefs?.[0].id)).toEqual([
      payloads[0].sections[0].elements[0].songRefs?.[0].id,
      payloads[0].sections[0].elements[0].songRefs?.[0].id,
    ]);
  });

  it("preserves the selected section when reloading after an uncertain attachment", async () => {
    const user = userEvent.setup();
    mockedSaveServicePlan.mockRejectedValueOnce(new Error("Temporary plan save failure"));
    renderDialog({ canEditServices: true });

    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("combobox", { name: "Add to section:" }));
    await user.click(await screen.findByRole("option", { name: "Reading" }));
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Temporary plan save failure");
    await user.click(screen.getByRole("button", { name: "Reload current plan" }));

    const sectionPicker = await screen.findByRole("combobox", { name: "Add to section:" });
    expect(sectionPicker).toHaveTextContent("Reading");
    await user.click(screen.getByRole("button", { name: "Retry attach" }));
    expect(await screen.findByText(/was added to Reading in Sunday Worship/i)).toBeInTheDocument();
    expect(mockedSaveServicePlan).toHaveBeenCalledTimes(2);
    const firstPayload = mockedSaveServicePlan.mock.calls[0][2];
    const retryPayload = mockedSaveServicePlan.mock.calls[1][2];
    expect(retryPayload.sections.map((section) => section.id)).toEqual(firstPayload.sections.map((section) => section.id));
    expect(retryPayload.sections[1].elements[0].id).toBe(firstPayload.sections[1].elements[0].id);
    expect(retryPayload.sections[1].elements[0].songRefs?.[0].id).toBe(firstPayload.sections[1].elements[0].songRefs?.[0].id);
  });

  it("reconciles an uncertain attachment after closing and reopening the same account workflow", async () => {
    const user = userEvent.setup();
    const emptyPlan = servicePlan({ sections: [] });
    let savedPlan = emptyPlan;
    let reads = 0;
    mockedGetServicePlan.mockImplementation(async () => {
      reads += 1;
      if (reads <= 3) return { success: true, servicePlan: emptyPlan };
      return { success: true, servicePlan: savedPlan };
    });
    mockedSaveServicePlan.mockImplementationOnce(async (_churchId, _planKey, payload) => {
      savedPlan = servicePlan({ sections: payload.sections, revision: 4 });
      throw new Error("The response was lost");
    });
    render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ canEditServices: true }) as never}>
        <MemoryRouter initialEntries={["/song-library"]}>
          <DialogLifecycleHarness />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    await screen.findByText(/plan has no sections yet/i);
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("response was lost");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Reopen attachment" }));

    expect(await screen.findByText(/was added to Service in Sunday Worship/i)).toBeInTheDocument();
    expect(mockedSaveServicePlan).toHaveBeenCalledTimes(1);
    const occurrences = savedPlan.sections.flatMap((section) => section.elements)
      .flatMap((element) => element.songRefs ?? [])
      .filter((reference) => reference.kind === "library" && reference.songId === song._id);
    expect(occurrences).toHaveLength(1);
  });

  it("requires a new plan selection when the uncertain attachment's original plan is no longer listed", async () => {
    const user = userEvent.setup();
    const replacementSummary = { ...summaries[0], planKey: "plan-2", name: "Replacement plan" };
    let planReads = 0;
    mockedListServicePlans
      .mockResolvedValueOnce({ success: true, servicePlans: summaries })
      .mockResolvedValueOnce({ success: true, servicePlans: [replacementSummary] });
    mockedGetServicePlan.mockImplementation(async (_churchId, planKey) => {
      planReads += 1;
      if (planKey === "plan-2") {
        return { success: true, servicePlan: servicePlan({ planKey: "plan-2", name: "Replacement plan" }) };
      }
      if (planReads <= 3) return { success: true, servicePlan: servicePlan() };
      return { success: true, servicePlan: null };
    });
    mockedSaveServicePlan.mockRejectedValueOnce(new Error("The response was lost"));
    const view = render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ canEditServices: true }) as never}>
        <MemoryRouter initialEntries={["/song-library"]}>
          <DialogLifecycleHarness />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("response was lost");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Reopen attachment" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("This plan is no longer available. Choose another plan.");
    expect(mockedGetServicePlan).toHaveBeenLastCalledWith("church-1", "plan-1");
    expect(mockedSaveServicePlan).toHaveBeenCalledTimes(1);
    const planPicker = screen.getByRole("combobox", { name: "Service plan:" });
    await user.click(planPicker);
    await user.click(await screen.findByRole("option", { name: /Replacement plan/ }));
    expect(await screen.findByRole("combobox", { name: "Add to section:" })).toBeInTheDocument();
    expect(mockedSaveServicePlan).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("does not issue a write when navigation retires a pending attachment read", async () => {
    const user = userEvent.setup();
    let finishAttachmentRead!: (result: { success: true; servicePlan: ServicePlan }) => void;
    mockedGetServicePlan
      .mockResolvedValueOnce({ success: true, servicePlan: servicePlan() })
      .mockImplementationOnce(() => new Promise((resolve) => { finishAttachmentRead = resolve; }));
    render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ canEditServices: true }) as never}>
        <MemoryRouter initialEntries={["/song-library"]}>
          <NavigateAwayButton />
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={jest.fn()} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    await waitFor(() => expect(mockedGetServicePlan).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Leave library", hidden: true }));
    await act(async () => finishAttachmentRead({ success: true, servicePlan: servicePlan() }));

    expect(mockedSaveServicePlan).not.toHaveBeenCalled();
    expect(screen.queryByText("Song added to the service plan")).not.toBeInTheDocument();
  });

  it("retires an attachment read when the account changes even if the church stays the same", async () => {
    const user = userEvent.setup();
    let finishAttachmentRead!: (result: { success: true; servicePlan: ServicePlan }) => void;
    mockedGetServicePlan
      .mockResolvedValueOnce({ success: true, servicePlan: servicePlan() })
      .mockImplementationOnce(() => new Promise((resolve) => { finishAttachmentRead = resolve; }));
    const context = (userId: string) => createMockGlobalContext({ userId, canEditServices: true });
    const view = render(
      <GlobalInfoContext.Provider value={context("user-1") as never}>
        <MemoryRouter initialEntries={["/song-library"]}>
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={jest.fn()} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    await waitFor(() => expect(mockedGetServicePlan).toHaveBeenCalledTimes(2));
    view.rerender(
      <GlobalInfoContext.Provider value={context("user-2") as never}>
        <MemoryRouter initialEntries={["/song-library"]}>
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={jest.fn()} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );
    await waitFor(() => expect(mockedListServicePlans).toHaveBeenCalledTimes(2));
    await act(async () => finishAttachmentRead({ success: true, servicePlan: servicePlan() }));

    expect(mockedSaveServicePlan).not.toHaveBeenCalled();
  });

  it("retires an attachment read when the selected song changes in the same account session", async () => {
    const user = userEvent.setup();
    let finishAttachmentRead!: (result: { success: true; servicePlan: ServicePlan }) => void;
    mockedGetServicePlan
      .mockResolvedValueOnce({ success: true, servicePlan: servicePlan() })
      .mockImplementationOnce(() => new Promise((resolve) => { finishAttachmentRead = resolve; }));
    const renderForSong = (selectedSong: DBItem) => (
      <GlobalInfoContext.Provider value={createMockGlobalContext({ canEditServices: true }) as never}>
        <MemoryRouter initialEntries={["/song-library"]}>
          <AddSongToServicePlanDialog song={selectedSong} onClose={jest.fn()} onAttached={jest.fn()} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>
    );
    const view = render(renderForSong(song));

    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    await waitFor(() => expect(mockedGetServicePlan).toHaveBeenCalledTimes(2));
    view.rerender(renderForSong({ ...song, _id: "song-2", name: "Different song" }));
    await waitFor(() => expect(mockedListServicePlans).toHaveBeenCalledTimes(2));
    await act(async () => finishAttachmentRead({ success: true, servicePlan: servicePlan() }));

    expect(mockedSaveServicePlan).not.toHaveBeenCalled();
    expect(screen.queryByText("Song added to the service plan")).not.toBeInTheDocument();
    expect(await screen.findByRole("dialog", { name: /Add Different song to a service plan/ })).toBeInTheDocument();
  });

  it("retires a pending read when service-plan edit permission is reduced", async () => {
    const user = userEvent.setup();
    let finishAttachmentRead!: (result: { success: true; servicePlan: ServicePlan }) => void;
    mockedGetServicePlan
      .mockResolvedValueOnce({ success: true, servicePlan: servicePlan() })
      .mockImplementationOnce(() => new Promise((resolve) => { finishAttachmentRead = resolve; }));
    const view = render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ canEditServices: true }) as never}>
        <MemoryRouter initialEntries={["/song-library"]}>
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={jest.fn()} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    await waitFor(() => expect(mockedGetServicePlan).toHaveBeenCalledTimes(2));
    view.rerender(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ canEditServices: false }) as never}>
        <MemoryRouter initialEntries={["/song-library"]}>
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={jest.fn()} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );
    await act(async () => finishAttachmentRead({ success: true, servicePlan: servicePlan() }));

    expect(mockedSaveServicePlan).not.toHaveBeenCalled();
    expect(await screen.findByText("You no longer have permission to edit service plans.")).toBeInTheDocument();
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
        <MemoryRouter initialEntries={["/song-library"]}>
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={onAttached} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    await screen.findByRole("combobox", { name: "Add to section:" });
    await user.click(screen.getByRole("button", { name: "Add to plan" }));
    await screen.findByRole("button", { name: /Adding song/ });
    await waitFor(() => expect(mockedSaveServicePlan).toHaveBeenCalledTimes(1));
    const payload = mockedSaveServicePlan.mock.calls[0][2];
    expect(mockedSaveServicePlan).toHaveBeenCalledWith("church-1", "plan-1", expect.any(Object));

    view.rerender(
      <GlobalInfoContext.Provider value={context("church-2") as never}>
        <MemoryRouter initialEntries={["/song-library"]}>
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
        <MemoryRouter initialEntries={["/song-library"]}>
          <AddSongToServicePlanDialog song={song} onClose={jest.fn()} onAttached={jest.fn()} />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    await waitFor(() => expect(mockedListServicePlans).toHaveBeenCalledTimes(1));
    view.rerender(
      <GlobalInfoContext.Provider value={context("church-2") as never}>
        <MemoryRouter initialEntries={["/song-library"]}>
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
