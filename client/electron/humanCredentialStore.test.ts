import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HumanCredentialStore } from "./humanCredentialStore";

const createSecureStorage = (available = true) => ({
  isEncryptionAvailable: () => available,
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
    await first.set("wsh_secretToken_123");
    const reopened = new HumanCredentialStore(path, createSecureStorage());
    expect(await reopened.get()).toBe("wsh_secretToken_123");

    const { readFile } = await import("node:fs/promises");
    expect((await readFile(path)).toString("utf8")).not.toContain("wsh_secretToken_123");
  });

  it("clears the encrypted credential and rejects storage without OS encryption", async () => {
    const path = join(root, "credential.bin");
    const store = new HumanCredentialStore(path, createSecureStorage());
    await store.set("wsh_secretToken_123");
    await store.clear();
    expect(await store.get()).toBe("");

    const unavailable = new HumanCredentialStore(path, createSecureStorage(false));
    await expect(unavailable.set("wsh_secretToken_123")).rejects.toMatchObject({
      code: "HUMAN_CREDENTIAL_STORAGE_UNAVAILABLE",
    });
  });
});
