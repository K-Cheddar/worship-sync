import { getLocalPouchAdapter, getLocalPouchOptions } from "./localPouchDatabase";

describe("local PouchDB platform selection", () => {
  it("uses IndexedDB for web and PWA builds", () => {
    expect(getLocalPouchAdapter(false)).toBe("idb");
    expect(getLocalPouchOptions(false)).toEqual({ adapter: "idb" });
  });

  it("uses the Cordova SQLite adapter with the iOS location setting on native", () => {
    expect(getLocalPouchAdapter(true)).toBe("cordova-sqlite");
    expect(getLocalPouchOptions(true)).toEqual({
      adapter: "cordova-sqlite",
      iosDatabaseLocation: "Library",
    });
    expect(getLocalPouchOptions(true)).not.toHaveProperty("location");
  });
});
