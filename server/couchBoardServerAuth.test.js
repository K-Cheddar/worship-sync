import assert from "node:assert/strict";
import test from "node:test";
import { buildBoardServerHeaders } from "./couchBoardServerAuth.js";

test("scoped board operations use only the server-only provisioner identity", () => {
  const headers = buildBoardServerHeaders({
    authMode: "scoped",
    legacyUser: "revoked-shared-user",
    legacyPassword: "revoked-shared-password",
    provisionerUser: "server-provisioner",
    provisionerPassword: "server-only-password",
  });

  assert.equal(
    headers.Authorization,
    `Basic ${Buffer.from("server-provisioner:server-only-password").toString("base64")}`,
  );
  assert.equal(headers.Authorization.includes("revoked-shared-user"), false);
  assert.throws(() => buildBoardServerHeaders({
    authMode: "scoped",
    legacyUser: "old-shared-user",
    legacyPassword: "old-shared-password",
  }), { code: "COUCHDB_BOARD_SERVER_CREDENTIALS_MISSING" });
});

test("legacy board operations retain the configured shared identity", () => {
  const headers = buildBoardServerHeaders({
    authMode: "legacy",
    legacyUser: "legacy-user",
    legacyPassword: "legacy-password",
    provisionerUser: "unused-provisioner",
    provisionerPassword: "unused-password",
  });

  assert.equal(headers.Authorization, `Basic ${Buffer.from("legacy-user:legacy-password").toString("base64")}`);
});
