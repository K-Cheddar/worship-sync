import store from "./store";
import { globalFireDbInfo } from "../context/globalInfo";
import { setDisplayOutputsForChurch } from "./displayOutputsSlice";
import { setControllerProfilesForChurch } from "./controllerProfilesSlice";
import {
  selectDisplayRenderIdentity,
  selectOutputFollowingName,
  selectResolvedOutputSlot,
  setOutputFollowing,
  presentationSlice,
  setOutputTransmitting,
  updateOutputsFromRemote,
  updatePresentation,
} from "./presentationSlice";
import { setDisplayMirrorSettingsForChurch } from "./displayMirrorSettingsSlice";
import type { Presentation } from "../types";

const mockWriteActiveMirrorRelation = jest.fn();
const mockWriteDisplayMirrorHoldSnapshot = jest.fn().mockResolvedValue(true);
jest.mock("../utils/displayMirrorRelationWriter", () => ({
  writeActiveDisplayMirrorRelation: (...args: unknown[]) => mockWriteActiveMirrorRelation(...args),
  writeDisplayMirrorHoldSnapshot: (...args: unknown[]) => mockWriteDisplayMirrorHoldSnapshot(...args),
  clearRemoteOutputAndHoldFollowers: jest.fn().mockResolvedValue(true),
  readActiveDisplayMirrorRelation: jest.fn().mockResolvedValue(null),
}));

const registry = [
  { id: "projector", type: "projector", name: "Main", order: 0 },
  { id: "monitor", type: "monitor", name: "Monitor", order: 1 },
  { id: "stream", type: "stream", name: "Stream", order: 2 },
  { id: "out_tv2", type: "projector", name: "TV2", order: 3 },
];
const controllerProfiles = [
  {
    id: "presentation",
    type: "presentation",
    name: "Presentation",
    order: 0,
    enabled: true,
    outputIds: ["projector", "monitor", "stream"],
    outputsConfigured: true,
    defaultSendOutputIds: [],
    outlineScope: "presentation",
  },
  {
    id: "aux-lobby",
    type: "aux-presentation",
    name: "Lobby",
    order: 1,
    enabled: true,
    outputIds: ["out_tv2"],
    outputsConfigured: true,
    defaultSendOutputIds: [],
    outlineScope: "aux-lobby",
  },
];
const loadRegistry = (outputs: unknown = registry) => {
  store.dispatch(setDisplayOutputsForChurch({ churchId: "church-a", data: outputs }));
  store.dispatch(setControllerProfilesForChurch({ churchId: "church-a", data: controllerProfiles }));
};

