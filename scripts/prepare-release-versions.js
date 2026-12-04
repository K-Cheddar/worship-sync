import fs from "node:fs";
import path from "node:path";

const readJson = (filePath) => JSON.parse(fs.readFileSync(filePath, "utf8"));
const writeJson = (filePath, value) =>
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");

function preparePackageVersion(cwd, packageDirectory, version) {
  const packagePath = path.join(cwd, packageDirectory, "package.json");
  const lockPath = path.join(cwd, packageDirectory, "package-lock.json");
  const packageJson = readJson(packagePath);
  const packageLock = readJson(lockPath);

  packageJson.version = version;
  delete packageJson._id;
  packageLock.version = version;
  if (packageLock.packages?.[""]) packageLock.packages[""].version = version;

  writeJson(packagePath, packageJson);
  writeJson(lockPath, packageLock);
}

/** Keep the server, client, lockfiles, and client runtime version on one release. */
export function prepareReleaseVersions(_pluginConfig, context) {
  const version = context.nextRelease?.version;
  if (!version) return;

  preparePackageVersion(context.cwd, ".", version);
  preparePackageVersion(context.cwd, "client", version);
  writeJson(path.join(context.cwd, "client", "src", "version.json"), { version });
}
