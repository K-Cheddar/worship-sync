import assert from "node:assert/strict";
import test from "node:test";
import { replaceSection } from "./pouchdb-patch-utils.mjs";

test("applies a maintained patch idempotently", () => {
  const original = "before\n  start() {\nold implementation\n  end() {\n";
  const replacement = "// Maintained compatibility patch for adapter@7.0.0\nnew implementation";
  const once = replaceSection(original, "  start() {", "  end() {", replacement, "Maintained compatibility patch for adapter@7.0.0");
  const twice = replaceSection(once, "  start() {", "  end() {", replacement, "Maintained compatibility patch for adapter@7.0.0");
  assert.equal(twice, once);
  assert.match(once, /new implementation\n\n  end\(\)/);
});

test("accepts legacy repeated comment prefixes without growing the patch", () => {
  const source = "before\n// // // Maintained compatibility patch for adapter@7.0.0\nnew implementation\n\n  end() {\n";
  const replacement = "// Maintained compatibility patch for adapter@7.0.0\nnew implementation";
  const result = replaceSection(source, "  start() {", "  end() {", replacement, "Maintained compatibility patch for adapter@7.0.0");
  assert.equal(result, source);
});

test("replaces a stale maintained patch body", () => {
  const source = "before\n// Maintained compatibility patch for adapter@7.0.0\nstale implementation\n\n  end() {\n";
  const replacement = "// Maintained compatibility patch for adapter@7.0.0\nnew implementation";
  const result = replaceSection(source, "  start() {", "  end() {", replacement, "Maintained compatibility patch for adapter@7.0.0");
  assert.match(result, /new implementation/);
  assert.doesNotMatch(result, /stale implementation/);
});
