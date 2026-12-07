import { AuthApiError } from "../../api/auth";
import type { DBItem } from "../../types";
import { plainTextToRichText } from "../../types/richText";
import type { ServicePlan, ServicePlanPayload } from "../../types/servicePlan";
import {
  attachSongToServicePlan,
  createServicePlanSongAttachmentIntent,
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
  sections: [{
    id: "music",
    name: "Music",
    phase: "main",
    elements: [],
  }],
  ...overrides,
});

const makeIntent = (sectionId = "music") =>
  createServicePlanSongAttachmentIntent("church-1", "plan-1", sectionId, () => "stable-id");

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
  it("adds a saved library reference as a new item in the selected section", async () => {
    const api = dependencies();
    const intent = makeIntent();
    const savedPlan = await attachSongToServicePlan(song, intent, api);

    expect(api.savePlan).toHaveBeenCalledWith("church-1", "plan-1", expect.objectContaining({
      baseRevision: 3,
      saveOperationId: intent.operationId,
      sections: [expect.objectContaining({
        id: "music",
        elements: [expect.objectContaining({
          id: intent.elementId,
          title: plainTextToRichText(song.name),
          songRefs: [expect.objectContaining({
            id: intent.referenceId,
            kind: "library",
            songId: song._id,
            songName: song.name,
            key: "G",
          })],
        })],
      })],
    }));
    expect(savedPlan.revision).toBe(4);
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
    const rebasedPayload = savePlan.mock.calls[1][2];
    expect(rebasedPayload.baseRevision).toBe(4);
    expect(rebasedPayload.sections[1]).toEqual(latest.sections[1]);
    expect(saved.revision).toBe(5);
  });

  it("recognizes the same occurrence after a lost save response", async () => {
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

  it("reuses the same occurrence IDs when retrying after a failed save with no commit", async () => {
    const intent = makeIntent();
    const submittedPayloads: (ServicePlanPayload & { saveOperationId?: string })[] = [];
    const api = dependencies({
      savePlan: jest.fn(async (_churchId: string, _planKey: string, payload: ServicePlanPayload & { saveOperationId?: string }) => {
        submittedPayloads.push(payload);
        if (submittedPayloads.length === 1) throw new Error("Connection failed before save");
        return {
          success: true,
          servicePlan: plan({ sections: payload.sections, revision: 4 }),
        };
      }),
    });

    await expect(attachSongToServicePlan(song, intent, api)).rejects.toThrow("Connection failed before save");
    const saved = await attachSongToServicePlan(song, intent, api);

    expect(saved.revision).toBe(4);
    expect(submittedPayloads).toHaveLength(2);
    expect(submittedPayloads.map((payload) => payload.saveOperationId)).toEqual([intent.operationId, intent.operationId]);
    expect(submittedPayloads.map((payload) => payload.sections[0].elements[0].id)).toEqual([intent.elementId, intent.elementId]);
    expect(submittedPayloads.map((payload) => payload.sections[0].elements[0].songRefs?.[0].id)).toEqual([intent.referenceId, intent.referenceId]);
  });

  it("does not report success when neither the save response nor latest plan contains the song", async () => {
    const api = dependencies({
      savePlan: jest.fn(async () => ({ success: true, servicePlan: plan() })),
    });

    await expect(attachSongToServicePlan(song, makeIntent(), api))
      .rejects.toThrow(/without confirming the song/i);
    expect(api.loadPlan).toHaveBeenCalledTimes(2);
  });

  it("does not save after the active account or church changes during the read", async () => {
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
    }))).rejects.toThrow(/account or church changed/i);
    expect(savePlan).not.toHaveBeenCalled();
  });

  it("uses the existing Service section when an empty plan needs a destination", async () => {
    const emptyPlan = plan({ sections: [] });
    const loadPlan = jest.fn(async () => ({ success: true, servicePlan: emptyPlan }));
    const api = dependencies({ loadPlan });
    const intent = makeIntent("");

    await attachSongToServicePlan(song, intent, api);

    const payload = jest.mocked(api.savePlan).mock.calls[0][2];
    expect(payload.sections[0]).toMatchObject({
      id: intent.sectionId,
      name: "Service",
      elements: [expect.objectContaining({ id: intent.elementId })],
    });
  });
});
