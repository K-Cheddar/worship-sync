import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY,
  CAPACITOR_PRODUCTION_ASSET_DIRECTORY,
  resolveCapacitorBuildOutputDirectory,
  resolveCapacitorWebDirectory,
} from "./capacitor-build-staging.mjs";

test("alternating Capacitor builds keep development and production assets separate", () => {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), "worshipsync-capacitor-staging-"));
  try {
    const builds = [
      ["capacitor", "production-api"],
      ["capacitor-development", "development-api"],
      ["capacitor", "production-api"],
      ["capacitor-development", "development-api"],
    ];

    for (const [mode, endpoint] of builds) {
      const directoryName = resolveCapacitorBuildOutputDirectory(mode);
      const outputDirectory = path.join(temporaryRoot, directoryName);
      mkdirSync(outputDirectory, { recursive: true });
      writeFileSync(path.join(outputDirectory, "api-environment.txt"), endpoint, "utf8");
    }

    assert.equal(
      readFileSync(path.join(temporaryRoot, CAPACITOR_PRODUCTION_ASSET_DIRECTORY, "api-environment.txt"), "utf8"),
      "production-api",
    );
    assert.equal(
      readFileSync(path.join(temporaryRoot, CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY, "api-environment.txt"), "utf8"),
      "development-api",
    );
    assert.equal(resolveCapacitorWebDirectory({ CAPACITOR_WEB_DIR: CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY }), CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY);
    assert.equal(resolveCapacitorWebDirectory({}), CAPACITOR_PRODUCTION_ASSET_DIRECTORY);
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test("rejects an unrecognized Capacitor asset directory", () => {
  assert.throws(
    () => resolveCapacitorWebDirectory({ CAPACITOR_WEB_DIR: "dist" }),
    /CAPACITOR_WEB_DIR must be dist-capacitor or dist-capacitor-development/,
  );
});
