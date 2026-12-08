import { type Database } from "firebase/database";
import {
  writeControllerOutputAssignment,
  writeControllerProfiles,
} from "./controllerProfilesWriter";
import { getDefaultControllerProfiles } from "./controllerProfiles";

const setMock = jest.fn().mockResolvedValue(undefined);
const updateMock = jest.fn().mockResolvedValue(undefined);
const runTransactionMock = jest.fn();

jest.mock("firebase/database", () => ({
  ref: (_db: unknown, path: string) => ({ path }),
  set: (target: unknown, value: unknown) => setMock(target, value),
  update: (target: unknown, value: unknown) => updateMock(target, value),
  runTransaction: (target: unknown, updateValue: (current: unknown) => unknown) =>
    runTransactionMock(target, updateValue),
}));

const db = {} as Database;

beforeEach(() => {
  setMock.mockClear().mockResolvedValue(undefined);
  updateMock.mockClear().mockResolvedValue(undefined);
  runTransactionMock.mockReset();
});

describe("persisting controller profiles", () => {
  it("writes legacy and rich icon appearance in the church-scoped profile update", async () => {
    const previous = getDefaultControllerProfiles();
    const next = previous.map((profile) =>
      profile.id === "presentation"
        ? {
          ...profile,
          icon: "captions" as const,
          iconColor: "teal" as const,
          homeIcon: { source: "tabler" as const, name: "device-desktop", color: "#12abef" },
        }
        : profile,
    );

    await writeControllerProfiles(db, "church-1", next, previous);

    expect(setMock).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledTimes(1);
    const [target, payload] = updateMock.mock.calls[0];
    expect(target.path).toBe("churches/church-1/data/controllerProfiles");
    expect(payload).toEqual({
      "presentation/icon": "captions",
      "presentation/iconColor": "teal",
      "presentation/homeIcon": { source: "tabler", name: "device-desktop", color: "#12abef" },
    });
  });

  it("updates one display assignment from the latest profile without replacing other settings", async () => {
    const profile = {
      ...getDefaultControllerProfiles()[0],
      id: "ctrl_lobby",
      type: "aux-presentation" as const,
      name: "Lobby",
      outputIds: ["out_lobby", "out_retired"],
      outputsConfigured: true,
      defaultSendOutputIds: ["out_lobby"],
    };
    const latest = {
      ...profile,
      name: "Lobby team",
      description: "Renamed on another client",
    };
    runTransactionMock.mockImplementation(async (
      target: unknown,
      updater: (current: unknown) => unknown,
    ) => {
      const updated = updater(latest);
      return {
        committed: true,
        snapshot: { val: () => updated },
        target,
      };
    });

    const saved = await writeControllerOutputAssignment(
      db,
      "church-1",
      profile,
      "out_lobby",
      false,
      [{ id: "out_lobby", type: "projector", name: "TVs", order: 0, enabled: true }],
    );

    expect(runTransactionMock).toHaveBeenCalledTimes(1);
    expect(runTransactionMock.mock.calls[0][0]).toMatchObject({
      path: "churches/church-1/data/controllerProfiles/ctrl_lobby",
    });
    expect(saved).toMatchObject({
      id: "ctrl_lobby",
      name: "Lobby team",
      description: "Renamed on another client",
      outputIds: ["out_retired"],
      outputsConfigured: true,
      defaultSendOutputIds: [],
    });
  });

  it("cleans up a deleted display from assignments and defaults without dropping other fields", async () => {
    const profile = {
      ...getDefaultControllerProfiles()[0],
      id: "ctrl_lobby",
      type: "aux-presentation" as const,
      name: "Lobby",
      description: "Lobby screens",
      outputIds: ["out_lobby", "out_stage"],
      outputsConfigured: true,
      defaultSendOutputIds: ["out_lobby"],
    };
    const latest = {
      ...profile,
      name: "Lobby team",
      description: "Updated by another controller",
    };
    runTransactionMock.mockImplementation(async (
      target: unknown,
      updater: (current: unknown) => unknown,
    ) => {
      const updated = updater(latest);
      return {
        committed: updated !== undefined,
        snapshot: { val: () => updated ?? latest },
        target,
      };
    });

    const saved = await writeControllerOutputAssignment(
      db,
      "church-1",
      profile,
      "out_lobby",
      false,
      [{ id: "out_stage", type: "monitor", name: "Stage", order: 0, enabled: true }],
    );

    expect(saved).toMatchObject({
      id: "ctrl_lobby",
      name: "Lobby team",
      description: "Updated by another controller",
      outputIds: ["out_stage"],
      outputsConfigured: true,
      defaultSendOutputIds: [],
    });
  });
});