describe("presentation output registry lifecycle", () => {
  beforeEach(() => {
    store.dispatch({ type: "RESET" });
    globalFireDbInfo.churchId = "church-a";
    globalFireDbInfo.db = {} as never;
    globalFireDbInfo.isConnected = true;
    globalFireDbInfo.writeCapabilities = {
      presentation: false,
      timers: false,
      serviceRuntime: false,
      serviceManagement: false,
    };
    mockWriteActiveMirrorRelation.mockReset().mockImplementation(async (
      _db: unknown,
      _churchId: unknown,
      destinationId: string,
      followingOutputId: string,
      _expectedFollowingOutputId: string,
      _controllerId: string | undefined,
      followingOutputName?: string,
    ) => {
      globalFireDbInfo.writeCapabilities.presentation = false;
      return {
        status: "committed",
        operationId: "test-operation",
        revision: 1,
        outputs: {
          [destinationId]: {
            type: "projector",
            followingOutputId,
            followingOutputName,
          },
        },
      };
    });
    mockWriteDisplayMirrorHoldSnapshot.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    store.dispatch({ type: "RESET" });
    globalFireDbInfo.churchId = "";
    globalFireDbInfo.db = undefined;
    globalFireDbInfo.isConnected = false;
    globalFireDbInfo.writeCapabilities = {
      presentation: false,
      timers: false,
      serviceRuntime: false,
      serviceManagement: false,
    };
  });

  it("does not read staged content from a new church after a mirror transaction starts", async () => {
    const databaseA = {} as never;
    const databaseB = {} as never;
    globalFireDbInfo.churchId = "church-a";
    globalFireDbInfo.db = databaseA;
    globalFireDbInfo.writeCapabilities.presentation = true;
    loadRegistry();
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: {
        out_tv2: {
          configured: true,
          sourceIds: ["projector"],
          preferredSourceId: "projector",
        },
      },
    }));
    store.dispatch(setOutputTransmitting({ outputId: "out_tv2", value: true }));
    store.dispatch(updatePresentation({
      type: "song",
      name: "Church A staged",
      slide: { id: "church-a-stage", name: "Church A staged", type: "Verse", boxes: [] },
      outputIds: ["out_tv2"],
    } as Presentation));
    await new Promise((resolve) => setTimeout(resolve, 20));
    globalFireDbInfo.writeCapabilities.presentation = true;

    let finishTransaction!: (result: {
      status: "committed";
      operationId: string;
      revision: number;
      outputs: Record<string, unknown>;
    }) => void;
    const delayedTransaction = new Promise<{
      status: "committed";
      operationId: string;
      revision: number;
      outputs: Record<string, unknown>;
    }>((resolve) => { finishTransaction = resolve; });
    let readStagedState!: () => unknown;
    let operationIsCurrent!: () => boolean;
    mockWriteActiveMirrorRelation.mockImplementationOnce(async (...args: unknown[]) => {
      readStagedState = args[7] as () => unknown;
      operationIsCurrent = args[8] as () => boolean;
      return delayedTransaction;
    });

    store.dispatch(setOutputFollowing({
      outputId: "out_tv2",
      controllerId: "aux-lobby",
      followingOutputId: "projector",
      followingOutputName: "Main",
    }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(readStagedState()).toMatchObject({ info: { name: "Church A staged" } });

    globalFireDbInfo.churchId = "church-b";
    globalFireDbInfo.db = databaseB;
    globalFireDbInfo.writeCapabilities.presentation = false;
    store.dispatch({ type: "RESET" });
    store.dispatch(setDisplayOutputsForChurch({ churchId: "church-b", data: registry }));
    store.dispatch(setControllerProfilesForChurch({
      churchId: "church-b",
      data: controllerProfiles,
    }));
    store.dispatch(setDisplayMirrorSettingsForChurch({ churchId: "church-b", data: null }));
    store.dispatch(setOutputTransmitting({ outputId: "out_tv2", value: true }));
    store.dispatch(updatePresentation({
      type: "song",
      name: "Church B staged",
      slide: { id: "church-b-stage", name: "Church B staged", type: "Verse", boxes: [] },
      outputIds: ["out_tv2"],
    } as Presentation));

    expect(operationIsCurrent()).toBe(false);
    // A retry uses the operation guard before it can call this store-backed
    // reader, even though Church B reuses the same built-in display IDs.
    if (operationIsCurrent()) readStagedState();
    finishTransaction({
      status: "committed",
      operationId: "late-church-a-ack",
      revision: 1,
      outputs: {
        out_tv2: {
          type: "projector",
          followingOutputId: "projector",
          info: { name: "Church A staged" },
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(store.getState().presentation.outputs.out_tv2).toMatchObject({
      followingOutputId: "",
      info: { name: "Church B staged" },
    });
  });

  it("creates slots from the registry and keeps them across controller navigation", () => {
    loadRegistry();

    expect(store.getState().presentation.outputs.out_tv2).toMatchObject({
      id: "out_tv2",
      type: "projector",
      isTransmitting: false,
    });

    store.dispatch(
      setOutputTransmitting({ outputId: "projector", value: true }),
    );
    store.dispatch(
      setOutputTransmitting({ outputId: "out_tv2", value: true }),
    );
    store.dispatch(
      updatePresentation({
        type: "song",
        name: "Shared live slide",
        slide: {
          id: "slide-live",
          name: "Shared live slide",
          type: "Verse",
          boxes: [{ words: "Welcome", width: 100, height: 100 }],
        },
        outputIds: ["projector", "out_tv2"],
      } as Presentation),
    );

    // This is the route leave/return case: the root registry listener receives
    // no new snapshot between the reset and the next controller visit.
    store.dispatch({ type: "RESET_CONTROLLER_SESSION" });

    expect(store.getState().presentation.outputs.out_tv2).toMatchObject({
      isTransmitting: true,
      info: { name: "Shared live slide" },
    });
    store.dispatch(
      setOutputTransmitting({ outputId: "out_tv2", value: false }),
    );
    expect(store.getState().presentation.outputs.out_tv2.isTransmitting).toBe(
      false,
    );
    expect(store.getState().presentation.outputs.projector.isTransmitting).toBe(
      true,
    );
  });

  it("drops custom slots on a full reset so another church cannot inherit them", () => {
    loadRegistry();
    expect(store.getState().presentation.outputs.out_tv2).toBeDefined();

    store.dispatch({ type: "RESET" });

    expect(store.getState().presentation.outputs.out_tv2).toBeUndefined();
    expect(store.getState().presentation.outputs.projector).toBeDefined();
  });

  it("rejects a local mirror relationship outside the configured source list", () => {
    loadRegistry();
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: { out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" } },
    }));
    store.dispatch(setOutputFollowing({ outputId: "out_tv2", followingOutputId: "projector", followingOutputName: "Main" }));

    expect(store.getState().presentation.outputs.out_tv2.followingOutputId).toBe("");
  });

  it("rejects an unauthorized remote mirror target", () => {
    loadRegistry();
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: { out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" } },
    }));
    store.dispatch(updateOutputsFromRemote({
      out_tv2: {
        type: "projector",
        info: {
          displayType: "projector",
          name: "Private stage",
          type: "song",
          slide: null,
        },
        followingOutputId: "projector",
        followingOutputName: "Main",
      },
    }));

    expect(store.getState().presentation.outputs.out_tv2.followingOutputId).toBe("projector");
    expect(store.getState().presentation.outputs.out_tv2.followingSnapshot?.info.name).toBe("");
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("");
  });

  it("accepts an explicitly authorized cross-profile relationship and retains destination staging", () => {
    loadRegistry([
      ...registry,
      { id: "out_monitor", type: "monitor", name: "Stage Monitor", order: 4 },
    ]);
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: {
        out_tv2: { configured: true, sourceIds: ["out_monitor"], preferredSourceId: "out_monitor" },
      },
    }));
    store.dispatch(updateOutputsFromRemote({
      out_monitor: {
        type: "monitor",
        info: {
          displayType: "monitor",
          name: "Monitor live",
          type: "song",
          slide: null,
          time: 20,
          nextSlide: { type: "Verse", id: "next", name: "Next", boxes: [] },
        },
      },
      out_tv2: {
        type: "projector",
        info: { displayType: "projector", name: "Projector staged", type: "song", slide: null, time: 10 },
        followingOutputId: "out_monitor",
        followingOutputName: "Stage Monitor",
      },
    }));

    expect(store.getState().presentation.outputs.out_tv2.type).toBe("projector");
    expect(store.getState().presentation.outputs.out_tv2.followingOutputId).toBe("out_monitor");
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").type).toBe("monitor");
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.nextSlide?.name).toBe("Next");
    expect(store.getState().presentation.outputs.out_tv2.info.name).toBe("Projector staged");
  });

  it("keeps an established second eligible legacy source live through registry reordering", () => {
    const withLegacySources = [
      ...registry,
      { id: "out_first", type: "projector", name: "First eligible", order: 4 },
      { id: "out_second", type: "projector", name: "Second eligible", order: 5 },
    ];
    loadRegistry(withLegacySources);
    store.dispatch(setDisplayMirrorSettingsForChurch({ churchId: "church-a", data: null }));
    store.dispatch(updateOutputsFromRemote({
      out_first: {
        type: "projector",
        info: { displayType: "projector", name: "First slide", type: "song", time: 10, slide: { id: "first", name: "First", type: "Verse", boxes: [] } },
      },
      out_second: {
        type: "projector",
        info: { displayType: "projector", name: "Second slide 1", type: "song", time: 20, slide: { id: "second-1", name: "Second 1", type: "Verse", boxes: [] } },
      },
      out_tv2: {
        type: "projector",
        info: { displayType: "projector", name: "TV2 staged", type: "song", time: 1, slide: null },
        followingOutputId: "out_second",
        followingOutputName: "Second eligible",
      },
    }));

    expect(store.getState().presentation.outputs.out_tv2.followingOutputId).toBe("out_second");
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Second slide 1");

    store.dispatch(setDisplayOutputsForChurch({
      churchId: "church-a",
      data: withLegacySources.map((output) => ({
        ...output,
        order: output.id === "out_second" ? 4 : output.id === "out_first" ? 5 : output.order,
      })),
    }));
    store.dispatch(updateOutputsFromRemote({
      out_second: {
        type: "projector",
        info: { displayType: "projector", name: "Second slide 2", type: "song", time: 21, slide: { id: "second-2", name: "Second 2", type: "Verse", boxes: [] } },
      },
    }));

    expect(store.getState().presentation.outputs.out_tv2.followingOutputId).toBe("out_second");
    expect(store.getState().presentation.outputs.out_tv2.followingSnapshot).toBeUndefined();
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Second slide 2");
  });

  it("recovers an established legacy mirror when its held source becomes available", () => {
    const unavailableSourceRegistry = [
      ...registry,
      { id: "out_first", type: "projector", name: "First eligible", order: 4, enabled: true },
      { id: "out_second", type: "projector", name: "Second eligible", order: 5, enabled: false },
    ];
    loadRegistry(unavailableSourceRegistry);
    store.dispatch(setDisplayMirrorSettingsForChurch({ churchId: "church-a", data: null }));
    store.dispatch(updateOutputsFromRemote({
      out_second: {
        type: "projector",
        info: { displayType: "projector", name: "Recovered live frame", type: "song", time: 30, slide: null },
      },
      out_tv2: {
        type: "projector",
        info: { displayType: "projector", name: "TV2 staged", type: "song", time: 10, slide: null },
        followingOutputId: "out_second",
        followingOutputName: "Second eligible",
        followingSnapshot: {
          id: "out_second",
          type: "projector",
          info: { displayType: "projector", name: "Saved held frame", type: "song", slide: null },
          prevInfo: { displayType: "projector", name: "Saved held frame", type: "song", slide: null },
          itemContentBlocked: false,
          boardAliasId: "",
        },
      },
    }));

    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Saved held frame");
    store.dispatch(setDisplayOutputsForChurch({
      churchId: "church-a",
      data: unavailableSourceRegistry.map((output) => output.id === "out_second"
        ? { ...output, enabled: true }
        : output),
    }));

    expect(store.getState().presentation.outputs.out_tv2.followingSnapshot).toBeUndefined();
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Recovered live frame");
  });

  it("holds remote mirror validation until the church display and mirror registries load", () => {
    store.dispatch(updateOutputsFromRemote({
      out_tv2: {
        type: "projector",
        info: { displayType: "projector", name: "TV2 stage", type: "song", slide: null, time: 10 },
        followingOutputId: "out_source",
        followingOutputName: "Source",
      },
      out_source: {
        type: "projector",
        info: { displayType: "projector", name: "Source live", type: "song", slide: null, time: 20 },
      },
    }));

    // The presentation listener can hydrate before the root display/config
    // listeners. Keep its stable IDs until those church-scoped nodes arrive.
    expect(store.getState().presentation.outputs.out_tv2.followingOutputId).toBe("out_source");

    loadRegistry([
      ...registry,
      {
        id: "out_source",
        type: "projector",
        name: "Source",
        order: 4,
        settings: {
          showClock: false,
          showTimer: false,
          clockFontSize: 88,
          showBackground: false,
          transitionDurationMs: 1200,
          localVideoAudioEnabled: true,
          localVideoVolume: 35,
        },
      },
    ]);
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: { out_tv2: { configured: true, sourceIds: ["out_source"], preferredSourceId: "out_source" } },
    }));

    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Source live");
  });

  it("keeps held frames and reconciles them from wrapped remote snapshots", async () => {
    loadRegistry();
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: {
        out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" },
      },
    }));
    store.dispatch(updateOutputsFromRemote({
      out_source: {
        type: "projector",
        info: { displayType: "projector", name: "Held source frame", type: "song", slide: null, time: 20 },
      },
      out_tv2: {
        type: "projector",
        info: { displayType: "projector", name: "Lobby stage", type: "song", slide: null, time: 10 },
        followingOutputId: "out_source",
        followingOutputName: "Source",
      },
    }));
    const heldSnapshot = store.getState().presentation.outputs.out_tv2.followingSnapshot;
    expect(heldSnapshot?.info.name).toBe("Held source frame");

    globalFireDbInfo.writeCapabilities.presentation = true;
    store.dispatch(updateOutputsFromRemote({
      outputs: {
        out_tv2: {
          type: "projector",
          followingOutputId: "out_source",
          followingOutputName: "Source",
        },
      },
      completeSnapshot: true,
    }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(store.getState().presentation.outputs.out_tv2.followingSnapshot).toEqual(heldSnapshot);
    expect(mockWriteDisplayMirrorHoldSnapshot).toHaveBeenCalledWith(
      globalFireDbInfo.db,
      "church-a",
      "out_tv2",
      "out_source",
      heldSnapshot,
      "Source",
    );
  });

  it("captures the current source frame if its configured relationship is removed", async () => {
    const withSource = [
      ...registry,
      {
        id: "out_source",
        type: "projector",
        name: "Source",
        order: 4,
        settings: {
          showClock: false,
          showTimer: false,
          clockFontSize: 88,
          showBackground: false,
          transitionDurationMs: 1200,
          localVideoAudioEnabled: true,
          localVideoVolume: 35,
        },
      },
    ];
    loadRegistry(withSource);
    store.dispatch(setDisplayMirrorSettingsForChurch({ churchId: "church-a", data: null }));
    store.dispatch(updateOutputsFromRemote({
      out_source: {
        type: "projector",
        info: { displayType: "projector", name: "Source live", type: "song", slide: null, time: 20 },
      },
      out_tv2: {
        type: "projector",
        info: { displayType: "projector", name: "TV2 stage", type: "song", slide: null, time: 10 },
        followingOutputId: "out_source",
        followingOutputName: "Source",
      },
    }));

    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: { out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" } },
    }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(store.getState().presentation.outputs.out_tv2.followingSnapshot?.info.name).toBe("Source live");
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Source live");
    expect(store.getState().presentation.outputs.out_tv2.followingSnapshot?.renderSettings).toMatchObject({
      showClock: false,
      showTimer: false,
      clockFontSize: 88,
      showBackground: false,
      transitionDurationMs: 1200,
    });
    expect(store.getState().presentation.outputs.out_tv2.followingSnapshot?.renderSettings).not.toHaveProperty("localVideoAudioEnabled");
    expect(store.getState().presentation.outputs.out_tv2.followingSnapshot?.renderSettings).not.toHaveProperty("localVideoVolume");
    expect(selectDisplayRenderIdentity(store.getState(), "out_tv2")).toMatchObject({
      renderingOutputId: "out_source",
      isHoldingSnapshot: true,
      heldRenderSettings: { showClock: false, showBackground: false },
    });
  });

  it("restores a held source's visual settings on a new client while keeping the destination settings local", () => {
    loadRegistry(registry.map((output) => output.id === "out_tv2"
      ? {
          ...output,
          settings: { showClock: true, showBackground: true, localVideoAudioEnabled: true, localVideoVolume: 42 },
        }
      : output));
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: { out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" } },
    }));
    store.dispatch(updateOutputsFromRemote({
      out_tv2: {
        type: "projector",
        info: { displayType: "projector", name: "Stage", type: "song", slide: null },
        followingOutputId: "out_deleted_source",
        followingOutputName: "Deleted source",
        followingSnapshot: {
          id: "out_deleted_source",
          type: "projector",
          info: { displayType: "projector", name: "Held source frame", type: "song", slide: null },
          prevInfo: { displayType: "projector", name: "Held source frame", type: "song", slide: null },
          itemContentBlocked: false,
          boardAliasId: "",
          renderSettings: {
            showClock: false,
            showTimer: false,
            clockFontSize: 96,
            timerFontSize: 44,
            showNextSlide: true,
            showBackground: false,
            transitionDurationMs: 900,
          },
          capturedAt: 42,
        },
      },
    }));

    const { renderingOutputId, isHoldingSnapshot, heldRenderSettings } =
      selectDisplayRenderIdentity(store.getState(), "out_tv2");
    expect({ renderingOutputId, isHoldingSnapshot, heldRenderSettings }).toMatchObject({
      renderingOutputId: "out_deleted_source",
      isHoldingSnapshot: true,
      heldRenderSettings: {
        showClock: false,
        showBackground: false,
        transitionDurationMs: 900,
      },
    });
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Held source frame");
    expect(store.getState().displayOutputs.list.find((output: { id: string; settings?: unknown }) => output.id === "out_tv2")?.settings).toMatchObject({
      showClock: true,
      showBackground: true,
      localVideoAudioEnabled: true,
      localVideoVolume: 42,
    });
  });

  it("clears a stale held appearance when an authoritative update confirms the source is allowed", () => {
    const withSource = [
      ...registry,
      {
        id: "out_source",
        type: "projector",
        name: "Source",
        order: 4,
        settings: { showBackground: true },
      },
    ];
    loadRegistry(withSource);
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: {
        out_tv2: {
          configured: true,
          sourceIds: ["out_source"],
          preferredSourceId: "out_source",
        },
      },
    }));
    store.dispatch(updateOutputsFromRemote({
      out_source: {
        type: "projector",
        info: { displayType: "projector", name: "Source live", type: "song", slide: null, time: 20 },
      },
      out_tv2: {
        type: "projector",
        info: { displayType: "projector", name: "TV2 stage", type: "song", slide: null, time: 10 },
        followingOutputId: "out_source",
        followingOutputName: "Source",
      },
    }));

    const source = store.getState().presentation.outputs.out_source;
    const staleSnapshot = {
      id: source.id,
      type: source.type,
      info: source.info,
      prevInfo: source.prevInfo,
      itemContentBlocked: source.itemContentBlocked,
      itemContentBlockedTime: source.itemContentBlockedTime,
      boardAliasId: source.boardAliasId,
      capturedAt: 42,
      renderSettings: {
        showClock: false,
        showTimer: false,
        clockFontSize: 75,
        timerFontSize: 75,
        showNextSlide: false,
        showBackground: false,
        transitionDurationMs: 500,
      },
    };
    store.dispatch(presentationSlice.actions.restoreOutputFollowing({
      outputId: "out_tv2",
      followingOutputId: "out_source",
      followingOutputName: "Source",
      followingSnapshot: staleSnapshot,
    }));
    expect(selectDisplayRenderIdentity(store.getState(), "out_tv2").heldRenderSettings?.showBackground).toBe(false);

    // A newer remote frame says the relation is valid and includes an old held
    // snapshot. The sync middleware strips that frame, so the reducer must
    // distinguish the explicit clear from an omitted snapshot field.
    store.dispatch(updateOutputsFromRemote({
      out_tv2: {
        type: "projector",
        followingOutputId: "out_source",
        followingOutputName: "Source",
        followingSnapshot: staleSnapshot,
      },
    }));

    expect(store.getState().presentation.outputs.out_tv2.followingSnapshot).toBeUndefined();
    expect(selectDisplayRenderIdentity(store.getState(), "out_tv2")).toMatchObject({
      renderingOutputId: "out_source",
      isHoldingSnapshot: false,
    });
  });

  it("clears a stale held appearance on the built-in output update path", () => {
    loadRegistry();
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: {
        monitor: {
          configured: true,
          sourceIds: ["projector"],
          preferredSourceId: "projector",
        },
      },
    }));
    store.dispatch(updateOutputsFromRemote({
      projector: {
        type: "projector",
        info: { displayType: "projector", name: "Source live", type: "song", slide: null, time: 20 },
      },
      monitor: {
        type: "monitor",
        info: { displayType: "monitor", name: "Monitor stage", type: "song", slide: null, time: 10 },
        followingOutputId: "projector",
        followingOutputName: "Main",
      },
    }));

    const source = store.getState().presentation.outputs.projector;
    const staleSnapshot = {
      id: source.id,
      type: source.type,
      info: source.info,
      prevInfo: source.prevInfo,
      itemContentBlocked: source.itemContentBlocked,
      itemContentBlockedTime: source.itemContentBlockedTime,
      boardAliasId: source.boardAliasId,
      capturedAt: 42,
      renderSettings: {
        showClock: false,
        showTimer: false,
        clockFontSize: 75,
        timerFontSize: 75,
        showNextSlide: false,
        showBackground: false,
        transitionDurationMs: 500,
      },
    };
    store.dispatch(presentationSlice.actions.restoreOutputFollowing({
      outputId: "monitor",
      followingOutputId: "projector",
      followingOutputName: "Main",
      followingSnapshot: staleSnapshot,
    }));
    store.dispatch(updateOutputsFromRemote({
      monitor: {
        type: "monitor",
        followingOutputId: "projector",
        followingOutputName: "Main",
        followingSnapshot: staleSnapshot,
      },
    }));

    expect(store.getState().presentation.outputs.monitor.followingSnapshot).toBeUndefined();
    expect(selectDisplayRenderIdentity(store.getState(), "monitor")).toMatchObject({
      renderingOutputId: "projector",
      isHoldingSnapshot: false,
    });
  });

  it("accepts legacy held snapshots without visual settings", () => {
    loadRegistry();
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: { out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" } },
    }));
    store.dispatch(updateOutputsFromRemote({
      out_tv2: {
        type: "projector",
        info: { displayType: "projector", name: "Staged frame", type: "song", slide: null },
        followingOutputId: "out_old_source",
        followingOutputName: "Older client source",
        followingSnapshot: {
          id: "out_old_source",
          type: "projector",
          info: { displayType: "projector", name: "Legacy held frame", type: "song", slide: null },
          prevInfo: { displayType: "projector", name: "Legacy held frame", type: "song", slide: null },
          itemContentBlocked: false,
          boardAliasId: "",
        },
      },
    }));

    const { renderingOutputId, isHoldingSnapshot, heldRenderSettings } =
      selectDisplayRenderIdentity(store.getState(), "out_tv2");
    expect({ renderingOutputId, isHoldingSnapshot, heldRenderSettings }).toMatchObject({
      renderingOutputId: "out_old_source",
      isHoldingSnapshot: true,
    });
    expect(heldRenderSettings).toBeUndefined();
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Legacy held frame");
  });

  it("holds the last source frame until Stop after a source is removed", async () => {
    const withSource = [
      ...registry,
      { id: "out_source", type: "projector", name: "Lobby Source", order: 4 },
    ];
    loadRegistry(withSource);
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: {
        out_tv2: {
          configured: true,
          sourceIds: ["out_source"],
          preferredSourceId: "out_source",
        },
      },
    }));
    store.dispatch(setOutputTransmitting({ outputId: "out_source", value: true }));
    store.dispatch(setOutputTransmitting({ outputId: "out_tv2", value: true }));
    store.dispatch(updatePresentation({
      type: "song",
      name: "Source frame",
      slide: { id: "source-slide", name: "Source frame", type: "Verse", boxes: [] },
      outputIds: ["out_source"],
    } as Presentation));
    store.dispatch(updatePresentation({
      type: "song",
      name: "TV2 staged",
      slide: { id: "tv2-slide", name: "TV2 staged", type: "Verse", boxes: [] },
      outputIds: ["out_tv2"],
    } as Presentation));
    await new Promise((resolve) => setTimeout(resolve, 20));
    globalFireDbInfo.writeCapabilities.presentation = true;
    store.dispatch(setOutputFollowing({
      outputId: "out_tv2",
      controllerId: "aux-lobby",
      followingOutputId: "out_source",
      followingOutputName: "Lobby Source",
    }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Source frame");

    store.dispatch(setDisplayOutputsForChurch({ churchId: "church-a", data: registry }));
    expect(store.getState().presentation.outputs.out_source.info.name).toBe("Source frame");
    expect(selectOutputFollowingName(store.getState(), "out_tv2")).toBe("Lobby Source");
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Source frame");

    await new Promise((resolve) => setTimeout(resolve, 20));
    globalFireDbInfo.writeCapabilities.presentation = true;
    store.dispatch(setOutputFollowing({ outputId: "out_tv2", controllerId: "aux-lobby", followingOutputId: "" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.getState().presentation.outputs.out_source).toBeUndefined();
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("TV2 staged");
  });
});
