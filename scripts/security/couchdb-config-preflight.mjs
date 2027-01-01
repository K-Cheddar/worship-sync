#!/usr/bin/env node

import { validateCouchDbDeploymentEnvironment } from "../../server/couchDbAuthMode.js";
import dotenv from "dotenv";

dotenv.config({ path: ["client/.env.local", "client/.env"], override: false });

const result = validateCouchDbDeploymentEnvironment({
  serverEnv: process.env,
  clientEnv: process.env,
});

if (result.errors.length) {
  console.error("CouchDB deployment preflight failed:");
  for (const error of result.errors) console.error(`- ${error}`);
  console.error("No network requests or database changes were made.");
  process.exitCode = 1;
} else {
  console.log(`CouchDB deployment preflight passed for explicit ${result.serverMode} mode.`);
  console.log("No secret values were printed; no network requests or database changes were made.");
}
