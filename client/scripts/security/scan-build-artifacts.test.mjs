import assert from "node:assert/strict";
import test from "node:test";
import { findArtifactFindings } from "./scan-build-artifacts.mjs";

test("detects embedded URL credentials without returning any matched value", () => {
  const findings = findArtifactFindings("const endpoint = 'https://account:private@example.invalid/db';");
  assert.deepEqual(findings, ["URL userinfo"]);
  assert.equal(JSON.stringify(findings).includes("private"), false);
});

test("recognizes passwords with an empty username and stops at URL boundaries", () => {
  assert.deepEqual(findArtifactFindings("https://:private@example.invalid/db"), ["URL userinfo"]);
  assert.deepEqual(findArtifactFindings("https://example.invalid:443?email=user@example.invalid"), []);
  assert.deepEqual(findArtifactFindings("HTTPS://example.invalid/path?next=user:private@example.invalid"), []);
  assert.deepEqual(findArtifactFindings("https://example.invalid/path#user:private@example.invalid"), []);
});

test("detects legacy Cloudant endpoints and variable names", () => {
  assert.deepEqual(
    findArtifactFindings("VITE_DB_URL points to old.cloudant.com"),
    ["legacy Cloudant endpoint", "legacy database setting name"],
  );
  assert.deepEqual(
    findArtifactFindings("https://old.cloudant.com/database"),
    ["legacy Cloudant endpoint"],
  );
  assert.deepEqual(
    findArtifactFindings("old.cloudant.com"),
    ["legacy Cloudant endpoint"],
  );
  assert.deepEqual(
    findArtifactFindings("PouchDB adapter comment mentions Cloudant as a product name"),
    [],
  );
});

test("accepts the retained host-only CouchDB configuration", () => {
  assert.deepEqual(findArtifactFindings("VITE_COUCHDB_HOST=https://couch.example.invalid"), []);
});
