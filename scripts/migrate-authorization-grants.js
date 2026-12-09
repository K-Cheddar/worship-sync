import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { createAuthorizationGrantMigration, AUTHORIZATION_GRANT_MIGRATION_VERSION } from "../server/authorizationGrantMigration.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const allowedFlags = new Set([
  "--help", "--dry-run", "--apply", "--resume",
  "--church", "--membership", "--page-size", "--max-memberships", "--after", "--report", "--checkpoint",
]);

const parseArguments = (values) => {
  const parsed = { flags: new Set(), options: new Map() };
  for (const arg of values) {
    const equalAt = arg.indexOf("=");
    const name = equalAt >= 0 ? arg.slice(0, equalAt) : arg;
    if (!allowedFlags.has(name)) throw new Error(`Unsupported argument: ${name}`);
    if (name === "--help" || name === "--dry-run" || name === "--apply" || name === "--resume") {
      if (equalAt >= 0 || parsed.flags.has(name)) throw new Error(`Flag ${name} cannot take a value or be repeated.`);
      parsed.flags.add(name);
      continue;
    }
    if (equalAt < 0 || parsed.options.has(name)) throw new Error(`Provide one ${name}=value option.`);
    parsed.options.set(name, arg.slice(equalAt + 1));
  }
  return parsed;
};

const printHelp = () => console.log([
  "Prepare durable AUTH-004 permission grants for one church in the local Firestore emulator.",
  "Usage: node scripts/migrate-authorization-grants.js --church=<id> [--membership=<id>] [--page-size=100] [--max-memberships=500] [--after=<document-id>]",
  "Dry-run is the default and never writes Firestore, reports, or checkpoints.",
  "Apply: add --apply. Apply writes a durable report (generated path by default) and a local resume checkpoint.",
  "Resume an interrupted apply: repeat --apply with --resume and the same --church/--checkpoint.",
  "Only FIRESTORE_EMULATOR_HOST on localhost and project demo-worshipsync are supported.",
].join("\n"));

const safeIntegerOption = (value, fallback, minimum, maximum, label) => {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${label} must be an integer from ${minimum} to ${maximum}.`);
  }
  return parsed;
};

const safePath = (value, label) => {
  const target = resolve(repoRoot, value);
  const fromRoot = relative(repoRoot, target);
  if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || fromRoot.startsWith(sep)) {
    throw new Error(`${label} must stay inside the repository workspace.`);
  }
  return target;
};

const assertLocalEmulator = (host) => {
  if (!host) throw new Error("FIRESTORE_EMULATOR_HOST is required; remote Firestore is not supported.");
  const url = new URL(host.includes("://") ? host : `http://${host}`);
  if (!new Set(["localhost", "127.0.0.1", "::1", "[::1]"]).has(url.hostname)) {
    throw new Error("FIRESTORE_EMULATOR_HOST must resolve to localhost or loopback.");
  }
  if (url.port && (!/^\d+$/.test(url.port) || Number(url.port) < 1 || Number(url.port) > 65535)) {
    throw new Error("FIRESTORE_EMULATOR_HOST has an invalid port.");
  }
};

const atomicWriteJson = async (target, value) => {
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", flag: "w" });
  await rename(temporary, target);
};

const sanitizedReport = (report, churchId) => {
  const result = JSON.parse(JSON.stringify(report));
  const cursor = result.lastMembershipDocumentId;
  delete result.lastMembershipDocumentId;
  result.resumeCursorAvailable = Boolean(cursor);
  result.lastMembershipDocumentRef = cursor
    ? createHash("sha256").update(`${churchId}\0${cursor}`).digest("hex").slice(0, 20)
    : null;
  return result;
};

