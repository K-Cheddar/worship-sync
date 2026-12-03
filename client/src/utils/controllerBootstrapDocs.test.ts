import { loadItemListsDoc, loadOrCreatePreferencesBundle } from "./controllerBootstrapDocs";
import {
  MEDIA_ROUTE_FOLDERS_POUCH_ID,
  MONITOR_SETTINGS_POUCH_ID,
  PREFERENCES_POUCH_ID,
  QUICK_LINKS_POUCH_ID,
} from "../types";
import { preferencesClusterLoadFallback } from "../store/preferencesSlice";

const notFound = { status: 404, name: "not_found" };

describe("controllerBootstrapDocs", () => {
  it("keeps a missing outline registry read-only during startup", async () => {
    const db = { get: jest.fn().mockRejectedValue(notFound), put: jest.fn() } as unknown as PouchDB.Database;
    await expect(loadItemListsDoc(db)).resolves.toBeUndefined();
    await expect(loadOrCreatePreferencesBundle(db)).resolves.toBeUndefined();
    expect(db.put).not.toHaveBeenCalled();
  });

  it("reads existing offline documents without remote verification", async () => {
    const registry = { _id: "ItemLists", itemLists: [{ _id: "saved", name: "Saved" }] };
    const db = {
      get: jest.fn(async (id: string) => {
        if (id === "ItemLists") return registry;
        if (id === PREFERENCES_POUCH_ID) return { _id: id, preferences: preferencesClusterLoadFallback.preferences };
        throw notFound;
      }), put: jest.fn(),
    } as unknown as PouchDB.Database;
    await expect(loadItemListsDoc(db)).resolves.toBe(registry);
    await expect(loadOrCreatePreferencesBundle(db)).resolves.toMatchObject({ preferences: preferencesClusterLoadFallback.preferences });
    expect(db.put).not.toHaveBeenCalled();
  });

  it("does not create a registry or outline from a passive missing-document read", async () => {
    const docs = new Map<string, unknown>();
    const db = {
      get: jest.fn(async (id: string) => { if (docs.has(id)) return docs.get(id); throw notFound; }),
      put: jest.fn(async (doc: { _id: string }) => { docs.set(doc._id, doc); return { ok: true }; }),
    } as unknown as PouchDB.Database;
    await loadItemListsDoc(db);
    await loadItemListsDoc(db);
    expect(db.put).not.toHaveBeenCalled();
  });

  it("reads the winning revision without requesting historical conflict leaves", async () => {
    const winner = {
      _id: "ItemLists",
      _rev: "2-winner",
      _conflicts: ["2-losing"],
      itemLists: [],
    };
    const db = {
      get: jest.fn().mockResolvedValue(winner),
      put: jest.fn(),
    } as unknown as PouchDB.Database;
    await expect(loadItemListsDoc(db)).resolves.toBe(winner);
    expect(db.get).toHaveBeenCalledWith("ItemLists");
    expect(db.put).not.toHaveBeenCalled();
  });

  describe("loadOrCreatePreferencesBundle", () => {
    it("seeds preferences cluster when preferences doc is missing", async () => {
      const seededPrefs = {
        _id: PREFERENCES_POUCH_ID,
        _rev: "1-p",
        preferences: preferencesClusterLoadFallback.preferences,
        docType: "preferences",
      };
      const seededQl = {
        _id: QUICK_LINKS_POUCH_ID,
        _rev: "1-q",
        quickLinks: [],
        docType: "quickLinks",
      };
      const seededMon = {
        _id: MONITOR_SETTINGS_POUCH_ID,
        _rev: "1-m",
        monitorSettings: preferencesClusterLoadFallback.monitorSettings,
        docType: "monitorSettings",
      };

      let preferencesExists = false;
      const docs = new Map<string, unknown>();

      const get = jest.fn(async (id: string) => {
        if (id === PREFERENCES_POUCH_ID && !preferencesExists) {
          throw notFound;
        }
        if (docs.has(id)) return docs.get(id);
        throw notFound;
      });

      const put = jest.fn(async (doc: { _id: string }) => {
        if (doc._id === PREFERENCES_POUCH_ID) {
          preferencesExists = true;
          docs.set(PREFERENCES_POUCH_ID, {
            ...seededPrefs,
            ...doc,
            _rev: "1-p",
          });
        } else {
          docs.set(doc._id, {
            ...(doc._id === QUICK_LINKS_POUCH_ID
              ? seededQl
              : doc._id === MONITOR_SETTINGS_POUCH_ID
                ? seededMon
                : {}),
            ...doc,
            _rev: "1-x",
          });
        }
        return { ok: true };
      });

      const db = { get, put } as unknown as PouchDB.Database;

      const bundle = await loadOrCreatePreferencesBundle(db, () => true);
      expect(bundle?.preferences).toEqual(
        preferencesClusterLoadFallback.preferences,
      );
      expect(put).toHaveBeenCalledWith(
        expect.objectContaining({ _id: PREFERENCES_POUCH_ID }),
      );
      expect(put).toHaveBeenCalledWith(
        expect.objectContaining({ _id: QUICK_LINKS_POUCH_ID }),
      );
      expect(put).not.toHaveBeenCalledWith(
        expect.objectContaining({ _id: MEDIA_ROUTE_FOLDERS_POUCH_ID }),
      );
    });

    it("does not write when preferences read fails for a non-404 reason", async () => {
      const readError = { status: 500, message: "unavailable" };
      const db = {
        get: jest.fn().mockRejectedValue(readError),
        put: jest.fn(),
      } as unknown as PouchDB.Database;

      await expect(loadOrCreatePreferencesBundle(db, () => true)).rejects.toBe(readError);
      expect(db.put).not.toHaveBeenCalled();
    });
  });
});
