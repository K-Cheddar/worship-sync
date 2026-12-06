import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HumanCredentialStore } from "./humanCredentialStore";

const createSecureStorage = (available = { value: true }) => ({
  isEncryptionAvailable: () => available.value,
  encryptString: (value: string) => Buffer.from(`test:${Buffer.from(value).toString("base64")}`),
  decryptString: (value: Buffer) => Buffer.from(value.toString("utf8").slice("test:".length), "base64").toString("utf8"),
});

describe("HumanCredentialStore", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "worshipsync-human-credential-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("persists only encrypted data and restores it after store recreation", async () => {
    const path = join(root, "credential.bin");
    const first = new HumanCredentialStore(path, createSecureStorage());
    const initial = await first.get();
    const write = await first.set("wsh_secretToken_123", initial.revision);
    expect(write.status).toBe("saved");
    const reopened = new HumanCredentialStore(path, createSecureStorage());
    expect(await reopened.get()).toMatchObject({
      result: { status: "present", credential: "wsh_secretToken_123" },
    });

    const { readFile } = await import("node:fs/promises");
    expect((await readFile(path)).toString("utf8")).not.toContain("wsh_secretToken_123");
  });

  it("clears the encrypted credential and rejects storage without OS encryption", async () => {
    const path = join(root, "credential.bin");
    const store = new HumanCredentialStore(path, createSecureStorage());
    await store.set("wsh_secretToken_123", 0);
    await store.clear();
    expect(await store.get()).toMatchObject({ result: { status: "missing" } });

    const unavailable = new HumanCredentialStore(path, createSecureStorage({ value: false }));
    await expect(unavailable.set("wsh_secretToken_123", 0)).rejects.toMatchObject({
      code: "HUMAN_CREDENTIAL_STORAGE_UNAVAILABLE",
    });
  });

  it("retries an encryption-unavailable read after the OS store recovers", async () => {
    const path = join(root, "credential.bin");
    const availability = { value: true };
    const store = new HumanCredentialStore(path, createSecureStorage(availability));
    await store.set("wsh_recoverable_token", 0);
    availability.value = false;
    expect(await store.get()).toMatchObject({
      result: { status: "unavailable", reason: "encryption" },
    });
    availability.value = true;
    expect(await store.get()).toMatchObject({
      result: { status: "present", credential: "wsh_recoverable_token" },
    });
  });

  it("distinguishes a temporary filesystem read failure from a missing credential", async () => {
    const blockedParent = join(root, "blocked-parent");
    await writeFile(blockedParent, "temporary obstruction");
    const store = new HumanCredentialStore(join(blockedParent, "credential.bin"), createSecureStorage());
    expect(await store.get()).toMatchObject({
      result: { status: "unavailable", reason: "filesystem" },
    });

    await rm(blockedParent);
    await mkdir(blockedParent);
    await store.set("wsh_filesystem_recovered", 0);
    expect(await store.get()).toMatchObject({
      result: { status: "present", credential: "wsh_filesystem_recovered" },
    });
  });

  it("marks malformed encrypted data invalid rather than temporarily unavailable", async () => {
    const path = join(root, "credential.bin");
    await writeFile(path, "corrupt encrypted bytes");
    const store = new HumanCredentialStore(path, createSecureStorage());
    expect(await store.get()).toMatchObject({ result: { status: "invalid" } });
  });

  it("serializes cross-window writes and fences an older write after logout", async () => {
    const store = new HumanCredentialStore(join(root, "credential.bin"), createSecureStorage());
    const [first, competing] = await Promise.all([
      store.set("wsh_window_a_token", 0),
      store.set("wsh_window_b_token", 0),
    ]);
    expect([first.status, competing.status].sort()).toEqual(["saved", "stale"]);
    expect((await store.get()).result.status).toBe("present");

    const logoutRevision = await store.clear();
    const staleAfterLogout = await store.set("wsh_pending_old_token", logoutRevision - 1);
    expect(staleAfterLogout).toEqual({ status: "stale", revision: logoutRevision });
    expect(await store.get()).toMatchObject({
      result: { status: "missing" },
      revision: logoutRevision,
    });
  });

  it("reports secure write failures without storing plaintext", async () => {
    const secureStorage = {
      ...createSecureStorage(),
      encryptString: () => { throw new Error("safeStorage failed"); },
    };
    const store = new HumanCredentialStore(join(root, "credential.bin"), secureStorage);
    await expect(store.set("wsh_secretToken_123", 0)).rejects.toMatchObject({
      code: "HUMAN_CREDENTIAL_STORAGE_UNAVAILABLE",
    });
    expect(await store.get()).toMatchObject({ result: { status: "missing" } });

    const blockedParent = join(root, "blocked-parent");
    await writeFile(blockedParent, "temporary obstruction");
    const filesystemStore = new HumanCredentialStore(join(blockedParent, "credential.bin"), createSecureStorage());
    await expect(filesystemStore.set("wsh_filesystem_write_failure", 0)).rejects.toMatchObject({
      code: "HUMAN_CREDENTIAL_STORAGE_UNAVAILABLE",
    });
  });
});
