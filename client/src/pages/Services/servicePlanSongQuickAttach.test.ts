import { AuthApiError } from "../../api/auth";
import type { DBItem } from "../../types";
import { plainTextToRichText } from "../../types/richText";
import type { ServicePlan, ServicePlanPayload } from "../../types/servicePlan";
import {
  attachSongToServicePlan,
  createServicePlanSongAttachmentIntent,
  findServicePlanSongAttachment,
  ServicePlanSongAttachmentError,
  type ServicePlanSongAttachmentDestination,
  type ServicePlanSongQuickAttachDependencies,
} from "./servicePlanSongQuickAttach";

const song = {
  _id: "song-1",
  name: "Build My Life",
  type: "song",
  songMetadata: { source: "manual", trackName: "Build My Life", artistName: "Housefires", key: "G", importedAt: "2026-01-01" },
} as DBItem;

const plan = (overrides: Partial<ServicePlan> = {}): ServicePlan => ({
  planId: "plan-id",
  churchId: "church-1",
  planKey: "plan-1",
  serviceId: "service-1",
  date: "2026-12-20",
  name: "Sunday Worship",
  revision: 3,
  planInstanceId: "plan-instance-1",
  createdAt: "2026-12-01T00:00:00.000Z",
  sections: [{ id: "music", name: "Music", phase: "main", elements: [] }],
  ...overrides,
});

let idSequence = 0;
const makeIntent = (
  destination: ServicePlanSongAttachmentDestination = { kind: "existing-section", sectionId: "music" },
) => createServicePlanSongAttachmentIntent(
  "owner-1",
  "church-1",
  "plan-1",
  song._id,
  destination,
  () => `stable-id-${++idSequence}`,
  { planInstanceId: plan().planInstanceId, createdAt: plan().createdAt },
);

const dependencies = (
  overrides: Partial<ServicePlanSongQuickAttachDependencies> = {},
): ServicePlanSongQuickAttachDependencies => ({
  loadPlan: jest.fn(async () => ({ success: true, servicePlan: plan() })),
  savePlan: jest.fn(async (_churchId: string, _planKey: string, payload: ServicePlanPayload & { saveOperationId?: string }) => ({
    success: true,
    servicePlan: plan({ sections: payload.sections, revision: (payload.baseRevision ?? 0) + 1 }),
  })),
  isOwnerCurrent: () => true,
  ...overrides,
});

