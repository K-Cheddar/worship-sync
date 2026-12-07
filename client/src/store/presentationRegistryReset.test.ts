import store from "./store";
import { setDisplayOutputsFromRemote } from "./displayOutputsSlice";
import {
  selectOutputFollowingName,
  selectResolvedOutputSlot,
  setOutputFollowing,
  setOutputTransmitting,
  updateOutputsFromRemote,
  updatePresentation,
} from "./presentationSlice";
import { setDisplayMirrorSettingsForChurch } from "./displayMirrorSettingsSlice";
import type { Presentation } from "../types";

const registry = [
  { id: "projector", type: "projector", name: "Main", order: 0 },
  { id: "monitor", type: "monitor", name: "Monitor", order: 1 },
  { id: "stream", type: "stream", name: "Stream", order: 2 },
  { id: "out_tv2", type: "projector", name: "TV2", order: 3 },
];

describe("presentation output registry lifecycle", () => {
  beforeEach(() => {
    store.dispatch({ type: "RESET" });
  });

  afterEach(() => {
    store.dispatch({ type: "RESET" });
  });

  it("creates slots from the registry and keeps them across controller navigation", () => {
    store.dispatch(setDisplayOutputsFromRemote(registry));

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
    store.dispatch(setDisplayOutputsFromRemote(registry));
    expect(store.getState().presentation.outputs.out_tv2).toBeDefined();

    store.dispatch({ type: "RESET" });

    expect(store.getState().presentation.outputs.out_tv2).toBeUndefined();
    expect(store.getState().presentation.outputs.projector).toBeDefined();
  });

  it("rejects a local mirror relationship outside the configured source list", () => {
    store.dispatch(setDisplayOutputsFromRemote(registry));
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: { out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" } },
    }));
    store.dispatch(setOutputFollowing({ outputId: "out_tv2", followingOutputId: "projector", followingOutputName: "Main" }));

    expect(store.getState().presentation.outputs.out_tv2.followingOutputId).toBe("");
  });

  it("rejects an unauthorized remote mirror target", () => {
    store.dispatch(setDisplayOutputsFromRemote(registry));
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: { out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" } },
    }));
    store.dispatch(updateOutputsFromRemote({
      out_tv2: { type: "projector", followingOutputId: "projector", followingOutputName: "Main" },
    }));

    expect(store.getState().presentation.outputs.out_tv2.followingOutputId).toBe("");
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

    store.dispatch(setDisplayOutputsFromRemote([
      ...registry,
      { id: "out_source", type: "projector", name: "Source", order: 4 },
    ]));
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: { out_tv2: { configured: true, sourceIds: ["out_source"], preferredSourceId: "out_source" } },
    }));

    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Source live");
  });

  it("captures the current source frame if its configured relationship is removed", async () => {
    const withSource = [
      ...registry,
      { id: "out_source", type: "projector", name: "Source", order: 4 },
    ];
    store.dispatch(setDisplayOutputsFromRemote(withSource));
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
  });

  it("holds the last source frame until Stop after a source is removed", () => {
    const withSource = [
      ...registry,
      { id: "out_source", type: "projector", name: "Lobby Source", order: 4 },
    ];
    store.dispatch(setDisplayOutputsFromRemote(withSource));
    store.dispatch(setDisplayMirrorSettingsForChurch({
      churchId: "church-a",
      data: null,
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
    store.dispatch(setOutputFollowing({
      outputId: "out_tv2",
      followingOutputId: "out_source",
      followingOutputName: "Lobby Source",
    }));
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Source frame");

    store.dispatch(setDisplayOutputsFromRemote(registry));
    expect(store.getState().presentation.outputs.out_source.info.name).toBe("Source frame");
    expect(selectOutputFollowingName(store.getState(), "out_tv2")).toBe("Lobby Source");
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("Source frame");

    store.dispatch(setOutputFollowing({ outputId: "out_tv2", followingOutputId: "" }));
    expect(store.getState().presentation.outputs.out_source).toBeUndefined();
    expect(selectResolvedOutputSlot(store.getState(), "out_tv2").info.name).toBe("TV2 staged");
  });
});
