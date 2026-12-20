#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.on("unhandledRejection", (reason) => {
  const detail = reason instanceof Error ? reason.stack || reason.message : String(reason);
  console.error(`Unhandled rejection in CouchDB integration harness:\n${detail}`);
  setImmediate(() => { throw reason; });
});

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const composeFile = path.join(scriptDirectory, "couchdb-test", "docker-compose.yml");
const dockerCommand = process.env.DOCKER_PATH || (process.platform === "win32" ? "docker.exe" : "docker");
const version = process.env.COUCHDB_TEST_VERSION || "3.3.3";
const authCacheSize = process.env.COUCHDB_TEST_AUTH_CACHE_SIZE || "50";
const readinessTimeoutMs = 90_000;
const retentionFile = (projectName) => path.join(os.tmpdir(), `${projectName}.json`);

if (!/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(version)) {
  throw new Error("COUCHDB_TEST_VERSION must be a version tag such as 3.3.3.");
}
if (!/^\d+$/.test(authCacheSize) || Number(authCacheSize) > 1_000_000) {
  throw new Error("COUCHDB_TEST_AUTH_CACHE_SIZE must be an integer between 0 and 1000000.");
}

const parseArguments = (args) => {
  let keepOnFailure = process.env.COUCHDB_TEST_KEEP_ON_FAILURE === "1";
  for (const arg of args) {
    if (arg === "--keep-on-failure") keepOnFailure = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return { keepOnFailure };
};

const composeEnvironment = () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(COUCHDB_|VITE_COUCHDB_)/i.test(key)) delete env[key];
  }
  return env;
};

