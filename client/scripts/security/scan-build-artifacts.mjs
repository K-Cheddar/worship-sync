#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const patterns = [
  ["URL userinfo", /\bhttps?:\/\/[^\s/@?#'"<>]*:[^\s/@?#'"<>]+@/i],
  // Provider names can appear in bundled dependencies (for example, comments
  // in PouchDB's source map). Flag endpoints rather than harmless mentions.
  ["legacy Cloudant endpoint", /\b(?:https?:\/\/)?[\w.-]*cloudant(?:\.com|nosqldb\.[\w.-]+)\b/i],
  ["legacy database setting name", /\b(?:VITE_DATABASE_STRING|VITE_DB_URL|VITE_DB_USER)\b/],
];

export function findArtifactFindings(content) {
  const text = Buffer.isBuffer(content) ? content.toString("latin1") : String(content);
  return patterns.flatMap(([category, expression]) => expression.test(text) ? [category] : []);
}

function collectFiles(target, files = []) {
  const resolved = path.resolve(target);
  const stat = statSync(resolved);
  if (stat.isFile()) {
    files.push(resolved);
  } else if (stat.isDirectory()) {
    for (const entry of readdirSync(resolved, { withFileTypes: true })) {
      if (entry.isDirectory()) collectFiles(path.join(resolved, entry.name), files);
      else if (entry.isFile()) files.push(path.join(resolved, entry.name));
    }
  } else {
    throw new Error(`Unsupported scan target: ${resolved}`);
  }
  return files;
}

function scanArtifacts(targets) {
  const findings = [];
  for (const target of targets) {
    for (const file of collectFiles(target)) {
      const categories = findArtifactFindings(readFileSync(file));
      for (const category of categories) findings.push({ file, category });
    }
  }
  return findings;
}

function scanHistoricalClientEnv() {
  const history = spawnSync("git", ["log", "--all", "--format=%H", "--", "client/.env"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (history.status !== 0) throw new Error("Could not inspect tracked client configuration history.");
  const commits = history.stdout.split(/\r?\n/).filter(Boolean);
  const findings = new Map();
  for (const commit of commits) {
    const blob = spawnSync("git", ["show", `${commit}:client/.env`], {
      encoding: null,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (blob.status !== 0) continue;
    const categories = findArtifactFindings(blob.stdout);
    if (categories.length) findings.set(commit, categories);
  }
  return findings;
}

function main(args) {
  const targets = [];
  let history = false;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--artifact" && args[index + 1]) targets.push(args[++index]);
    else if (args[index] === "--history-env") history = true;
    else throw new Error("Usage: scan-build-artifacts.mjs --artifact <path> [--artifact <path>] [--history-env]");
  }
  if (!targets.length && !history) throw new Error("Provide at least one artifact path or --history-env.");

  const artifactFindings = scanArtifacts(targets);
  const historyFindings = history ? scanHistoricalClientEnv() : new Map();
  for (const finding of artifactFindings) {
    console.error(`Credential scan failed: ${finding.category} in ${path.relative(process.cwd(), finding.file)}`);
  }
  if (historyFindings.size) {
    const counts = new Map();
    for (const categories of historyFindings.values()) {
      for (const category of categories) counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    const summary = [...counts].map(([category, count]) => `${category}: ${count} commit(s)`).join(", ");
    console.error(`Historical client configuration contains prior findings in ${historyFindings.size} commit(s) (${summary}). No values were emitted.`);
  }
  if (!artifactFindings.length && !historyFindings.size) {
    console.log("Credential scan passed. No URL userinfo, legacy Cloudant endpoints, or legacy database setting names found.");
  }
  if (artifactFindings.length || historyFindings.size) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Credential scan failed.");
    process.exitCode = 2;
  }
}

