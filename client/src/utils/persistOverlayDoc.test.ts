import { persistExistingOverlayDoc } from "./persistOverlayDoc";

describe("persistExistingOverlayDoc", () => {
  it("does not write unchanged content or copy stale audit fields", async () => {
    const current = { _id: "overlay-1", _rev: "2-current", id: "1", name: "Same", updatedAt: "new", updatedBy: "other" };
    const get = jest.fn().mockResolvedValue(current);
    const put = jest.fn();
    const result = await persistExistingOverlayDoc({ get, put }, {
      id: "1", name: "Same", updatedAt: "old", updatedBy: "old actor",
    } as any);
    expect(result).toEqual(current);
    expect(put).not.toHaveBeenCalled();
  });

  it("does not write if the originating session retires during the read", async () => {
    let active = true;
    const get = jest.fn(async () => {
      active = false;
      return { _id: "overlay-X", _rev: "1-current", id: "X", name: "Original" };
    });
    const put = jest.fn();
    await expect(persistExistingOverlayDoc({ get, put }, { id: "X", name: "Pending" }, () => active))
      .rejects.toThrow("Overlay save is no longer active.");
    expect(put).not.toHaveBeenCalled();
  });
  it("retries after a Pouch conflict and returns the persisted doc", async () => {
    const get = jest
      .fn()
      .mockResolvedValueOnce({
        _id: "overlay-1",
        _rev: "1-a",
        id: "1",
        type: "participant",
        name: "Old",
        event: "Welcome",
      })
      .mockResolvedValueOnce({
        _id: "overlay-1",
        _rev: "2-b",
        id: "1",
        type: "participant",
        name: "Older",
        event: "Welcome",
      });
    const put = jest
      .fn()
      .mockRejectedValueOnce({ status: 409 })
      .mockResolvedValueOnce({ ok: true, rev: "3-c" });

    const persisted = await persistExistingOverlayDoc(
      { get, put },
      {
        id: "1",
        type: "participant",
        name: "New Name",
        event: "Welcome",
      },
    );

    expect(get).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenCalledTimes(2);
    expect(persisted._rev).toBe("3-c");
    expect(persisted.name).toBe("New Name");
  });

  it("ignores stale revision fields from the caller payload", async () => {
    const get = jest.fn().mockResolvedValue({
      _id: "overlay-1",
      _rev: "7-current",
      id: "1",
      type: "participant",
      name: "Old",
      event: "Welcome",
      docType: "overlay",
    });
    const put = jest.fn().mockResolvedValue({ ok: true, rev: "8-next" });

    const persisted = await persistExistingOverlayDoc(
      { get, put },
      {
        _id: "overlay-1",
        _rev: "2-stale",
        id: "1",
        type: "participant",
        name: "New Name",
        event: "Welcome",
      } as any,
    );

    expect(put).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "overlay-1",
        _rev: "7-current",
        name: "New Name",
        docType: "overlay",
      }),
    );
    expect(persisted._rev).toBe("8-next");
    expect(persisted.name).toBe("New Name");
  });
});
