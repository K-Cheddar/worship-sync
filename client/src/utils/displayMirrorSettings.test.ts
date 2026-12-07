import type { DisplayOutput } from "./displayOutputs";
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
  { id: "credits", type: "credits", name: "Credits", order: 6, enabled: true },
];

describe("per-display mirror configuration", () => {
  it("keeps legacy churches on the enabled same-type defaults", () => {
    expect(normalizeDisplayMirrorSetting(undefined, destination, outputs)).toEqual({
      configured: true,
      sourceIds: ["projector", "out_tvs"],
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

  it("filters self, missing, disabled, pull, and cross-type sources", () => {
    expect(
      normalizeDisplayMirrorSetting(
        {
          configured: true,
          sourceIds: ["out_tv2", "projector", "out_off", "monitor", "credits", "deleted"],
          preferredSourceId: "monitor",
        },
        destination,
        outputs,
      ),
    ).toEqual({ configured: true, sourceIds: ["projector"], preferredSourceId: "" });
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
