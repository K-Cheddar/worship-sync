import { type Database } from "firebase/database";
import {
  writeControllerDefaultSend,
  writeControllerOutputAssignment,
  writeControllerProfiles,
} from "./controllerProfilesWriter";
import { getDefaultControllerProfiles } from "./controllerProfiles";
import type { DisplayOutput } from "./displayOutputs";

const setMock = jest.fn().mockResolvedValue(undefined);
const updateMock = jest.fn().mockResolvedValue(undefined);
const getMock = jest.fn().mockResolvedValue({ exists: () => true });
const onValueMock = jest.fn().mockReturnValue(jest.fn());
const runTransactionMock = jest.fn();

jest.mock("firebase/database", () => ({
  ref: (_db: unknown, path: string) => ({ path }),
  get: (target: unknown) => getMock(target),
  onValue: (target: unknown, callback: () => void) => onValueMock(target, callback),
  set: (target: unknown, value: unknown) => setMock(target, value),
  update: (target: unknown, value: unknown) => updateMock(target, value),
  runTransaction: (target: unknown, updateValue: (current: unknown) => unknown) =>
    runTransactionMock(target, updateValue),
}));

const db = {} as Database;

beforeEach(() => {
  setMock.mockClear().mockResolvedValue(undefined);
  updateMock.mockClear().mockResolvedValue(undefined);
  getMock.mockReset().mockResolvedValue({ exists: () => true });
  onValueMock.mockReset().mockReturnValue(jest.fn());
  runTransactionMock.mockReset();
});

