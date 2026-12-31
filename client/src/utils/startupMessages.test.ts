import { getLocalDatabaseFailureMessage } from "./startupMessages";

describe("local database startup messaging", () => {
  it.each(["open", "prepare", "verify"] as const)(
    "does not direct Capacitor users to browser storage when it cannot %s the local workspace",
    (operation) => {
      expect(getLocalDatabaseFailureMessage(operation, "capacitor"))
        .not.toContain("browser storage");
      expect(getLocalDatabaseFailureMessage(operation, "capacitor"))
        .toContain("Close and reopen the app");
    },
  );

  it("keeps browser recovery guidance for browser and PWA surfaces", () => {
    expect(getLocalDatabaseFailureMessage("open", "desktop-browser"))
      .toContain("Check that browser storage is available");
    expect(getLocalDatabaseFailureMessage("open", "mobile-browser"))
      .toContain("Check that browser storage is available");
    expect(getLocalDatabaseFailureMessage("open", "pwa"))
      .toContain("Check that browser storage is available");
  });

  it("gives Electron users desktop-app recovery guidance", () => {
    expect(getLocalDatabaseFailureMessage("verify", "electron"))
      .toContain("Close and reopen the desktop app");
    expect(getLocalDatabaseFailureMessage("verify", "electron"))
      .not.toContain("browser storage");
  });
});
