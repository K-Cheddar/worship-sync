import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { updateChurchMessagingConfiguration } from "./churchMessagingAdmin.js";

const emulatorAvailable = (process.env.WORSHIPSYNC_SERVER_TEST_MODE === "emulator" && Boolean(process.env.FIRESTORE_EMULATOR_HOST));

test("Firestore config revisions fence concurrent operator writes and reject duplicate sender ownership", { skip: !emulatorAvailable }, async () => {
  const projectId = "demo-worshipsync";
  const app = initializeApp({ projectId }, `church-messaging-admin-${randomUUID()}`);
  const db = getFirestore(app);
  const suffix = randomUUID().replace(/-/g, "").slice(0, 20);
  const churchId = `messaging_${suffix}`;
  const otherChurchId = `${churchId}_other`;
  const collection = db.collection("churchMessagingConfigs");
  try {
    await Promise.all([
      collection.doc(churchId).delete(),
      collection.doc(otherChurchId).delete(),
    ]);
    let transactionEntrants = 0;
    let releaseTransactions;
    const bothTransactionsReady = new Promise((resolve) => { releaseTransactions = resolve; });
    const coordinatedDb = {
      collection: (...args) => db.collection(...args),
      runTransaction: async (...args) => {
        transactionEntrants += 1;
        if (transactionEntrants === 2) releaseTransactions();
        await bothTransactionsReady;
        return db.runTransaction(...args);
      },
    };
    const writes = await Promise.allSettled([
      updateChurchMessagingConfiguration({
        db: coordinatedDb, churchId, expectedRevision: 0,
        changes: { twilioAccountSid: `AC${"a".repeat(32)}`, senderPhoneNumber: "+14155550991" },
        now: "2026-12-03T12:00:00.000Z",
      }),
      updateChurchMessagingConfiguration({
        db: coordinatedDb, churchId, expectedRevision: 0,
        changes: { twilioAccountSid: `AC${"a".repeat(32)}`, senderPhoneNumber: "+14155550992" },
        now: "2026-12-03T12:00:00.000Z",
      }),
    ]);
    assert.equal(transactionEntrants, 2, "both revision-zero transactions reach the barrier before either begins");
    assert.equal(writes.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(writes.filter((result) => result.status === "rejected" && result.reason.code === "messaging_configuration_revision_conflict").length, 1);
    const saved = (await collection.doc(churchId).get()).data();
    assert.equal(saved.revision, 1);
    assert.equal(saved.configRevision, 1);
    assert.equal(saved.providerVerification, null);
    assert.equal(saved.auditHistory.length, 1);
    assert.doesNotMatch(JSON.stringify(saved), /authToken|secret/i);

    const duplicateSender = "+14155550000";
    await collection.doc(otherChurchId).set({
      churchId: otherChurchId,
      provider: "twilio",
      twilioAccountSid: `AC${"b".repeat(32)}`,
      senderPhoneNumber: duplicateSender,
      registrationStatus: "pending",
      manualSmsEnabled: false,
      revision: 0,
      configRevision: 1,
      auditHistory: [],
    });
    await assert.rejects(updateChurchMessagingConfiguration({
      db, churchId, expectedRevision: 1,
      changes: { senderPhoneNumber: duplicateSender },
    }), /already assigned to another church/i);
  } finally {
    await Promise.all([
      collection.doc(churchId).delete(),
      collection.doc(otherChurchId).delete(),
    ]);
    await deleteApp(app);
  }
});