describe("persisting controller profiles", () => {
  it("initializes a missing built-in presentation profile during assignment", async () => {
    const profile = getDefaultControllerProfiles()[0];
    let initialized: unknown;
    runTransactionMock.mockImplementation(async (
      target: unknown,
      updater: (current: unknown) => unknown,
    ) => {
      initialized = updater(null);
      return {
        committed: initialized !== undefined,
        snapshot: { val: () => initialized },
        target,
      };
    });

    const saved = await writeControllerOutputAssignment(
      db,
      "church-1",
      profile,
      "projector",
      true,
      [{ id: "projector", type: "projector", name: "Main", order: 0, enabled: true }],
    );

    expect(getMock).not.toHaveBeenCalled();
    expect(onValueMock).not.toHaveBeenCalled();
    expect(initialized).toMatchObject({ id: "presentation", type: "presentation" });
    expect(saved?.id).toBe("presentation");
  });

  it("initializes a missing built-in presentation profile during default-send update", async () => {
    const profile = getDefaultControllerProfiles()[0];
    let initialized: unknown;
    runTransactionMock.mockImplementation(async (
      target: unknown,
      updater: (current: unknown) => unknown,
    ) => {
      initialized = updater(null);
      return {
        committed: initialized !== undefined,
        snapshot: { val: () => initialized },
        target,
      };
    });

    const saved = await writeControllerDefaultSend(
      db,
      "church-1",
      profile,
      "projector",
      true,
      [{ id: "projector", type: "projector", name: "Main", order: 0, enabled: true }],
    );

    expect(getMock).not.toHaveBeenCalled();
    expect(onValueMock).not.toHaveBeenCalled();
    expect(initialized).toMatchObject({
      id: "presentation",
      type: "presentation",
      defaultSendOutputIds: ["projector"],
    });
    expect(saved?.defaultSendOutputIds).toEqual(["projector"]);
  });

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
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(onValueMock.mock.invocationCallOrder[0]).toBeLessThan(
      getMock.mock.invocationCallOrder[0],
    );
    expect(getMock.mock.invocationCallOrder[0]).toBeLessThan(
      runTransactionMock.mock.invocationCallOrder[0],
    );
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

  it("updates a profile in a legacy array registry without creating a new keyed record", async () => {
    const profile = {
      ...getDefaultControllerProfiles()[0],
      id: "ctrl_lobby",
      type: "aux-presentation" as const,
      name: "Lobby",
      outputIds: ["out_lobby"],
      outputsConfigured: true,
      defaultSendOutputIds: [],
    };
    let persistedRegistry: unknown = [profile];
    getMock.mockImplementation(async (target: { path: string }) => ({
      exists: () => target.path.endsWith("/ctrl_lobby") ? false : true,
      val: () => persistedRegistry,
    }));
    runTransactionMock.mockImplementation(async (
      target: { path: string },
      updater: (current: unknown) => unknown,
    ) => {
      const updated = updater(persistedRegistry);
      if (updated !== undefined) persistedRegistry = updated;
      return {
        committed: updated !== undefined,
        snapshot: { val: () => persistedRegistry },
        target,
      };
    });

    const saved = await writeControllerOutputAssignment(
      db,
      "church-1",
      profile,
      "out_lobby",
      false,
      [{ id: "out_lobby", type: "projector", name: "Lobby", order: 0, enabled: true }],
    );

    expect(runTransactionMock.mock.calls[0][0]).toMatchObject({
      path: "churches/church-1/data/controllerProfiles",
    });
    expect(Array.isArray(persistedRegistry)).toBe(true);
    expect(persistedRegistry).toMatchObject([
      { id: "ctrl_lobby", outputIds: null, outputsConfigured: true },
    ]);
    expect(saved?.outputIds).toEqual([]);
  });

  it("updates default-send settings in a legacy array registry", async () => {
    const profile = {
      ...getDefaultControllerProfiles()[0],
      id: "ctrl_lobby",
      type: "aux-presentation" as const,
      name: "Lobby",
      outputIds: ["out_lobby"],
      outputsConfigured: true,
      defaultSendOutputIds: [],
    };
    let persistedRegistry: unknown = [profile];
    getMock.mockImplementation(async (target: { path: string }) => ({
      exists: () => target.path.endsWith("/ctrl_lobby") ? false : true,
      val: () => persistedRegistry,
    }));
    runTransactionMock.mockImplementation(async (
      target: { path: string },
      updater: (current: unknown) => unknown,
    ) => {
      const updated = updater(persistedRegistry);
      if (updated !== undefined) persistedRegistry = updated;
      return {
        committed: updated !== undefined,
        snapshot: { val: () => persistedRegistry },
        target,
      };
    });

    const saved = await writeControllerDefaultSend(
      db,
      "church-1",
      profile,
      "out_lobby",
      true,
      [{ id: "out_lobby", type: "projector", name: "Lobby", order: 0, enabled: true }],
    );

    expect(runTransactionMock.mock.calls[0][0]).toMatchObject({
      path: "churches/church-1/data/controllerProfiles",
    });
    expect(persistedRegistry).toMatchObject([
      { id: "ctrl_lobby", defaultSendOutputIds: ["out_lobby"] },
    ]);
    expect(saved?.defaultSendOutputIds).toEqual(["out_lobby"]);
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

  it("keeps an explicitly empty assignment after deleting the last output from a disabled legacy profile", async () => {
    const profile = {
      ...getDefaultControllerProfiles()[0],
      id: "ctrl_disabled",
      type: "aux-presentation" as const,
      name: "Disabled Controller",
      enabled: false,
      outputIds: ["out_removed"],
      outputsConfigured: false,
      defaultSendOutputIds: ["out_removed"],
    };
    let persisted: unknown = profile;
    runTransactionMock.mockImplementation(async (
      _target: unknown,
      updater: (current: unknown) => unknown,
    ) => {
      const next = updater(persisted);
      if (next !== undefined) persisted = next;
      return { committed: next !== undefined, snapshot: { val: () => persisted } };
    });

    const saved = await writeControllerOutputAssignment(
      db,
      "church-1",
      profile,
      "out_removed",
      false,
      [],
    );

    expect(saved).toMatchObject({
      id: "ctrl_disabled",
      enabled: false,
      outputIds: [],
      outputsConfigured: true,
      defaultSendOutputIds: [],
    });
    expect(persisted).toMatchObject({
      enabled: false,
      outputIds: null,
      outputsConfigured: true,
      defaultSendOutputIds: null,
    });
  });

  it("applies concurrent default selections to the latest profile and preserves unrelated fields", async () => {
    const profile = {
      ...getDefaultControllerProfiles()[0],
      id: "ctrl_lobby",
      type: "aux-presentation" as const,
      name: "Lobby",
      description: "Keep this description",
      outputIds: ["out_lobby", "out_stage"],
      outputsConfigured: true,
      defaultSendOutputIds: [],
    };
    let latest: unknown = {
      ...profile,
      name: "Renamed remotely",
      customField: "preserved",
    };
    runTransactionMock.mockImplementation(async (
      target: unknown,
      updater: (current: unknown) => unknown,
    ) => {
      const updated = updater(latest);
      if (updated !== undefined) latest = updated;
      return {
        committed: true,
        snapshot: { val: () => latest },
        target,
      };
    });
    const outputs: DisplayOutput[] = [
      { id: "out_lobby", type: "projector", name: "Lobby", order: 0, enabled: true },
      { id: "out_stage", type: "monitor", name: "Stage", order: 1, enabled: true },
    ];

    const results = await Promise.all([
      writeControllerDefaultSend(db, "church-1", profile, "out_lobby", true, outputs),
      writeControllerDefaultSend(db, "church-1", profile, "out_stage", true, outputs),
    ]);

    expect(runTransactionMock).toHaveBeenCalledTimes(2);
    expect(runTransactionMock.mock.calls[0][0]).toMatchObject({
      path: "churches/church-1/data/controllerProfiles/ctrl_lobby",
    });
    expect(latest).toMatchObject({
      name: "Renamed remotely",
      description: "Keep this description",
      customField: "preserved",
      defaultSendOutputIds: ["out_lobby", "out_stage"],
    });
    expect(results.every((result) => result?.defaultSendOutputIds.length === 2)).toBe(true);
  });

  it("does not restore a default after an assignment transaction removes that display", async () => {
    const profile = {
      ...getDefaultControllerProfiles()[0],
      id: "ctrl_lobby",
      type: "aux-presentation" as const,
      name: "Lobby",
      outputIds: ["out_lobby", "out_stage"],
      outputsConfigured: true,
      defaultSendOutputIds: ["out_lobby"],
    };
    let latest: unknown = profile;
    runTransactionMock.mockImplementation(async (
      target: unknown,
      updater: (current: unknown) => unknown,
    ) => {
      const updated = updater(latest);
      if (updated !== undefined) latest = updated;
      return {
        committed: true,
        snapshot: { val: () => latest },
        target,
      };
    });
    const outputs: DisplayOutput[] = [
      { id: "out_lobby", type: "projector", name: "Lobby", order: 0, enabled: true },
      { id: "out_stage", type: "monitor", name: "Stage", order: 1, enabled: true },
    ];

    const unassigned = await writeControllerOutputAssignment(
      db,
      "church-1",
      profile,
      "out_lobby",
      false,
      outputs,
    );
    const staleDefaultSave = await writeControllerDefaultSend(
      db,
      "church-1",
      profile,
      "out_lobby",
      true,
      outputs,
    );

    expect(unassigned?.outputIds).toEqual(["out_stage"]);
    expect(staleDefaultSave?.outputIds).toEqual(["out_stage"]);
    expect(staleDefaultSave?.defaultSendOutputIds).toEqual([]);
    expect(latest).toMatchObject({ outputIds: ["out_stage"] });
    expect((latest as { defaultSendOutputIds?: string[] }).defaultSendOutputIds).toBeNull();
  });

  it("does not recreate a custom controller deleted during an assignment retry", async () => {
    const profile = {
      ...getDefaultControllerProfiles()[0],
      id: "ctrl_lobby",
      type: "aux-presentation" as const,
      name: "Lobby",
      outputIds: ["out_lobby"],
      outputsConfigured: true,
      defaultSendOutputIds: [],
    };
    const outputs: DisplayOutput[] = [
      { id: "out_lobby", type: "projector", name: "Lobby", order: 0, enabled: true },
    ];
    let persistedProfile: unknown = profile;
    let initialProposal: unknown;
    runTransactionMock.mockImplementation(async (
      target: unknown,
      updater: (current: unknown) => unknown,
    ) => {
      initialProposal = updater(persistedProfile);
      persistedProfile = null;
      const retryProposal = updater(persistedProfile);
      if (retryProposal !== undefined) persistedProfile = retryProposal;
      return {
        committed: retryProposal !== undefined,
        snapshot: { val: () => persistedProfile },
        target,
      };
    });

    const saved = await writeControllerOutputAssignment(
      db,
      "church-1",
      profile,
      "out_lobby",
      false,
      outputs,
    );

    expect(getMock).toHaveBeenCalledTimes(1);
    expect(initialProposal).toBeDefined();
    expect(saved).toBeNull();
    expect(persistedProfile).toBeNull();
  });

  it("does not recreate a custom controller deleted during a default-send retry", async () => {
    const profile = {
      ...getDefaultControllerProfiles()[0],
      id: "ctrl_lobby",
      type: "aux-presentation" as const,
      name: "Lobby",
      outputIds: ["out_lobby"],
      outputsConfigured: true,
      defaultSendOutputIds: [],
    };
    const outputs: DisplayOutput[] = [
      { id: "out_lobby", type: "projector", name: "Lobby", order: 0, enabled: true },
    ];
    let persistedProfile: unknown = profile;
    let initialProposal: unknown;
    runTransactionMock.mockImplementation(async (
      target: unknown,
      updater: (current: unknown) => unknown,
    ) => {
      initialProposal = updater(persistedProfile);
      persistedProfile = null;
      const retryProposal = updater(persistedProfile);
      if (retryProposal !== undefined) persistedProfile = retryProposal;
      return {
        committed: retryProposal !== undefined,
        snapshot: { val: () => persistedProfile },
        target,
      };
    });

    const saved = await writeControllerDefaultSend(
      db,
      "church-1",
      profile,
      "out_lobby",
      true,
      outputs,
    );

    expect(getMock).toHaveBeenCalledTimes(1);
    expect(initialProposal).toBeDefined();
    expect(saved).toBeNull();
    expect(persistedProfile).toBeNull();
  });

  it("clears a newly selected default when assignment removal commits afterward", async () => {
    const profile = {
      ...getDefaultControllerProfiles()[0],
      id: "ctrl_lobby",
      type: "aux-presentation" as const,
      name: "Lobby",
      outputIds: ["out_lobby", "out_stage"],
      outputsConfigured: true,
      defaultSendOutputIds: [],
    };
    let latest: unknown = profile;
    runTransactionMock.mockImplementation(async (
      target: unknown,
      updater: (current: unknown) => unknown,
    ) => {
      const updated = updater(latest);
      if (updated !== undefined) latest = updated;
      return {
        committed: true,
        snapshot: { val: () => latest },
        target,
      };
    });
    const outputs: DisplayOutput[] = [
      { id: "out_lobby", type: "projector", name: "Lobby", order: 0, enabled: true },
      { id: "out_stage", type: "monitor", name: "Stage", order: 1, enabled: true },
    ];

    await writeControllerDefaultSend(
      db,
      "church-1",
      profile,
      "out_lobby",
      true,
      outputs,
    );
    const unassigned = await writeControllerOutputAssignment(
      db,
      "church-1",
      profile,
      "out_lobby",
      false,
      outputs,
    );

    expect(unassigned?.outputIds).toEqual(["out_stage"]);
    expect(unassigned?.defaultSendOutputIds).toEqual([]);
    expect(latest).toMatchObject({ outputIds: ["out_stage"] });
    expect((latest as { defaultSendOutputIds?: string[] }).defaultSendOutputIds).toBeNull();
  });

  it("aborts a transaction retry when its owner is no longer authorized", async () => {
    const profile = getDefaultControllerProfiles()[0];
    let canCommit = true;
    runTransactionMock.mockImplementation(async (
      target: unknown,
      updater: (current: unknown) => unknown,
    ) => {
      updater(profile);
      canCommit = false;
      const updated = updater(profile);
      return {
        committed: updated !== undefined,
        snapshot: { val: () => updated ?? profile },
        target,
      };
    });

    const saved = await writeControllerDefaultSend(
      db,
      "church-1",
      profile,
      "projector",
      true,
      [{ id: "projector", type: "projector", name: "Main", order: 0, enabled: true }],
      () => canCommit,
    );

    expect(saved).toBeNull();
    expect(runTransactionMock).toHaveBeenCalledTimes(1);
  });
});
