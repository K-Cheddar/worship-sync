const fs = require("node:fs");

const reportError = (report, minimumPassed) => {
  if (!Number.isSafeInteger(minimumPassed) || minimumPassed < 1) {
    return "A positive minimum passed-test count is required.";
  }
  if (!report || typeof report !== "object") return "The Jest report is missing or invalid.";

  const passed = report.numPassedTests;
  const failed = report.numFailedTests;
  const pending = report.numPendingTests;
  if (![passed, failed, pending].every(Number.isSafeInteger)) {
    return "The Jest report does not contain valid pass, fail, and pending counts.";
  }
  if (failed !== 0 || pending !== 0 || passed < minimumPassed) {
    return `Required Jest results were not satisfied: ${passed} passed, ${failed} failed, ${pending} pending; expected at least ${minimumPassed} passed and no failures or pending tests.`;
  }
  return undefined;
};

if (require.main === module) {
  const [, , reportPath, minimumPassedArgument] = process.argv;
  let report;
  try {
    report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  } catch (error) {
    console.error(`Unable to read the required Jest report: ${error.message}`);
    process.exitCode = 1;
  }

  if (report) {
    const error = reportError(report, Number(minimumPassedArgument));
    if (error) {
      console.error(error);
      process.exitCode = 1;
    } else {
      console.log(`Required Jest tests passed: ${report.numPassedTests} passed, 0 pending.`);
    }
  }
}

module.exports = { reportError };
