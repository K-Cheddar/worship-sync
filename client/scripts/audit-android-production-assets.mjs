import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const prohibitedAssetExtensions = new Set([".map", ".pem", ".p12", ".pfx", ".jks", ".keystore"]);
const prohibitedContent = [
  ["local development API", /https?:\/\/local\.worshipsync\.net(?::\d+)?/i],
  ["loopback development API", /https?:\/\/(?:localhost:\d+|127(?:\.\d{1,3}){3}(?::\d+)?|\[::1\](?::\d+)?)/i],
  ["Android reverse proxy configuration", /WORSHIPSYNC_ANDROID_PROXY|adb reverse tcp:8888/i],
  ["development route", /\/dev\/(?:native-storage|prepared-video-surfaces)/i],
  ["legacy private CouchDB setting", /\b(?:VITE_DATABASE_STRING|VITE_DB_URL|VITE_DB_USER)\b/],
  ["URL credentials", /\bhttps?:\/\/[^\s/@?#'"<>]*:[^\s/@?#'"<>]+@/i],
];

export function findProductionAssetFindings(files) {
  const findings = [];
  for (const file of files) {
    const extension = path.extname(file.name).toLowerCase();
    if (prohibitedAssetExtensions.has(extension)) {
      findings.push({ file: file.name, reason: `prohibited ${extension} asset` });
      continue;
    }
    const content = Buffer.isBuffer(file.content) ? file.content.toString("latin1") : String(file.content);
    for (const [reason, pattern] of prohibitedContent) {
      if (pattern.test(content)) findings.push({ file: file.name, reason });
    }
  }
  return findings;
}

const collectFiles = (directory, result = []) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) collectFiles(target, result);
    else if (entry.isFile()) result.push(target);
  }
  return result;
};

function main(targetDirectory) {
  if (!targetDirectory) throw new Error("Usage: node scripts/audit-android-production-assets.mjs <capacitor-assets-directory>");
  const root = path.resolve(targetDirectory);
  if (!statSync(root).isDirectory()) throw new Error("The Capacitor production asset directory was not found.");
  const files = collectFiles(root).map((file) => ({
    name: path.relative(root, file),
    content: readFileSync(file),
  }));
  const findings = findProductionAssetFindings(files);
  if (findings.length) {
    for (const finding of findings) console.error(`Android production asset audit failed: ${finding.reason} in ${finding.file}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Android production asset audit passed (${files.length} files; no source maps, local endpoints, private endpoint settings, development routes, or certificate files).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Android production asset audit failed.");
    process.exitCode = 1;
  }
}
