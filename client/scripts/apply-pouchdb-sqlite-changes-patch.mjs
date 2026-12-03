import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const clientDirectory = dirname(scriptDirectory);
const requireFromClient = createRequire(join(clientDirectory, "package.json"));
const adapterPackagePath = requireFromClient.resolve("pouchdb-adapter-websql-core/package.json");
const adapterDirectory = dirname(adapterPackagePath);
const adapterPackage = JSON.parse(readFileSync(adapterPackagePath, "utf8"));
const utilsRequire = createRequire(adapterPackagePath);
const utilsSourcePath = utilsRequire.resolve("pouchdb-utils");
const utilsPackagePath = join(dirname(dirname(utilsSourcePath)), "package.json");
const utilsPackage = JSON.parse(readFileSync(utilsPackagePath, "utf8"));
const utilsDirectory = dirname(utilsPackagePath);

assert.equal(adapterPackage.version, "7.0.0", "Update the maintained SQLite adapter patch for this dependency version.");
assert.equal(utilsPackage.version, "7.0.0", "Update the maintained changes-listener patch for this dependency version.");

const replaceSection = (source, startMarker, endMarker, replacement, patchedMarker) => {
  const existingPatchStart = source.indexOf(patchedMarker);
  if (existingPatchStart !== -1) {
    const existingPatchEnd = source.indexOf(endMarker, existingPatchStart);
    assert.notEqual(existingPatchEnd, -1, `Could not find patch end marker: ${endMarker}`);
    return `${source.slice(0, existingPatchStart)}${replacement.trimEnd()}\n\n${source.slice(existingPatchEnd)}`;
  }
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Could not find patch start marker: ${startMarker}`);
  assert.notEqual(end, -1, `Could not find patch end marker: ${endMarker}`);
  return `${source.slice(0, start)}${replacement.trimEnd()}\n\n${source.slice(end)}`;
};

const patchSection = (sourcePath, patchPath, startMarker, endMarker, patchedMarker) => {
  const source = readFileSync(sourcePath, "utf8");
  const patched = replaceSection(
    source,
    startMarker,
    endMarker,
    readFileSync(join(clientDirectory, "patches", patchPath), "utf8"),
    patchedMarker,
  );
  if (patched !== source) writeFileSync(sourcePath, patched);
};

const adapterPatchMarker = "Maintained compatibility patch for pouchdb-adapter-websql-core@7.0.0";
for (const [sourceName, patchName] of [
  ["index.js", "pouchdb-adapter-websql-core-changes.js"],
  ["index.es.js", "pouchdb-adapter-websql-core-changes.es.js"],
]) {
  patchSection(
    join(adapterDirectory, "lib", sourceName),
    patchName,
    "  api._changes = function (opts) {",
    "  api._close = function (callback) {",
    adapterPatchMarker,
  );
}

const utilsPatchMarker = "Maintained compatibility patch for the pouchdb-utils@7.0.0 dependency";
for (const [sourceName, patchName] of [
  ["index.js", "pouchdb-utils-native-changes-listener.js"],
  ["index-browser.js", "pouchdb-utils-native-changes-listener-browser.js"],
  ["index.es.js", "pouchdb-utils-native-changes-listener.js"],
  ["index-browser.es.js", "pouchdb-utils-native-changes-listener-browser.js"],
]) {
  patchSection(
    join(utilsDirectory, "lib", sourceName),
    patchName,
    "Changes.prototype.addListener = function (dbName, id, db, opts) {",
    "Changes.prototype.removeListener = function (dbName, id) {",
    utilsPatchMarker,
  );
}

console.info("Applied the maintained native SQLite changes pagination patch.");
