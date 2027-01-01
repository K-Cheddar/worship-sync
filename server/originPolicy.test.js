import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCorsOrigin } from "./originPolicy.js";

test("normalizes web origins and preserves explicitly allowed native origins", () => {
  assert.equal(normalizeCorsOrigin("https://www.worshipsync.net/path"), "https://www.worshipsync.net");
  assert.equal(normalizeCorsOrigin("capacitor://app.worshipsync.net"), "capacitor://app.worshipsync.net");
  assert.equal(normalizeCorsOrigin("not an origin"), "not an origin");
});
