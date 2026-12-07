import path from "node:path";
import os from "node:os";

const TEST_PROJECT_ID = "demo-worshipsync";
const OFFLINE_FIRESTORE_GUARD = "127.0.0.1:1";
const ADC_SENTINEL = path.join(os.tmpdir(), "worshipsync-server-tests-no-adc.json");
const DISABLED_EXTERNAL_CREDENTIALS = [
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
  const env = { ...parentEnv };
  for (const key of Object.keys(env)) {
    if (/^(FIREBASE_|VITE_FIREBASE_)/.test(key) || [
      "GCLOUD_PROJECT", "GOOGLE_CLOUD_PROJECT", "GOOGLE_APPLICATION_CREDENTIALS",
      "CLOUDSDK_CONFIG", "FIREBASE_TOKEN", "FIREBASE_CLI_EXPERIMENTS",
    ].includes(key)) delete env[key];
  }
  env.WORSHIPSYNC_SERVER_TEST_MODE = mode;
  env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
  env.FIREBASE_PROJECT_ID = TEST_PROJECT_ID;
  env.FIREBASE_CLIENT_EMAIL = "";
  env.FIREBASE_PRIVATE_KEY = "";
  env.FIREBASE_DATABASE_URL = "";
  env.FIREBASE_CONFIG = JSON.stringify({ projectId: TEST_PROJECT_ID });
  env.GCLOUD_PROJECT = TEST_PROJECT_ID;
  env.GOOGLE_CLOUD_PROJECT = TEST_PROJECT_ID;
  // Prevent Google ADC discovery from reaching workstation or metadata credentials.
  env.GOOGLE_APPLICATION_CREDENTIALS = ADC_SENTINEL;
  env.FIREBASE_AUTH_EMULATOR_HOST = OFFLINE_FIRESTORE_GUARD;
  for (const key of DISABLED_EXTERNAL_CREDENTIALS) env[key] = "";
  env.AUTH_SESSION_SECRET = "offline-server-test-session-secret";
  env.AUTH_ASSIGNMENT_RESPONSE_TOKEN_SECRET = "offline-server-test-assignment-token-secret";
  env.AUTH_TEAM_INTAKE_RECIPIENT_TOKEN_SECRET = "offline-server-test-recipient-token-secret";
  env.AUTH_EXTERNAL_RESOURCE_TOKEN_SECRET = "offline-server-test-resource-token-secret";
  env.SCHEDULE_BULK_DISPATCH_ENABLED = "false";
  env.FIRESTORE_EMULATOR_HOST = mode === "emulator"
    ? parentEnv.FIRESTORE_EMULATOR_HOST
    : OFFLINE_FIRESTORE_GUARD;
  return env;
};
