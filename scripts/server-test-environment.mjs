import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

const inheritedEnvironmentNames = [
  "PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE",
  "APPDATA", "LOCALAPPDATA", "JAVA_HOME", "CI",
];

/** Create the environment for ordinary server tests without inheriting credentials. */
export const createHermeticServerTestEnvironment = async (
  source = process.env,
) => {
  const env = Object.fromEntries(
    inheritedEnvironmentNames
      .filter((name) => source[name])
      .map((name) => [name, source[name]]),
  );
  const emulatorHost = source.FIRESTORE_EMULATOR_HOST || "";
  if (/^(127\.0\.0\.1|localhost|\[?::1\]?):\d+$/.test(emulatorHost)) {
    env.FIRESTORE_EMULATOR_HOST = emulatorHost;
  } else if (emulatorHost) {
    console.error("Ignoring non-loopback FIRESTORE_EMULATOR_HOST in hermetic server-test mode.");
  }

  let ownedTempDirectory;
  let cleanupPromise;
  try {
    ownedTempDirectory = await mkdtemp(path.join(tmpdir(), "worshipsync-server-tests-"));
    const dotenvPath = path.join(ownedTempDirectory, ".env");
    await writeFile(dotenvPath, "", { encoding: "utf8", flag: "wx" });
    Object.assign(env, {
      NODE_ENV: "test",
      DOTENV_CONFIG_PATH: dotenvPath,
      FIREBASE_PROJECT_ID: "demo-worshipsync",
      FIREBASE_CLIENT_EMAIL: "",
      FIREBASE_PRIVATE_KEY: "",
      FIREBASE_DATABASE_URL: "",
      WORSHIPSYNC_SERVER_TEST_SUPPORT: "1",
    });
  } catch (error) {
    if (ownedTempDirectory) {
      await rm(ownedTempDirectory, { recursive: true, force: true });
      ownedTempDirectory = undefined;
    }
    throw error;
  }

  return {
    env,
    cleanup: () => {
      if (!cleanupPromise) {
        const directoryToRemove = ownedTempDirectory;
        ownedTempDirectory = undefined;
        cleanupPromise = directoryToRemove
          ? rm(directoryToRemove, { recursive: true, force: true })
          : Promise.resolve();
      }
      return cleanupPromise;
    },
  };
};
