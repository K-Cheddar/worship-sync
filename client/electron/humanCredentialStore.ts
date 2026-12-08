import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { HumanCredentialSnapshot, HumanCredentialWriteResult } from "../src/types/humanCredentialStorage";

export type HumanCredentialSecureStorage = {
  isEncryptionAvailable: () => boolean;
  encryptString: (value: string) => Buffer;
  decryptString: (value: Buffer) => string;
};

const credentialStorageError = (message: string) => Object.assign(new Error(message), {
  code: "HUMAN_CREDENTIAL_STORAGE_UNAVAILABLE",
});
export class HumanCredentialStore {
  private operationQueue: Promise<unknown> = Promise.resolve();
  private revision = 0;

  constructor(
    private readonly filePath: string,
    private readonly secureStorage: HumanCredentialSecureStorage,
  ) {}

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operationQueue.then(operation, operation);
    this.operationQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  get(): Promise<HumanCredentialSnapshot> {
    return this.enqueue(async () => {
      let encrypted: Buffer;
      try {
        encrypted = await readFile(this.filePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
          return { revision: this.revision, result: { status: "unavailable", reason: "filesystem" } };
        }
        try {
          const parent = await stat(dirname(this.filePath));
          return {
            revision: this.revision,
            result: parent.isDirectory()
              ? { status: "missing" }
              : { status: "unavailable", reason: "filesystem" },
          };
        } catch (parentError) {
          return {
            revision: this.revision,
            result: (parentError as NodeJS.ErrnoException)?.code === "ENOENT"
              ? { status: "missing" }
              : { status: "unavailable", reason: "filesystem" },
          };
        }
      }
      if (!this.secureStorage.isEncryptionAvailable()) {
        return { revision: this.revision, result: { status: "unavailable", reason: "encryption" } };
      }
      let token: string;
      try {
        token = this.secureStorage.decryptString(encrypted).trim();
      } catch {
        if (!this.secureStorage.isEncryptionAvailable()) {
          return { revision: this.revision, result: { status: "unavailable", reason: "encryption" } };
        }
        return { revision: this.revision, result: { status: "invalid" } };
      }
      return {
        revision: this.revision,
        result: /^wsh_[A-Za-z0-9_-]{1,200}$/.test(token)
          ? { status: "present", credential: token }
          : { status: "invalid" },
      };
    });
  }

  set(value: string, expectedRevision: number): Promise<HumanCredentialWriteResult> {
    const token = String(value || "").trim();
    if (!/^wsh_[A-Za-z0-9_-]{1,200}$/.test(token)) {
      return Promise.reject(Object.assign(new Error("Human credential is invalid."), {
        code: "INVALID_HUMAN_CREDENTIAL",
      }));
    }
    return this.enqueue(async () => {
      if (expectedRevision !== this.revision) {
        return { status: "stale", revision: this.revision } satisfies HumanCredentialWriteResult;
      }
      if (!this.secureStorage.isEncryptionAvailable()) {
        throw credentialStorageError("OS credential encryption is unavailable.");
      }
      try {
        await mkdir(dirname(this.filePath), { recursive: true });
      } catch {
        throw credentialStorageError("Secure human credential storage could not prepare its directory.");
      }
      const tempPath = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        let encrypted: Buffer;
        try {
          encrypted = this.secureStorage.encryptString(token);
        } catch {
          throw credentialStorageError("OS credential encryption failed.");
        }
        await writeFile(tempPath, encrypted, { mode: 0o600 });
        await rename(tempPath, this.filePath);
      } catch (error) {
        await rm(tempPath, { force: true }).catch(() => {});
        if ((error as NodeJS.ErrnoException)?.code !== "HUMAN_CREDENTIAL_STORAGE_UNAVAILABLE") {
          throw credentialStorageError("Secure human credential storage could not write the credential.");
        }
        throw error;
      }
      this.revision += 1;
      return { status: "saved", revision: this.revision } satisfies HumanCredentialWriteResult;
    });
  }

  clear(): Promise<number> {
    return this.enqueue(async () => {
      await rm(this.filePath, { force: true });
      this.revision += 1;
      return this.revision;
    });
  }
}
