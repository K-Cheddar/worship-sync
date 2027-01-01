import {
  getHomeShortcutPreferenceKey,
  acknowledgeHomeFeatureHint,
  hasAcknowledgedHomeFeatureHint,
  readHomeShortcutPreference,
  readHomeNavigationPreference,
  writeHomeShortcutPreference,
  writeHomeNavigationPreference,
  writeHomePreferences,
} from "./homeShortcutPreference";
import { mergeShortcutSelectionPreservingHidden, moveHomeShortcut } from "./homeShortcutPreferences";

const createStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
};

describe("Home shortcut preferences", () => {
  const human = {
    loginState: "success",
    sessionKind: "human",
    churchId: "church-1",
    userId: "user-1",
    hostId: "host-1",
  };

  it("isolates account, church, workstation, and guest owners", () => {
    const humanKey = getHomeShortcutPreferenceKey(human);
    expect(humanKey).not.toBe(getHomeShortcutPreferenceKey({ ...human, userId: "user-2" }));
    expect(humanKey).not.toBe(getHomeShortcutPreferenceKey({ ...human, churchId: "church-2" }));
    expect(humanKey).not.toBe(getHomeShortcutPreferenceKey({ ...human, sessionKind: "workstation" }));
    expect(getHomeShortcutPreferenceKey({ loginState: "guest", sessionKind: null, churchId: "demo" }))
      .not.toBe(humanKey);
    expect(getHomeShortcutPreferenceKey({ loginState: "success", sessionKind: "workstation", churchId: "church-1", hostId: "host-1" }))
      .not.toBe(humanKey);
  });

  it("keeps feature-hint acknowledgements with the account across churches", () => {
    const storage = createStorage();
    const featureId = "home-customization-v1";
    expect(hasAcknowledgedHomeFeatureHint(human, featureId, storage)).toBe(false);
    expect(acknowledgeHomeFeatureHint(human, featureId, storage)).toBe(true);
    expect(hasAcknowledgedHomeFeatureHint(human, featureId, storage)).toBe(true);
    expect(hasAcknowledgedHomeFeatureHint({ ...human, churchId: "church-2" }, featureId, storage)).toBe(true);
    expect(hasAcknowledgedHomeFeatureHint({ ...human, userId: "user-2" }, featureId, storage)).toBe(false);
    expect(acknowledgeHomeFeatureHint(human, "invalid-id", storage)).toBe(false);
  });

  it("distinguishes an intentionally empty selection from an uninitialized one", () => {
    const storage = createStorage();
    expect(readHomeShortcutPreference(human, storage)).toEqual({ initialized: false, selectedIds: [] });
    expect(writeHomeShortcutPreference(human, [], storage)).toBe(true);
    expect(readHomeShortcutPreference(human, storage)).toEqual({ initialized: true, selectedIds: [] });
  });

  it("migrates existing Quick access records without initializing bottom navigation", () => {
    const storage = createStorage();
    const key = getHomeShortcutPreferenceKey(human)!;
    storage.setItem(key, JSON.stringify({ version: 1, selectedIds: ["resources", "my-schedule"] }));
    expect(readHomeShortcutPreference(human, storage)).toEqual({ initialized: true, selectedIds: ["resources", "my-schedule"] });
    expect(readHomeNavigationPreference(human, storage)).toEqual({ initialized: false, selectedIds: [] });
    expect(writeHomeNavigationPreference(human, [], storage)).toBe(true);
    expect(readHomeShortcutPreference(human, storage).selectedIds).toEqual(["resources", "my-schedule"]);
    expect(readHomeNavigationPreference(human, storage)).toEqual({ initialized: true, selectedIds: [] });
  });

  it("stores independent, ordered navigation and Quick access selections", () => {
    const storage = createStorage();
    expect(writeHomePreferences(human, ["resources", "my-teams"], ["controller:overlay", "my-schedule"], storage)).toBe(true);
    expect(readHomeShortcutPreference(human, storage).selectedIds).toEqual(["resources", "my-teams"]);
    expect(readHomeNavigationPreference(human, storage).selectedIds).toEqual(["controller:overlay", "my-schedule"]);
  });

  it("preserves saved IDs for the split Teams, Services, and Scheduling destinations", () => {
    const storage = createStorage();
    const key = getHomeShortcutPreferenceKey(human)!;
    storage.setItem(key, JSON.stringify({
      version: 2,
      selectedIds: ["teams-and-services", "service-plans", "manage-schedules", "my-teams", "my-schedule"],
      navigationIds: ["teams-and-services", "service-plans", "manage-schedules"],
    }));

    expect(readHomeShortcutPreference(human, storage)).toEqual({
      initialized: true,
      selectedIds: ["teams-and-services", "service-plans", "manage-schedules", "my-teams", "my-schedule"],
    });
    expect(readHomeNavigationPreference(human, storage)).toEqual({
      initialized: true,
      selectedIds: ["teams-and-services", "service-plans", "manage-schedules"],
    });
  });

  it("keeps stable unknown entries for later when a shortcut is unavailable", () => {
    const storage = createStorage();
    writeHomeShortcutPreference(human, ["controller:custom-stage", "resources"], storage);
    expect(readHomeShortcutPreference(human, storage).selectedIds)
      .toEqual(["controller:custom-stage", "resources"]);
  });

  it("sanitizes corrupt, duplicated, oversized, and obsolete preference data", () => {
    const storage = createStorage();
    const key = getHomeShortcutPreferenceKey(human)!;
    storage.setItem(key, JSON.stringify({
      version: 1,
      selectedIds: ["service-workspace", "service-workspace", "bad value", ...Array.from({ length: 12 }, (_, index) => `tool-${index}`)],
    }));
    const result = readHomeShortcutPreference(human, storage);
    expect(result.initialized).toBe(true);
    expect(result.selectedIds[0]).toBe("service-workspace");
    expect(result.selectedIds).toHaveLength(8);
    storage.setItem(key, JSON.stringify({ version: 99, selectedIds: [] }));
    expect(readHomeShortcutPreference(human, storage)).toEqual({ initialized: false, selectedIds: [] });
  });

  it("reorders selections and preserves hidden IDs while changing visible choices", () => {
    expect(moveHomeShortcut(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
    expect(mergeShortcutSelectionPreservingHidden(
      ["controller:hidden", "service-workspace", "resources"],
      ["resources", "my-teams"],
      new Set(["service-workspace", "resources", "my-teams"]),
    )).toEqual(["controller:hidden", "resources", "my-teams"]);
    expect(mergeShortcutSelectionPreservingHidden(
      ["controller:hidden", "service-workspace", "resources"],
      ["service-workspace", "resources"],
      new Set(["service-workspace", "resources", "my-teams"]),
      false,
    )).toEqual(["service-workspace", "resources"]);
  });
});
