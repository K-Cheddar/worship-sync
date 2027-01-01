import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

const TEST_PROJECT_ID = "demo-worshipsync";
const OFFLINE_FIRESTORE_GUARD = "127.0.0.1:1";
const ADC_SENTINEL = path.join(os.tmpdir(), "worshipsync-server-tests-no-adc.json");
const inheritedEnvironmentNames = [
  "PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE",
  "APPDATA", "LOCALAPPDATA", "JAVA_HOME", "CI",
];
const disabledExternalCredentials = [
  "AUTH_SESSION_SECRET", "AUTH_ASSIGNMENT_RESPONSE_TOKEN_SECRET", "AUTH_TEAM_INTAKE_RECIPIENT_TOKEN_SECRET",
  "AUTH_EXTERNAL_RESOURCE_TOKEN_SECRET", "AUTH_INVITE_TOKEN_ENCRYPTION_KEY", "AUTH_REPLACEMENT_INVITATION_TOKEN_SECRET",
  "RESEND_API_KEY", "RESEND_WEBHOOK_SECRET", "RESEND_FROM_EMAIL", "RESEND_FROM_NAME",
  "RESEND_SERVICE_PLAN_FROM_EMAIL", "RESEND_SERVICE_PLAN_FROM_NAME",
  "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_MESSAGING_SERVICE_SID", "TWILIO_STATUS_CALLBACK_URL",
  "AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "GITHUB_TOKEN",
  "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET", "MUX_TOKEN_ID", "MUX_TOKEN_SECRET",
  "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET", "R2_RESOURCES_BUCKET",
  "RESTREAM_CLIENT_ID", "RESTREAM_CLIENT_SECRET", "YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET",
  "YOUTUBE_API_KEY", "GENIUS_ACCESS_TOKEN", "CANVA_CLIENT_ID", "CANVA_CLIENT_SECRET",
  "PLANNING_CENTER_CLIENT_ID", "PLANNING_CENTER_CLIENT_SECRET", "PLANNING_CENTER_TOKEN_ENCRYPTION_KEY",
  "CANVA_TOKEN_ENCRYPTION_KEY", "COUCHDB_USER", "COUCHDB_PASSWORD", "COUCHDB_HOST",
];

const isLoopbackHost = (host = "") => {
  try {
    const parsed = new URL(`http://${host}`);
    return ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname) &&
      /^\d+$/.test(parsed.port) && Number(parsed.port) > 0 && Number(parsed.port) <= 65535;
  } catch {
    return false;
  }
};

const projectFromConfig = (raw) => {
  try {
    return JSON.parse(raw || "{}").projectId || "";
  } catch {
    return "";
  }
};

export const resolveServerTestMode = (args = [], parentEnv = {}) => {
  const unknown = args.filter((arg) => arg !== "--emulator");
  if (unknown.length) return { ok: false, error: `Unknown server test runner argument: ${unknown[0]}` };
  const mode = args.includes("--emulator") ? "emulator" : "offline";
  if (mode === "emulator") {
    const host = parentEnv.FIRESTORE_EMULATOR_HOST || "";
    const projectId = parentEnv.GCLOUD_PROJECT || parentEnv.GOOGLE_CLOUD_PROJECT ||
      parentEnv.FIREBASE_PROJECT_ID || projectFromConfig(parentEnv.FIREBASE_CONFIG);
    if (!isLoopbackHost(host)) {
      return { ok: false, error: "Firestore emulator tests require FIRESTORE_EMULATOR_HOST to point to a local loopback host." };
    }
    if (projectId !== TEST_PROJECT_ID) {
      return { ok: false, error: `Firestore emulator tests require the isolated ${TEST_PROJECT_ID} project.` };
    }
  }
  return { ok: true, mode };
};

export const buildServerTestEnvironment = (parentEnv = {}, mode = "offline") => {
  if (mode !== "offline" && mode !== "emulator") throw new Error("Unknown server test mode.");
  if (mode === "emulator" && !isLoopbackHost(parentEnv.FIRESTORE_EMULATOR_HOST || "")) {
    throw new Error("Firestore emulator tests require FIRESTORE_EMULATOR_HOST to point to a local loopback host.");
  }
  const env = Object.fromEntries(
    inheritedEnvironmentNames
      .filter((name) => parentEnv[name])
      .map((name) => [name, parentEnv[name]]),
  );
  Object.assign(env, {
    NODE_ENV: "test",
    WORSHIPSYNC_SERVER_TEST_MODE: mode,
    WORSHIPSYNC_SERVER_TEST_SUPPORT: "1",
    FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
    FIREBASE_CLIENT_EMAIL: "",
    FIREBASE_PRIVATE_KEY: "",
    FIREBASE_DATABASE_URL: "",
    FIREBASE_CONFIG: JSON.stringify({ projectId: TEST_PROJECT_ID }),
    GCLOUD_PROJECT: TEST_PROJECT_ID,
    GOOGLE_CLOUD_PROJECT: TEST_PROJECT_ID,
    GOOGLE_APPLICATION_CREDENTIALS: ADC_SENTINEL,
    FIREBASE_AUTH_EMULATOR_HOST: OFFLINE_FIRESTORE_GUARD,
    FIRESTORE_EMULATOR_HOST: mode === "emulator"
      ? parentEnv.FIRESTORE_EMULATOR_HOST
      : OFFLINE_FIRESTORE_GUARD,
    AUTH_SESSION_SECRET: "offline-server-test-session-secret",
    AUTH_ASSIGNMENT_RESPONSE_TOKEN_SECRET: "offline-server-test-assignment-token-secret",
    AUTH_TEAM_INTAKE_RECIPIENT_TOKEN_SECRET: "offline-server-test-recipient-token-secret",
    AUTH_EXTERNAL_RESOURCE_TOKEN_SECRET: "offline-server-test-resource-token-secret",
    SCHEDULE_BULK_DISPATCH_ENABLED: "false",
  });
  for (const key of disabledExternalCredentials) env[key] = "";
  return env;
};

/** Create a sanitized test process environment with an owned, empty dotenv file. */
export const createHermeticServerTestEnvironment = async (
  source = process.env,
  mode = "offline",
) => {
  let ownedTempDirectory;
  let cleanupPromise;
  try {
    ownedTempDirectory = await mkdtemp(path.join(os.tmpdir(), "worshipsync-server-tests-"));
    const dotenvPath = path.join(ownedTempDirectory, ".env");
    await writeFile(dotenvPath, "", { encoding: "utf8", flag: "wx" });
    const env = buildServerTestEnvironment(source, mode);
    env.DOTENV_CONFIG_PATH = dotenvPath;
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
  } catch (error) {
    if (ownedTempDirectory) await rm(ownedTempDirectory, { recursive: true, force: true });
    throw error;
  }
};
