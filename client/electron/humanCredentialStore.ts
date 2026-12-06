import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type HumanCredentialSecureStorage = {
  isEncryptionAvailable: () => boolean;
  encryptString: (value: string) => Buffer;
  decryptString: (value: Buffer) => string;
};

export class HumanCredentialStore {
  constructor(
    private readonly filePath: string,
    private readonly secureStorage: HumanCredentialSecureStorage,
  ) {}

  async get(): Promise<string> {
    let encrypted: Buffer;
    try {
      encrypted = await readFile(this.filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return "";
      throw error;
    }
    if (!this.secureStorage.isEncryptionAvailable()) {
      throw Object.assign(new Error("OS credential encryption is unavailable."), {
        code: "HUMAN_CREDENTIAL_STORAGE_UNAVAILABLE",
      });
    }
    const token = this.secureStorage.decryptString(encrypted).trim();
    return /^wsh_[A-Za-z0-9_-]{1,200}$/.test(token) ? token : "";
  }

  async set(value: string): Promise<void> {
    const token = String(value || "").trim();
    if (!token) return this.clear();
    if (!/^wsh_[A-Za-z0-9_-]{1,200}$/.test(token)) {
      throw Object.assign(new Error("Human credential is invalid."), {
        code: "INVALID_HUMAN_CREDENTIAL",
      });
    }
    if (!this.secureStorage.isEncryptionAvailable()) {
      throw Object.assign(new Error("OS credential encryption is unavailable."), {
        code: "HUMAN_CREDENTIAL_STORAGE_UNAVAILABLE",
      });
    }
    await mkdir(dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, this.secureStorage.encryptString(token), {
        mode: 0o600,
      });
      await rename(tempPath, this.filePath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  async clear(): Promise<void> {
    await rm(this.filePath, { force: true });
  }
}
