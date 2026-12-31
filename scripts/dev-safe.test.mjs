import assert from "node:assert/strict";
import test from "node:test";
import { getSafeDevelopmentEnvironment } from "./dev-safe.mjs";

test("safe development mode disables delivery and background dispatch while matching CouchDB modes", () => {
  const inherited = {
    COUCHDB_AUTH_MODE: "scoped",
    VITE_COUCHDB_HOST: "https://couch.example.test",
    WORSHIPSYNC_DISABLE_EXTERNAL_DELIVERY: "false",
    WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS: "false",
    WORSHIPSYNC_ANDROID_NETWORKING: "false",
    SCHEDULE_BULK_DISPATCH_ENABLED: "true",
  };
  const safe = getSafeDevelopmentEnvironment(inherited);
  assert.equal(safe.WORSHIPSYNC_DISABLE_EXTERNAL_DELIVERY, "true");
  assert.equal(safe.WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS, "true");
  assert.equal(safe.SCHEDULE_BULK_DISPATCH_ENABLED, "false");
  assert.equal(safe.WORSHIPSYNC_ANDROID_NETWORKING, "false");
  assert.equal(safe.COUCHDB_AUTH_MODE, "scoped");
  assert.equal(safe.VITE_COUCHDB_AUTH_MODE, "scoped");
  assert.equal(safe.VITE_COUCHDB_HOST, inherited.VITE_COUCHDB_HOST);
  assert.equal(inherited.SCHEDULE_BULK_DISPATCH_ENABLED, "true", "the parent environment is not mutated");
});

test("safe development defaults both server and client to explicit legacy compatibility mode", () => {
  const safe = getSafeDevelopmentEnvironment({});
  assert.equal(safe.COUCHDB_AUTH_MODE, "legacy");
  assert.equal(safe.VITE_COUCHDB_AUTH_MODE, "legacy");
  assert.equal(safe.WORSHIPSYNC_DISABLE_EXTERNAL_DELIVERY, "true");
  assert.equal(safe.WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS, "true");
});

test("safe development preserves an explicit client/server mismatch for runtime detection", () => {
  const safe = getSafeDevelopmentEnvironment({
    COUCHDB_AUTH_MODE: "legacy",
    VITE_COUCHDB_AUTH_MODE: "scoped",
  });
  assert.equal(safe.COUCHDB_AUTH_MODE, "legacy");
  assert.equal(safe.VITE_COUCHDB_AUTH_MODE, "scoped");
});
