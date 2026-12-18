import assert from "node:assert/strict";
import test from "node:test";
import { summarizePendingAdminInvites } from "./pendingAdminInviteAudit.js";
import { isLoopbackFirestoreEmulatorHost } from "../scripts/audit-pending-admin-invites.js";

test("pending admin audit flags unknown intent without classifying the invite as accidental", () => {
  const [row] = summarizePendingAdminInvites([{
    churchId: "church-1",
    inviteId: "invite-1",
    role: "admin",
    status: "pending",
    createdAt: "2026-11-01T12:00:00.000Z",
    expiresAt: "2026-12-01T12:00:00.000Z",
    createdByUid: "user-1",
    email: "private@example.com",
    tokenHash: "secret-hash",
  }]);

  assert.equal(row.roleSelectionEvidence, "unknown");
  assert.equal(row.reviewRequired, true);
  assert.match(row.reviewReason, /not recorded/i);
  assert.equal(Object.hasOwn(row, "email"), false);
  assert.equal(Object.hasOwn(row, "tokenHash"), false);
  assert.equal(JSON.stringify(row).includes("private@example.com"), false);
  assert.equal(JSON.stringify(row).includes("secret-hash"), false);
});

test("audit preserves explicit evidence and excludes non-pending or non-admin invites", () => {
  const rows = summarizePendingAdminInvites([
    { churchId: "church-2", inviteId: "b", role: "admin", status: "pending", roleSelectionEvidence: "explicit" },
    { churchId: "church-1", inviteId: "c", role: "admin", status: "accepted" },
    { churchId: "church-1", inviteId: "d", role: "member", status: "pending" },
  ]);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].roleSelectionEvidence, "explicit");
  assert.match(rows[0].reviewReason, /still required/i);
  assert.equal(rows[0].inviteId, "b");
});

test("read-only audit refuses cloud and non-loopback Firestore endpoints", () => {
  assert.equal(isLoopbackFirestoreEmulatorHost("localhost:8080"), true);
  assert.equal(isLoopbackFirestoreEmulatorHost("127.0.0.1:8080"), true);
  assert.equal(isLoopbackFirestoreEmulatorHost("[::1]:8080"), true);
  assert.equal(isLoopbackFirestoreEmulatorHost("firestore.googleapis.com:443"), false);
  assert.equal(isLoopbackFirestoreEmulatorHost("0.0.0.0:8080"), false);
  assert.equal(isLoopbackFirestoreEmulatorHost(undefined), false);
});