describe("attachSongToServicePlan", () => {
  beforeEach(() => { idSequence = 0; });

  it("adds one saved library reference inside the selected section with the existing payload fields", async () => {
    const sourceImport = {
      source: "servicePlanning" as const,
      sourceUrl: "https://serviceplanning.example/plans/1",
      loadedAt: "2026-01-01T00:00:00.000Z",
      planLabel: "Imported plan",
      accountLabel: "Original account",
      importedAt: "2026-01-01T00:00:00.000Z",
    };
    const section = {
      id: "music",
      name: "Music",
      phase: "main" as const,
      sourcePlanningManaged: true,
      elements: [{
        id: "existing-item",
        type: "free" as const,
        title: plainTextToRichText("Welcome"),
        notes: plainTextToRichText("Band: Tune in"),
      }],
    };
    const original = plan({
      serviceIds: ["service-1", "service-2"],
      groupId: "combined-service",
      startsAt: "2026-12-20T15:00:00.000Z",
      timezone: "America/New_York",
      sourceImport,
      clonedFromPlanKey: "template-plan",
      sections: [section],
    });
    const api = dependencies({ loadPlan: jest.fn(async () => ({ success: true, servicePlan: original })) });
    const intent = makeIntent();
    const savedPlan = await attachSongToServicePlan(song, intent, api);

    expect(api.savePlan).toHaveBeenCalledWith("church-1", "plan-1", expect.objectContaining({
      baseRevision: 3,
      expectedPlanInstanceId: "plan-instance-1",
      expectedPlanCreatedAt: "2026-12-01T00:00:00.000Z",
      saveOperationId: intent.operationId,
      serviceId: "service-1",
      serviceIds: ["service-1", "service-2"],
      groupId: "combined-service",
      date: original.date,
      name: original.name,
      startsAt: original.startsAt,
      timezone: original.timezone,
      sourceImport,
      clonedFromPlanKey: "template-plan",
      sections: [expect.objectContaining({
        id: "music",
        sourcePlanningManaged: true,
        elements: [
          section.elements[0],
          expect.objectContaining({
            id: intent.elementId,
            title: plainTextToRichText(song.name),
            songRefs: [expect.objectContaining({
              id: intent.referenceId,
              kind: "library",
              songId: song._id,
              songName: song.name,
              key: "G",
            })],
          }),
        ],
      })],
    }));
    expect(savedPlan.revision).toBe(4);
    expect(original.sections).toEqual([section]);
  });

  it("rebases once after a revision conflict and preserves another editor's section", async () => {
    const latest = plan({
      revision: 4,
      sections: [
        plan().sections[0],
        {
          id: "welcome",
          name: "Welcome",
          elements: [{ id: "welcome-item", type: "free", title: plainTextToRichText("Welcome") }],
        },
      ],
    });
    const loadPlan = jest.fn()
      .mockResolvedValueOnce({ success: true, servicePlan: plan() })
      .mockResolvedValueOnce({ success: true, servicePlan: latest });
    const savePlan = jest.fn()
      .mockRejectedValueOnce(new AuthApiError("Revision changed", { status: 409 }))
      .mockImplementationOnce(async (_churchId: string, _planKey: string, payload: ServicePlanPayload & { saveOperationId?: string }) => ({
        success: true,
        servicePlan: plan({ sections: payload.sections, revision: 5 }),
      }));

    const saved = await attachSongToServicePlan(song, makeIntent(), dependencies({ loadPlan, savePlan }));

    expect(savePlan).toHaveBeenCalledTimes(2);
    const rebasedPayload = jest.mocked(savePlan).mock.calls[1][2];
    expect(rebasedPayload.baseRevision).toBe(4);
    expect(rebasedPayload.sections[1]).toEqual(latest.sections[1]);
    expect(saved.revision).toBe(5);
  });

  it("reconciles an uncertain save against the same stable reference", async () => {
    const intent = makeIntent();
    const committed = plan({
      revision: 4,
      sections: [{
        id: "music",
        name: "Music",
        phase: "main",
        elements: [{
          id: intent.elementId,
          type: "song",
          title: plainTextToRichText(song.name),
          songRefs: [{ id: intent.referenceId, kind: "library", songId: song._id, songName: song.name }],
        }],
      }],
    });
    const loadPlan = jest.fn()
      .mockResolvedValueOnce({ success: true, servicePlan: plan() })
      .mockResolvedValueOnce({ success: true, servicePlan: committed });
    const savePlan = jest.fn().mockRejectedValue(new Error("Connection lost after save"));

    await expect(attachSongToServicePlan(song, intent, dependencies({ loadPlan, savePlan })))
      .resolves.toEqual(committed);
    expect(savePlan).toHaveBeenCalledTimes(1);
  });

  it("keeps a deleted destination definitive after a save response is lost", async () => {
    const loadPlan = jest.fn()
      .mockResolvedValueOnce({ success: true, servicePlan: plan() })
      .mockResolvedValueOnce({ success: true, servicePlan: null as unknown as ServicePlan });
    const savePlan = jest.fn().mockRejectedValue(new Error("Connection lost after save"));

    await expect(attachSongToServicePlan(
      song,
      makeIntent(),
      dependencies({ loadPlan, savePlan }),
    )).rejects.toMatchObject({ outcome: "destination-invalidated" });
    expect(savePlan).toHaveBeenCalledTimes(1);
  });

  it("does not accept an attachment found on a replacement plan after a lost response", async () => {
    const intent = makeIntent();
    const replacement = plan({
      planInstanceId: "replacement-instance",
      createdAt: "2026-12-02T00:00:00.000Z",
      sections: [{
        id: "music",
        name: "Music",
        phase: "main",
        elements: [{
          id: intent.elementId,
          type: "song",
          title: plainTextToRichText(song.name),
          songRefs: [{ id: intent.referenceId, kind: "library", songId: song._id, songName: song.name }],
        }],
      }],
    });
    const loadPlan = jest.fn()
      .mockResolvedValueOnce({ success: true, servicePlan: plan() })
      .mockResolvedValueOnce({ success: true, servicePlan: replacement });
    const savePlan = jest.fn().mockRejectedValue(new Error("Connection lost after save"));

    await expect(attachSongToServicePlan(
      song,
      intent,
      dependencies({ loadPlan, savePlan }),
    )).rejects.toMatchObject({ outcome: "destination-invalidated" });
    expect(savePlan).toHaveBeenCalledTimes(1);
  });

  it("keeps a stale attachment intent from targeting a replacement plan at the same key", async () => {
    const original = plan();
    const replacement = plan({ planInstanceId: "replacement-instance", createdAt: "2026-12-02T00:00:00.000Z" });
    const savePlan = jest.fn().mockRejectedValue(new AuthApiError("The selected service plan was replaced.", {
      status: 409,
      code: "SERVICE_PLAN_DESTINATION_INVALIDATED",
    }));
    const loadPlan = jest.fn()
      .mockResolvedValueOnce({ success: true, servicePlan: original })
      .mockResolvedValueOnce({ success: true, servicePlan: replacement });
    const intent = makeIntent();

    await expect(attachSongToServicePlan(song, intent, dependencies({ loadPlan, savePlan })))
      .rejects.toMatchObject({ outcome: "destination-invalidated" });
    expect(savePlan).toHaveBeenCalledTimes(1);
    expect(savePlan.mock.calls[0][2]).toMatchObject({
      expectedPlanInstanceId: "plan-instance-1",
      expectedPlanCreatedAt: "2026-12-01T00:00:00.000Z",
    });
  });

  it("keeps a legacy plan identity stable when a committed attachment acknowledgement is lost", async () => {
    const legacy = plan({ planInstanceId: null, revision: 0 });
    const intent = createServicePlanSongAttachmentIntent(
      "owner-1", "church-1", "plan-1", song._id,
      { kind: "existing-section", sectionId: "music" },
      () => `legacy-${++idSequence}`,
      { createdAt: legacy.createdAt },
    );
    let persisted = legacy;
    const loadPlan = jest.fn(async () => ({ success: true, servicePlan: persisted }));
    const savePlan = jest.fn(async (_churchId: string, _planKey: string, payload: ServicePlanPayload & { saveOperationId?: string }) => {
      persisted = plan({
        ...legacy,
        sections: payload.sections,
        revision: 1,
        planInstanceId: null,
      });
      throw new Error("Connection lost after the plan was saved");
    });

    const recovered = await attachSongToServicePlan(song, intent, dependencies({ loadPlan, savePlan }));
    const restarted = await attachSongToServicePlan(song, intent, dependencies({
      loadPlan: jest.fn(async () => ({ success: true, servicePlan: persisted })),
      savePlan,
    }), { priorReferenceIds: [] });

    expect(recovered.planInstanceId).toBeNull();
    expect(restarted.planInstanceId).toBeNull();
    expect(findServicePlanSongAttachment(restarted, song._id, [intent.referenceId])).not.toBeNull();
    expect(savePlan).toHaveBeenCalledTimes(1);
  });

  it("refreshes a deleted destination even when it disappeared before the first save", async () => {
    const intent = makeIntent();
    await expect(attachSongToServicePlan(song, intent, dependencies({
      loadPlan: jest.fn(async () => ({ success: true, servicePlan: null as unknown as ServicePlan })),
    }))).rejects.toMatchObject({ outcome: "destination-invalidated" });
  });

  it("keeps all occurrence IDs after a definite pre-commit failure and retry", async () => {
    const intent = makeIntent();
    const submittedPayloads: (ServicePlanPayload & { saveOperationId?: string })[] = [];
    const api = dependencies({
      savePlan: jest.fn(async (_churchId: string, _planKey: string, payload: ServicePlanPayload & { saveOperationId?: string }) => {
        submittedPayloads.push(payload);
        if (submittedPayloads.length === 1) throw new AuthApiError("Permission changed", { status: 403 });
        return {
          success: true,
          servicePlan: plan({ sections: payload.sections, revision: 4 }),
        };
      }),
    });

    await expect(attachSongToServicePlan(song, intent, api)).rejects.toMatchObject({ outcome: "pre-commit-failure" });
    const saved = await attachSongToServicePlan(song, intent, api);

    expect(saved.revision).toBe(4);
    expect(submittedPayloads).toHaveLength(2);
    expect(submittedPayloads.map((payload) => payload.saveOperationId)).toEqual([intent.operationId, intent.operationId]);
    expect(submittedPayloads.map((payload) => payload.sections[0].elements.at(-1)?.id)).toEqual([intent.elementId, intent.elementId]);
    expect(submittedPayloads.map((payload) => payload.sections[0].elements.at(-1)?.songRefs?.[0].id))
      .toEqual([intent.referenceId, intent.referenceId]);
  });

  it("creates the Service section only for an explicitly empty-plan destination", async () => {
    const emptyPlan = plan({ sections: [] });
    const loadPlan = jest.fn(async () => ({ success: true, servicePlan: emptyPlan }));
    const api = dependencies({ loadPlan });
    const intent = makeIntent({ kind: "initially-empty-plan", sectionId: "" });

    await attachSongToServicePlan(song, intent, api);

    const payload = jest.mocked(api.savePlan).mock.calls[0][2];
    expect(payload.sections[0]).toMatchObject({
      id: intent.sectionId,
      name: "Service",
      elements: [expect.objectContaining({ id: intent.elementId })],
    });
  });

  it.each([
    ["while other sections remain", [
      { id: "reading", name: "Reading", elements: [] },
    ]],
    ["leaving the plan empty", []],
  ])("does not recreate a deleted selected section %s", async (_label, remainingSections) => {
    const latest = plan({ revision: 4, sections: remainingSections });
    const loadPlan = jest.fn()
      .mockResolvedValueOnce({ success: true, servicePlan: plan({
        sections: [plan().sections[0], { id: "reading", name: "Reading", elements: [] }],
      }) })
      .mockResolvedValueOnce({ success: true, servicePlan: latest });
    const savePlan = jest.fn().mockRejectedValue(new AuthApiError("Revision changed", { status: 409 }));

    await expect(attachSongToServicePlan(song, makeIntent(), dependencies({ loadPlan, savePlan })))
      .rejects.toMatchObject({ outcome: "destination-invalidated" });
    expect(savePlan).toHaveBeenCalledTimes(1);
  });

  it("requires a new section choice when another planner adds sections to an initially empty plan", async () => {
    const loadPlan = jest.fn()
      .mockResolvedValueOnce({ success: true, servicePlan: plan({ sections: [] }) })
      .mockResolvedValueOnce({ success: true, servicePlan: plan({ revision: 4 }) });
    const savePlan = jest.fn().mockRejectedValue(new AuthApiError("Revision changed", { status: 409 }));

    await expect(attachSongToServicePlan(
      song,
      makeIntent({ kind: "initially-empty-plan", sectionId: "" }),
      dependencies({ loadPlan, savePlan }),
    )).rejects.toMatchObject({ outcome: "destination-invalidated" });
    expect(savePlan).toHaveBeenCalledTimes(1);
  });

  it("does not send a new occurrence when an unresolved earlier reference appears", async () => {
    const earlier = makeIntent();
    const later = makeIntent({ kind: "existing-section", sectionId: "reading" });
    const currentPlan = plan({
      sections: [{
        id: "music",
        name: "Music",
        elements: [{
          id: earlier.elementId,
          type: "song",
          title: plainTextToRichText(song.name),
          songRefs: [{ id: earlier.referenceId, kind: "library", songId: song._id, songName: song.name }],
        }],
      }, { id: "reading", name: "Reading", elements: [] }],
    });
    const api = dependencies({ loadPlan: jest.fn(async () => ({ success: true, servicePlan: currentPlan })) });

    const saved = await attachSongToServicePlan(song, later, api, { priorReferenceIds: [earlier.referenceId] });

    expect(findServicePlanSongAttachment(saved, song._id, [earlier.referenceId])?.sectionName).toBe("Music");
    expect(api.savePlan).not.toHaveBeenCalled();
  });

  it("does not write when the selected plan read completes after its owner retires", async () => {
    let ownerIsCurrent = true;
    const loadPlan = jest.fn(async () => {
      ownerIsCurrent = false;
      return { success: true, servicePlan: plan() };
    });
    const savePlan = jest.fn();

    await expect(attachSongToServicePlan(song, makeIntent(), dependencies({
      loadPlan,
      savePlan: savePlan as never,
      isOwnerCurrent: () => ownerIsCurrent,
    }))).rejects.toMatchObject({ outcome: "owner-retired" });
    expect(savePlan).not.toHaveBeenCalled();
  });

  it.each([
    "account change",
    "church change",
    "permission reduction",
    "route dismissal",
    "same-account dialog replacement",
  ])("does not start a plan write after the recovery checkpoint during %s", async () => {
    let ownerIsCurrent = true;
    let checkpointStarted!: () => void;
    let releaseCheckpoint!: () => void;
    const started = new Promise<void>((resolve) => { checkpointStarted = resolve; });
    const checkpoint = new Promise<void>((resolve) => { releaseCheckpoint = resolve; });
    const savePlan = jest.fn();
    const request = attachSongToServicePlan(song, makeIntent(), dependencies({
      savePlan: savePlan as never,
      isOwnerCurrent: () => ownerIsCurrent,
      beforeSave: async () => {
        checkpointStarted();
        await checkpoint;
      },
    }));

    await started;
    ownerIsCurrent = false;
    releaseCheckpoint();

    await expect(request).rejects.toMatchObject({ outcome: "owner-retired" });
    expect(savePlan).not.toHaveBeenCalled();
  });

  it("revalidates retirement during the next recovery checkpoint after a conflict rebase", async () => {
    let ownerIsCurrent = true;
    let checkpointCount = 0;
    let secondCheckpointStarted!: () => void;
    let releaseSecondCheckpoint!: () => void;
    const started = new Promise<void>((resolve) => { secondCheckpointStarted = resolve; });
    const secondCheckpoint = new Promise<void>((resolve) => { releaseSecondCheckpoint = resolve; });
    const latestPlan = plan({ revision: 4, name: "Latest plan" });
    const loadPlan = jest.fn()
      .mockResolvedValueOnce({ success: true, servicePlan: plan() })
      .mockResolvedValueOnce({ success: true, servicePlan: latestPlan });
    const savePlan = jest.fn()
      .mockRejectedValueOnce(new AuthApiError("Revision changed", { status: 409 }));
    const request = attachSongToServicePlan(song, makeIntent(), dependencies({
      loadPlan,
      savePlan,
      isOwnerCurrent: () => ownerIsCurrent,
      beforeSave: async () => {
        checkpointCount += 1;
        if (checkpointCount === 2) {
          secondCheckpointStarted();
          await secondCheckpoint;
        }
      },
    }));

    await started;
    ownerIsCurrent = false;
    releaseSecondCheckpoint();

    await expect(request).rejects.toMatchObject({ outcome: "owner-retired" });
    expect(savePlan).toHaveBeenCalledTimes(1);
    expect(savePlan.mock.calls[0][2].baseRevision).toBe(3);
  });

  it("does not treat a different song identity as the original attachment", async () => {
    const intent = makeIntent();
    const otherSong = { ...song, _id: "song-2" };
    await expect(attachSongToServicePlan(otherSong, intent, dependencies()))
      .rejects.toBeInstanceOf(ServicePlanSongAttachmentError);
  });
});
