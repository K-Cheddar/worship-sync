const test = require("node:test");
const assert = require("node:assert/strict");
const { reportError } = require("./verify-required-jest-results.cjs");

test("accepts the required number of Jest tests when none fail or skip", () => {
  assert.equal(reportError({ numPassedTests: 3, numFailedTests: 0, numPendingTests: 0 }, 3), undefined);
  assert.equal(reportError({ numPassedTests: 4, numFailedTests: 0, numPendingTests: 0 }, 3), undefined);
});

test("rejects failures, skipped tests, and too few executed tests", () => {
  assert.match(reportError({ numPassedTests: 2, numFailedTests: 0, numPendingTests: 1 }, 3), /pending/);
  assert.match(reportError({ numPassedTests: 2, numFailedTests: 1, numPendingTests: 0 }, 3), /failed/);
  assert.match(reportError({ numPassedTests: 2, numFailedTests: 0, numPendingTests: 0 }, 3), /at least 3/);
});

test("rejects malformed reports and invalid minimum counts", () => {
  assert.match(reportError(undefined, 3), /missing or invalid/);
  assert.match(reportError({ numPassedTests: 3 }, 3), /valid pass, fail, and pending/);
  assert.match(reportError({ numPassedTests: 3, numFailedTests: 0, numPendingTests: 0 }, 0), /positive minimum/);
});
