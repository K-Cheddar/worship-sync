import path from "node:path";
import { fileURLToPath } from "node:url";
import { summarizePendingAdminInvites } from "../server/pendingAdminInviteAudit.js";

export const isLoopbackFirestoreEmulatorHost = (value) => {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const hostname = new URL(`http://${value.trim()}`).hostname
      .replace(/^\[/, "")
      .replace(/\]$/, "")
      .toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  } catch {
    return false;
  }
};

export const runPendingAdminInviteAudit = async ({
  emulatorHost = process.env.FIRESTORE_EMULATOR_HOST,
  projectId = process.env.GCLOUD_PROJECT || "worshipsync-invite-audit",
} = {}) => {
  if (!isLoopbackFirestoreEmulatorHost(emulatorHost)) {
    throw new Error(
      "Refusing to read invitations unless FIRESTORE_EMULATOR_HOST points to a loopback address.",
    );
  }
  process.env.FIRESTORE_EMULATOR_HOST = emulatorHost;
  const [{ initializeApp, getApps }, { getFirestore }] = await Promise.all([
    import("firebase-admin/app"),
    import("firebase-admin/firestore"),
  ]);
  const app = getApps().find((candidate) => candidate.name === "invite-audit") ||
    initializeApp({ projectId }, "invite-audit");
  const snapshot = await getFirestore(app)
    .collection("invites")
    .where("role", "==", "admin")
    .get();
  const rows = summarizePendingAdminInvites(
    snapshot.docs.map((document) => ({ inviteId: document.id, ...document.data() })),
  );
  return rows;
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const rows = await runPendingAdminInviteAudit();
    process.stdout.write(`${JSON.stringify({ count: rows.length, invitations: rows }, null, 2)}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Invitation audit failed.");
    process.exitCode = 1;
  }
}
