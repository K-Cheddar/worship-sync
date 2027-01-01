import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "../client/e2e/critical",
  testMatch: "**/*.spec.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ["list"],
    ...(process.env.CRITICAL_E2E_JSON_REPORT
      ? [["json", { outputFile: process.env.CRITICAL_E2E_JSON_REPORT }]]
      : []),
  ],
  outputDir: process.env.CRITICAL_E2E_OUTPUT_DIR,
  use: {
    baseURL: process.env.CRITICAL_E2E_BASE_URL,
    browserName: "chromium",
    headless: true,
    serviceWorkers: "block",
    trace: "off",
    screenshot: "off",
    video: "off",
  },
});