let app;
try {
  const parsed = parseArguments(args);
  if (parsed.flags.has("--help")) {
    printHelp();
  } else {
    if (parsed.flags.has("--apply") && parsed.flags.has("--dry-run")) throw new Error("Use either --apply or --dry-run, not both.");
    const applying = parsed.flags.has("--apply");
    const resuming = parsed.flags.has("--resume");
    const churchId = parsed.options.get("--church") || "";
    const membershipId = parsed.options.get("--membership") || "";
    const after = parsed.options.get("--after") || "";
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(churchId)) throw new Error("Provide one explicit valid --church ID.");
    if (membershipId && !/^[A-Za-z0-9_-]{1,160}$/.test(membershipId)) throw new Error("--membership must be a valid membership document ID.");
    if (after && !/^[A-Za-z0-9_-]{1,160}$/.test(after)) throw new Error("--after must be a valid membership document ID.");
    if (membershipId && (after || resuming)) throw new Error("A membership-scoped run cannot also use --after or --resume.");
    if (resuming && !applying) throw new Error("--resume is only available with --apply.");
    if (resuming && after) throw new Error("Use either --resume or --after, not both.");
    const pageSize = safeIntegerOption(parsed.options.get("--page-size"), 100, 1, 500, "--page-size");
    const maxMemberships = safeIntegerOption(parsed.options.get("--max-memberships"), 500, 1, 5_000, "--max-memberships");
    const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || "";
    assertLocalEmulator(emulatorHost);
    const reportRoot = `.migration-reports/auth-004-${createHash("sha256").update(churchId).digest("hex").slice(0, 16)}`;
    const reportPath = applying
      ? safePath(parsed.options.get("--report") || `${reportRoot}-${new Date().toISOString().replace(/[:.]/g, "-")}.report.json`, "--report")
      : (parsed.options.has("--report") ? safePath(parsed.options.get("--report"), "--report") : null);
    const checkpointPath = !membershipId
      ? safePath(parsed.options.get("--checkpoint") || `${reportRoot}.checkpoint.json`, "--checkpoint")
      : null;
    if (reportPath && checkpointPath && reportPath === checkpointPath) throw new Error("--report and --checkpoint must be different files.");

    let reportState = null;
    let cursor = after;
    if (resuming) {
      if (!existsSync(checkpointPath)) throw new Error("The apply checkpoint was not found; use --after with the saved cursor or start a new apply.");
      const checkpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
      if (checkpoint.schemaVersion !== 1 || checkpoint.migrationVersion !== AUTHORIZATION_GRANT_MIGRATION_VERSION ||
          checkpoint.churchRef !== createHash("sha256").update(`${churchId}\0${churchId}`).digest("hex").slice(0, 20) ||
          typeof checkpoint.after !== "string" || !checkpoint.report) {
        throw new Error("The apply checkpoint does not match AUTH-004 or the selected church.");
      }
      cursor = checkpoint.after;
      reportState = checkpoint.report;
    }

    app = initializeApp({ projectId: "demo-worshipsync" }, `auth004-local-${process.pid}`);
    const firestore = getFirestore(app);
    const migration = createAuthorizationGrantMigration({ firestore, pageSize });
    const report = await migration.run({
      churchId,
      membershipId,
      dryRun: !applying,
      maxMemberships,
      after: cursor,
      reportState,
      ...(applying && !membershipId ? {
        onProgress: async ({ membershipDocumentId: lastMembershipId, report: progress }) => {
          await atomicWriteJson(checkpointPath, {
            schemaVersion: 1,
            migrationVersion: AUTHORIZATION_GRANT_MIGRATION_VERSION,
            churchRef: createHash("sha256").update(`${churchId}\0${churchId}`).digest("hex").slice(0, 20),
            after: lastMembershipId,
            report: progress,
          });
        },
      } : {}),
    });
    const safeReport = sanitizedReport(report, churchId);
    console.log(JSON.stringify({ ...safeReport, reportPath: applying ? relative(repoRoot, reportPath) : null,
      checkpointPath: applying && checkpointPath ? relative(repoRoot, checkpointPath) : null }, null, 2));
    if (applying) await atomicWriteJson(reportPath, safeReport);
    if (!report.successful) process.exitCode = 2;
  }
} catch (error) {
  console.error(error?.message || String(error));
  process.exitCode = 1;
} finally {
  if (app) {
    try { await getFirestore(app).terminate(); } catch { /* emulator cleanup is best-effort */ }
    await deleteApp(app).catch(() => {});
  }
}