const sanitizeOutput = (value, secrets = []) => {
  let output = String(value || "");
  for (const secret of secrets.filter(Boolean)) {
    output = output.split(secret).join("[REDACTED]");
  }
  return output
    .replace(/\b(Bearer)\s+[^\s"']+/gi, "$1 [REDACTED]")
    .replace(/\b(Basic)\s+[A-Za-z0-9+/=]+/gi, "$1 [REDACTED]")
    .replace(/(COUCHDB_(?:TEST_)?ADMIN_PASSWORD\s*[=:]\s*)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/(\bsecret\s+set\s+to\s+)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA )?PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]");
};

const runDockerProbe = (args, description) => {
  const result = spawnSync(dockerCommand, args, {
    encoding: "utf8",
    windowsHide: true,
    env: composeEnvironment(),
    maxBuffer: 2 * 1024 * 1024,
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

const composeArgs = (tempDirectory, projectName, envFile, args) => [
  "compose",
  "--project-name", projectName,
  "--project-directory", tempDirectory,
  "--env-file", envFile,
  "-f", composeFile,
  ...args,
];

const runCompose = (tempDirectory, projectName, envFile, args, secrets = []) => {
  const result = spawnSync(
    dockerCommand,
    composeArgs(tempDirectory, projectName, envFile, args),
    {
      cwd: tempDirectory,
      encoding: "utf8",
      windowsHide: true,
      env: composeEnvironment(),
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.error) throw new Error(`Docker Compose could not run: ${sanitizeOutput(result.error.message, secrets)}`);
  const output = sanitizeOutput(`${result.stdout || ""}${result.stderr || ""}`, secrets).trim();
  if (result.status !== 0) {
    throw new Error(`docker compose ${args[0]} failed (exit ${result.status})${output ? `:\n${output}` : "."}`);
  }
  if (output) console.log(output);
  return output;
};

const runComposeSnapshot = (tempDirectory, projectName, envFile, args, secrets = []) => {
  const result = spawnSync(
    dockerCommand,
    composeArgs(tempDirectory, projectName, envFile, args),
    {
      cwd: tempDirectory,
      encoding: "utf8",
      windowsHide: true,
      env: composeEnvironment(),
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.error) {
    return { status: null, output: sanitizeOutput(result.error.message, secrets) };
  }
  return {
    status: result.status,
    output: sanitizeOutput(`${result.stdout || ""}${result.stderr || ""}`, secrets).trim(),
  };
};

const getContainerStatus = (tempDirectory, projectName, envFile, secrets) => {
  const snapshot = runComposeSnapshot(tempDirectory, projectName, envFile, ["ps", "--all"], secrets);
  if (snapshot.output) return snapshot.output;
  return snapshot.status === 0 ? "Compose reports no containers." : `Container status unavailable (exit ${snapshot.status}).`;
};

const waitForCouchDb = async (url, username, password, getStatus, secrets) => {
  const startedAt = Date.now();
  const deadline = startedAt + readinessTimeoutMs;
  const auth = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  const statusCounts = new Map();
  let lastHttpStatus = null;
  let lastConnectionError = "none";
  let consecutiveAuthFailures = 0;
  let lastStatusCheck = 0;
  let containerStatus = "not checked yet";

  const readinessError = (reason) => {
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    const statuses = [...statusCounts.entries()].map(([status, count]) => `${status}: ${count}`).join(", ") || "none";
    return new Error(
      `CouchDB readiness failed after ${elapsed}s (${reason}; HTTP responses: ${statuses}; ` +
      `last HTTP response: ${lastHttpStatus ? `${lastHttpStatus.status} ${lastHttpStatus.statusText}`.trim() : "none"}; ` +
      `last connection error: ${lastConnectionError}; container status: ${containerStatus}).`,
    );
  };

  while (Date.now() < deadline) {
    if (Date.now() - lastStatusCheck >= 2000) {
      containerStatus = getStatus();
      lastStatusCheck = Date.now();
      if (/\b(?:Exited|Dead)\b/i.test(containerStatus)) {
        throw readinessError("Docker reports that the container exited during startup");
      }
    }
    try {
      const response = await new Promise((resolve, reject) => {
        const requestTimeout = setTimeout(() => reject(new Error("CouchDB readiness request timed out.")), 3000);
        fetch(`${url}/`, {
          headers: { Authorization: auth, Accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(3000),
        }).then(
          (value) => { clearTimeout(requestTimeout); resolve(value); },
          (error) => { clearTimeout(requestTimeout); reject(error); },
        );
      });
      const responseInfo = { status: response.status, statusText: response.statusText };
      lastHttpStatus = responseInfo;
      statusCounts.set(response.status, (statusCounts.get(response.status) || 0) + 1);
      if (response.status === 200) {
        const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
        console.log(`CouchDB became ready in ${elapsed}s (HTTP 200).`);
        return;
      }
      consecutiveAuthFailures = [401, 403].includes(response.status) ? consecutiveAuthFailures + 1 : 0;
      if (consecutiveAuthFailures >= 3) {
        throw readinessError("administrator authentication was rejected repeatedly");
      }
    } catch (error) {
      if (error?.message?.startsWith("CouchDB readiness failed")) throw error;
      const cause = error?.cause;
      const code = cause?.code ? ` (${cause.code})` : "";
      lastConnectionError = sanitizeOutput(`${cause?.message || error?.message || "unknown connection error"}${code}`, secrets)
        .replace(/https?:\/\/[^\s)]+/g, "[loopback endpoint]");
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  throw readinessError(`timed out after ${readinessTimeoutMs / 1000}s`);
};

const ensureSystemDatabasesBeforeRestart = async (url, username, password, secrets = []) => {
  const auth = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  const databases = ["_users", "_replicator", "_global_changes"];
  const maxAttempts = 8;
  const transientStatuses = new Set([404, 409, 423, 429, 500, 502, 503, 504]);

  const request = async (method, name) => {
    try {
      const response = await fetch(`${url}/${name}`, {
        method,
        headers: {
          Authorization: auth,
          Accept: "application/json",
          ...(method === "PUT" ? { "Content-Type": "application/json" } : {}),
        },
        ...(method === "PUT" ? { body: "{}" } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      let detail = "";
      if (!response.ok && method !== "HEAD") {
        const body = await response.text();
        try {
          const parsed = body ? JSON.parse(body) : null;
          detail = [parsed?.error, parsed?.reason].filter(Boolean).join(": ");
        } catch {
          detail = body.slice(0, 500);
        }
      }
      return {
        status: response.status,
        statusText: response.statusText,
        detail: sanitizeOutput(detail, secrets).slice(0, 500),
      };
    } catch (error) {
      const cause = error?.cause;
      const message = sanitizeOutput(`${cause?.code ? `${cause.code}: ` : ""}${cause?.message || error?.message || "network error"}`, secrets)
        .replace(/https?:\/\/[^\s)]+/g, "[loopback endpoint]")
        .slice(0, 500);
      return { status: null, statusText: "network error", detail: message };
    }
  };

  const describe = ({ status, statusText, detail }) =>
    `${status ?? "network"} ${statusText || ""}${detail ? ` (${detail})` : ""}`.trim();
  const failImmediately = (name, result) => {
    if ([400, 401, 403, 405, 422].includes(result.status)) {
      throw new Error(`Could not initialize required CouchDB system database ${name} before restart (${describe(result)}).`);
    }
  };
  const retryDelay = (attempt) => Math.min(1000, 100 * (2 ** attempt));
  const wait = (attempt) => new Promise((resolve) => setTimeout(resolve, retryDelay(attempt)));

  for (const name of databases) {
    let initialized = false;
    let lastResult = { status: null, statusText: "not attempted", detail: "" };
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      lastResult = await request("HEAD", name);
      if (lastResult.status === 200) {
        initialized = true;
        break;
      }
      failImmediately(name, lastResult);
      if (lastResult.status !== 404 && !transientStatuses.has(lastResult.status) && lastResult.status !== null) {
        throw new Error(`Could not inspect required CouchDB system database ${name} before restart (${describe(lastResult)}).`);
      }

      if (lastResult.status === 404) {
        lastResult = await request("PUT", name);
        if ([201, 202, 412].includes(lastResult.status)) {
          // A 412 means CouchDB or another initializer won the create race.
          // Re-read the database on the next pass before calling it ready.
          await wait(attempt);
          continue;
        }
        failImmediately(name, lastResult);
        if (lastResult.status !== null && !transientStatuses.has(lastResult.status)) {
          throw new Error(`Could not create required CouchDB system database ${name} before restart (${describe(lastResult)}).`);
        }
      }
      if (attempt + 1 < maxAttempts) await wait(attempt);
    }
    if (!initialized) {
      // A successful PUT/412 is not enough; require an authenticated HEAD
      // response while CouchDB finishes its automatic single-node creation.
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        lastResult = await request("HEAD", name);
        if (lastResult.status === 200) {
          initialized = true;
          break;
        }
        failImmediately(name, lastResult);
        if (lastResult.status !== 404 && !transientStatuses.has(lastResult.status) && lastResult.status !== null) {
          throw new Error(`Could not verify required CouchDB system database ${name} before restart (${describe(lastResult)}).`);
        }
        if (attempt + 1 < maxAttempts) await wait(attempt);
      }
    }
    if (!initialized) {
      throw new Error(
        `Could not verify required CouchDB system database ${name} before restart after ${maxAttempts} attempts (${describe(lastResult)}).`,
      );
    }
  }

  const verified = await Promise.all(databases.map((name) => request("HEAD", name)));
  for (let index = 0; index < databases.length; index += 1) {
    failImmediately(databases[index], verified[index]);
    if (verified[index].status !== 200) {
      throw new Error(`Required CouchDB system database ${databases[index]} was not accessible before restart (${describe(verified[index])}).`);
    }
  }
};

const readSecrets = async (envFile) => {
  try {
    const envText = await readFile(envFile, "utf8");
    const values = Object.fromEntries(envText.split(/\r?\n/).filter(Boolean).map((line) => {
      const splitAt = line.indexOf("=");
      return [line.slice(0, splitAt), line.slice(splitAt + 1)];
    }));
    const username = values.COUCHDB_TEST_ADMIN_USER;
    const password = values.COUCHDB_TEST_ADMIN_PASSWORD;
    return [username, password, username && password ? Buffer.from(`${username}:${password}`).toString("base64") : ""];
  } catch {
    return [];
  }
};

const saveRetentionRecord = async (projectName, tempDirectory) => {
  await writeFile(
    retentionFile(projectName),
    JSON.stringify({ projectName, tempDirectory }),
    { mode: 0o600 },
  );
};

const powershellQuote = (value) => `'${String(value).replaceAll("'", "''")}'`;

const printManualCommands = (projectName, tempDirectory, envFile) => {
  const common = `docker compose --project-name ${projectName} --project-directory ${powershellQuote(tempDirectory)} --env-file ${powershellQuote(envFile)} -f ${powershellQuote(composeFile)}`;
  console.error(`Inspect retained container: ${common} ps --all`);
  console.error(`Read retained logs: ${common} logs --no-color --timestamps --tail 200`);
  console.error(`Explicit cleanup: node scripts/security/run-couchdb-tenant-integration.mjs --cleanup ${projectName}`);
};

const cleanupRetainedEnvironment = async (projectName) => {
  if (!/^worshipsync-couchdb-[a-f0-9]{8}$/.test(projectName || "")) {
    throw new Error("Cleanup requires a retained project name such as worshipsync-couchdb-a1b2c3d4.");
  }
  requireLocalDockerEngine();
  const recordPath = retentionFile(projectName);
  let record;
  try {
    record = JSON.parse(await readFile(recordPath, "utf8"));
  } catch {
    throw new Error(`No retained CouchDB integration project was found for ${projectName}.`);
  }
  const tempDirectory = path.resolve(String(record.tempDirectory || ""));
  const tempRoot = `${path.resolve(os.tmpdir())}${path.sep}`;
  if (
    record.projectName !== projectName ||
    !tempDirectory.startsWith(tempRoot) ||
    !path.basename(tempDirectory).startsWith("worshipsync-couchdb-test-")
  ) {
    throw new Error("The retained integration metadata did not point to a valid temporary project directory.");
  }
  const envFile = path.join(tempDirectory, ".env");
  const secrets = await readSecrets(envFile);
  runCompose(tempDirectory, projectName, envFile, ["down", "--volumes", "--remove-orphans"], secrets);
  await rm(tempDirectory, { recursive: true, force: true });
  await rm(recordPath, { force: true });
  console.log(`Removed retained CouchDB integration project ${projectName}.`);
};

const reportFailureDiagnostics = (tempDirectory, projectName, envFile, secrets) => {
  console.error("\n--- Sanitized CouchDB integration diagnostics (captured before cleanup) ---");
  const status = runComposeSnapshot(tempDirectory, projectName, envFile, ["ps", "--all"], secrets);
  console.error("Docker Compose container status:");
  console.error(status.output || (status.status === 0 ? "No containers found." : `Unavailable (exit ${status.status}).`));

  const logs = runComposeSnapshot(
    tempDirectory,
    projectName,
    envFile,
    ["logs", "--no-color", "--timestamps", "--tail", "200"],
    secrets,
  );
  console.error("Sanitized Docker Compose logs (last 200 lines):");
  console.error(logs.output || (logs.status === 0 ? "No container logs were available." : `Unavailable (exit ${logs.status}).`));
  console.error("--- End diagnostics ---\n");
};

const main = async () => {
  if (process.argv[2] === "--cleanup") {
    if (process.argv.length !== 4) throw new Error("Usage: node scripts/security/run-couchdb-tenant-integration.mjs --cleanup <project-name>");
    await cleanupRetainedEnvironment(process.argv[3]);
    return;
  }
  const { keepOnFailure } = parseArguments(process.argv.slice(2));
  if (process.env.NODE_ENV === "production") {
    throw new Error("The isolated integration harness refuses NODE_ENV=production.");
  }

  requireLocalDockerEngine();

  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "worshipsync-couchdb-test-"));
  const projectName = `worshipsync-couchdb-${randomUUID().slice(0, 8)}`;
  const envFile = path.join(tempDirectory, ".env");
  const iniFile = path.join(tempDirectory, "couchdb-tenant-isolation.ini");
  let composeAttempted = false;
  let retainArtifacts = false;
  let composeCleanupFailed = false;
  let failure = null;

  try {
    const port = await reserveLoopbackPort();
    const kid = `integration-${randomUUID().slice(0, 8)}`;
    const issuer = "worshipsync-isolated-integration";
    const audience = "worshipsync-content";
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const adminUser = `test_admin_${randomUUID().replaceAll("-", "")}`;
    const adminPassword = randomBytes(32).toString("base64url");
    const secrets = [adminUser, adminPassword, Buffer.from(`${adminUser}:${adminPassword}`).toString("base64")];
    const escapedPublicKey = publicKey.replace(/\n/g, "\\n");

    await writeFile(
      iniFile,
      [
        "[chttpd]",
        "bind_address = 0.0.0.0",
        "require_valid_user = true",
        "authentication_handlers = {chttpd_auth, jwt_authentication_handler}, {chttpd_auth, default_authentication_handler}",
        "",
        "[chttpd_auth]",
        `auth_cache_size = ${authCacheSize}`,
        "",
        "[couchdb]",
        "single_node = true",
        "default_security = admin_only",
        "",
        "[cluster]",
        "n = 1",
        "",
        "[jwt_auth]",
        `required_claims = exp,iat,{iss, \"${issuer}\"}`,
        "",
        "[jwt_keys]",
        `rsa:${kid} = ${escapedPublicKey}`,
        "",
      ].join("\n"),
      // This file contains only public CouchDB settings and an RSA public key.
      // The 3.3.3 entrypoint must chown/chmod it before dropping to UID 5984.
      { mode: 0o644 },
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

    composeAttempted = true;
    runCompose(tempDirectory, projectName, envFile, ["up", "-d"], secrets);
    const couchDbUrl = `http://127.0.0.1:${port}`;
    await waitForCouchDb(
      couchDbUrl,
      adminUser,
      adminPassword,
      () => getContainerStatus(tempDirectory, projectName, envFile, secrets),
      secrets,
    );
    await ensureSystemDatabasesBeforeRestart(couchDbUrl, adminUser, adminPassword, secrets);
    console.log("Initialized _users, _replicator, and _global_changes before restarting CouchDB.");
    // On CouchDB 3.3.3 the auth-cache changes listener dies if _users is not
    // present during application startup. single_node=true creates system DBs
    // asynchronously, so restart only this disposable container after seeding
    // them; the listener then starts against an existing _users database.
    runCompose(tempDirectory, projectName, envFile, ["restart", "couchdb"], secrets);
    await waitForCouchDb(
      couchDbUrl,
      adminUser,
      adminPassword,
      () => getContainerStatus(tempDirectory, projectName, envFile, secrets),
      secrets,
    );
    const { runCouchDbTenantIntegration } = await import("./couchdb-tenant-integration.mjs");
    await runCouchDbTenantIntegration({
      couchDbUrl,
      adminUser,
      adminPassword,
      privateKey,
      kid,
      issuer,
      audience,
      localDbDirectory: path.join(tempDirectory, "pouchdb"),
    });
    console.log(`CouchDB tenant isolation integration passed on CouchDB ${version}.`);
  } catch (error) {
    failure = error;
    if (composeAttempted) {
      const secrets = await readSecrets(envFile);
      reportFailureDiagnostics(tempDirectory, projectName, envFile, secrets);
      if (keepOnFailure) {
        try {
          await saveRetentionRecord(projectName, tempDirectory);
          retainArtifacts = true;
          console.error(`Retained failed CouchDB integration project ${projectName} at ${tempDirectory}.`);
          printManualCommands(projectName, tempDirectory, envFile);
        } catch (recordError) {
          console.error(`Could not retain failure metadata: ${sanitizeOutput(recordError.message, secrets)}`);
        }
      }
    }
  }

  if (composeAttempted && !retainArtifacts) {
    const secrets = await readSecrets(envFile);
    try {
      runCompose(tempDirectory, projectName, envFile, ["down", "--volumes", "--remove-orphans"], secrets);
    } catch (error) {
      composeCleanupFailed = true;
      console.error(`Could not remove the isolated CouchDB container and volume: ${sanitizeOutput(error.message, secrets)}`);
      try {
        await saveRetentionRecord(projectName, tempDirectory);
        printManualCommands(projectName, tempDirectory, envFile);
      } catch (recordError) {
        console.error(`Could not save cleanup metadata: ${sanitizeOutput(recordError.message, secrets)}`);
      }
    }
  }

  if (!retainArtifacts && !composeCleanupFailed) {
    await rm(tempDirectory, { recursive: true, force: true });
    await rm(retentionFile(projectName), { force: true });
  }
  if (failure) throw failure;
  if (composeCleanupFailed) throw new Error("Integration passed, but Docker Compose could not remove the isolated test environment.");
};

const exitAfterOutputFlush = (code) => {
  let remaining = 2;
  const exit = () => {
    remaining -= 1;
    if (remaining === 0) process.exit(code);
  };
  process.stdout.write("", exit);
  process.stderr.write("", exit);
};

main().then(
  () => exitAfterOutputFlush(0),
  (error) => {
    console.error(`CouchDB integration failed: ${sanitizeOutput(error?.message || "unknown error")}`);
    exitAfterOutputFlush(1);
  },
);
