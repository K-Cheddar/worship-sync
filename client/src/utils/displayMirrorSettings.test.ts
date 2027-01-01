import type { DisplayOutput } from "./displayOutputs";
import type { ControllerProfile } from "./controllerProfiles";
import { isConfiguredMirrorSource, normalizeDisplayMirrorSetting } from "./displayMirrorSettings";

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
  it("chooses one legacy default on an Aux controller without treating it as configured", () => {
    expect(normalizeDisplayMirrorSetting(undefined, destination, outputs, [auxProfile])).toEqual({
      configured: false,
      sourceIds: ["projector"],
      preferredSourceId: "projector",
    });
  });

  it("does not expand legacy defaults for unassigned or non-Aux controllers", () => {
    expect(normalizeDisplayMirrorSetting(undefined, destination, outputs)).toEqual({
      configured: false,
      sourceIds: [],
      preferredSourceId: "",
    });
  });

  it("keeps a valid active legacy relationship ahead of the default", () => {
    expect(
      normalizeDisplayMirrorSetting(
        undefined,
        destination,
        outputs,
        [auxProfile],
        auxProfile.id,
        "out_tvs",
      ),
    ).toEqual({ configured: false, sourceIds: ["out_tvs"], preferredSourceId: "out_tvs" });
  });

  it("does not treat a proposed legacy source as the established active relationship", () => {
    expect(isConfiguredMirrorSource(undefined, destination, "out_tvs", outputs, [auxProfile]))
      .toBe(false);
    expect(isConfiguredMirrorSource(undefined, destination, "out_tvs", outputs, [auxProfile], auxProfile.id, "out_tvs"))
      .toBe(true);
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

  it("resolves old multiple sources to the active relationship, preferred source, or stored order", () => {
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
    ).toEqual({ configured: true, sourceIds: ["monitor"], preferredSourceId: "monitor" });
    expect(normalizeDisplayMirrorSetting(undefined, destination, outputs, [auxProfile]).sourceIds)
      .toEqual(["projector"]);
    expect(
      normalizeDisplayMirrorSetting(
        { configured: true, sourceIds: ["projector", "out_tvs"], preferredSourceId: "out_tvs" },
        destination,
        outputs,
        [auxProfile],
        auxProfile.id,
        "projector",
      ).sourceIds,
    ).toEqual(["projector"]);
    expect(
      normalizeDisplayMirrorSetting(
        { configured: true, sourceIds: ["projector", "out_tvs"], preferredSourceId: "missing" },
        destination,
        outputs,
      ).sourceIds,
    ).toEqual(["projector"]);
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

  it("keeps the selected source only while it is allowed", () => {
    expect(
      normalizeDisplayMirrorSetting(
        { configured: true, sourceIds: ["projector", "out_tvs"], preferredSourceId: "out_tvs" },
        destination,
        outputs,
      ),
    ).toEqual({ configured: true, sourceIds: ["out_tvs"], preferredSourceId: "out_tvs" });
  });
});
