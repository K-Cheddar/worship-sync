#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const composeFile = path.join(scriptDirectory, "couchdb-test", "docker-compose.yml");
const dockerCommand = process.env.DOCKER_PATH || (process.platform === "win32" ? "docker.exe" : "docker");
const version = process.env.COUCHDB_TEST_VERSION || "3.5.3";
if (!/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(version)) {
  throw new Error("COUCHDB_TEST_VERSION must be a version tag such as 3.5.3.");
}

const composeEnvironment = () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(COUCHDB_|VITE_COUCHDB_)/i.test(key)) delete env[key];
  }
  return env;
};

const runDockerProbe = (args, description) => {
  const result = spawnSync(dockerCommand, args, {
    encoding: "utf8",
    windowsHide: true,
    env: composeEnvironment(),
  });
  if (result.error) {
    throw new Error(`Docker is unavailable (${description}): ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Docker is unavailable (${description}, exit ${result.status}).`);
  }
  return result.stdout.trim();
};

const requireLocalDockerEngine = () => {
  runDockerProbe(["version", "--format", "{{.Server.Version}}"], "Docker Engine");
  runDockerProbe(["compose", "version", "--short"], "Docker Compose plugin");
  const endpoint = process.env.DOCKER_HOST?.trim() || runDockerProbe(
    ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
    "Docker context",
  );
  const localEndpoint = process.platform === "win32"
    ? /^npipe:\/\//i.test(endpoint)
    : /^unix:\/\//i.test(endpoint);
  if (!localEndpoint) {
    throw new Error("The CouchDB integration harness only runs against a local Docker Desktop/Engine context.");
  }
};

const reserveLoopbackPort = async () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    server.close((error) => error ? reject(error) : resolve(port));
  });
});

const runCompose = (tempDirectory, projectName, envFile, args) => {
  const result = spawnSync(
    dockerCommand,
    ["compose", "--project-name", projectName, "--project-directory", tempDirectory, "--env-file", envFile, "-f", composeFile, ...args],
    { cwd: tempDirectory, encoding: "utf8", stdio: "inherit", windowsHide: true, env: composeEnvironment() },
  );
  if (result.error) throw new Error(`Docker Compose could not start: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`docker compose ${args[0]} failed with exit ${result.status}.`);
};

const waitForCouchDb = async (url, username, password) => {
  const auth = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/_up`, {
        headers: { Authorization: auth },
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) return;
    } catch {
      // The test container can take a few seconds to initialize its admin user.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("The isolated CouchDB test container did not become ready.");
};

const run = async () => {
  if (process.env.NODE_ENV === "production") {
    throw new Error("The isolated integration harness refuses NODE_ENV=production.");
  }

  requireLocalDockerEngine();

  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "worshipsync-couchdb-test-"));
  const projectName = `worshipsync-couchdb-${randomUUID().slice(0, 8)}`;
  const port = await reserveLoopbackPort();
  const kid = `integration-${randomUUID().slice(0, 8)}`;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const adminUser = `test_admin_${randomUUID().replaceAll("-", "")}`;
  const adminPassword = randomBytes(32).toString("base64url");
  const envFile = path.join(tempDirectory, ".env");
  const iniFile = path.join(tempDirectory, "couchdb-tenant-isolation.ini");
  const escapedPublicKey = publicKey.trim().replace(/\n/g, "\\n");
  await writeFile(
    iniFile,
    [
      "[chttpd]",
      "bind_address = 0.0.0.0",
      "require_valid_user = true",
      "authentication_handlers = jwt, default",
      "",
      "[couchdb]",
      "single_node = true",
      "default_security = admin_only",
      "",
      "[jwt_auth]",
      "required_claims = exp,iat,iss,aud",
      "",
      "[jwt_keys]",
      `rsa:${kid} = ${escapedPublicKey}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  await writeFile(
    envFile,
    [
      `COUCHDB_TEST_VERSION=${version}`,
      `COUCHDB_TEST_PORT=${port}`,
      `COUCHDB_TEST_ADMIN_USER=${adminUser}`,
      `COUCHDB_TEST_ADMIN_PASSWORD=${adminPassword}`,
    ].join("\n"),
    { mode: 0o600 },
  );

  let composeAttempted = false;
  try {
    composeAttempted = true;
    runCompose(tempDirectory, projectName, envFile, ["up", "-d"]);
    const couchDbUrl = `http://127.0.0.1:${port}`;
    await waitForCouchDb(couchDbUrl, adminUser, adminPassword);
    const { runCouchDbTenantIntegration } = await import("./couchdb-tenant-integration.mjs");
    await runCouchDbTenantIntegration({
      couchDbUrl,
      adminUser,
      adminPassword,
      privateKey,
      kid,
      issuer: "worshipsync-isolated-integration",
      audience: "worshipsync-content",
    });
    console.log(`CouchDB tenant isolation integration passed on configurable test image ${version}.`);
  } finally {
    if (composeAttempted) {
      try {
        runCompose(tempDirectory, projectName, envFile, ["down", "--volumes", "--remove-orphans"]);
      } catch (error) {
        console.error(`Could not remove the isolated CouchDB container: ${error.message}`);
      }
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
};

run().catch((error) => {
  console.error(`CouchDB integration failed: ${error?.message || "unknown error"}`);
  process.exitCode = 1;
});
