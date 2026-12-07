import type { DisplayOutput } from "./displayOutputs";
import type { ControllerProfile } from "./controllerProfiles";
import { normalizeDisplayMirrorSetting } from "./displayMirrorSettings";

const destination: DisplayOutput = {
  id: "out_tv2",
  type: "projector",
  name: "TV2",
  order: 3,
  enabled: true,
};

const outputs: DisplayOutput[] = [
  { id: "projector", type: "projector", name: "Projector", order: 0, enabled: true },
  { id: "out_tvs", type: "projector", name: "TVs", order: 1, enabled: true },
  destination,
  { id: "out_off", type: "projector", name: "Retired", order: 4, enabled: false },
  { id: "monitor", type: "monitor", name: "Monitor", order: 5, enabled: true },
  { id: "stream", type: "stream", name: "Stream", order: 6, enabled: true },
  { id: "credits", type: "credits", name: "Credits", order: 7, enabled: true },
];

const auxProfile: ControllerProfile = {
  id: "aux-lobby",
  type: "aux-presentation",
  name: "Lobby",
  description: "",
  order: 0,
  enabled: true,
  outputIds: [destination.id],
  outputsConfigured: true,
  defaultSendOutputIds: [],
  outlineScope: "aux-lobby",
};

describe("per-display mirror configuration", () => {
  it("keeps legacy defaults scoped to unassigned displays on an Aux controller", () => {
    expect(normalizeDisplayMirrorSetting(undefined, destination, outputs, [auxProfile])).toEqual({
      configured: true,
      sourceIds: ["projector", "out_tvs"],
      preferredSourceId: "",
    });
  });

  it("does not expand legacy defaults for unassigned or non-Aux controllers", () => {
    expect(normalizeDisplayMirrorSetting(undefined, destination, outputs)).toEqual({
      configured: true,
      sourceIds: [],
      preferredSourceId: "",
    });
  });

  it("preserves an explicitly empty source list", () => {
    expect(
      normalizeDisplayMirrorSetting(
        { configured: true, sourceIds: [], preferredSourceId: "projector" },
        destination,
        outputs,
      ),
    ).toEqual({ configured: true, sourceIds: [], preferredSourceId: "" });
  });

  it("keeps legacy defaults same-type and requires explicit cross-type configuration", () => {
    expect(
      normalizeDisplayMirrorSetting(
        {
          configured: true,
          sourceIds: ["out_tv2", "projector", "out_off", "monitor", "stream", "credits", "deleted"],
          preferredSourceId: "monitor",
        },
        destination,
        outputs,
      ),
    ).toEqual({ configured: true, sourceIds: ["projector", "monitor"], preferredSourceId: "monitor" });
    expect(normalizeDisplayMirrorSetting(undefined, destination, outputs, [auxProfile]).sourceIds)
      .toEqual(["projector", "out_tvs"]);
  });

  it("keeps Stream cross-type pairs unsupported", () => {
    expect(
      normalizeDisplayMirrorSetting(
        { configured: true, sourceIds: ["stream"], preferredSourceId: "stream" },
        destination,
        outputs,
      ),
    ).toEqual({ configured: true, sourceIds: [], preferredSourceId: "" });
  });

  it("keeps the preferred source only while it is allowed", () => {
    expect(
      normalizeDisplayMirrorSetting(
        { configured: true, sourceIds: ["projector", "out_tvs"], preferredSourceId: "out_tvs" },
        destination,
        outputs,
      ).preferredSourceId,
    ).toBe("out_tvs");
  });
});
