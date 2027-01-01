import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { prepareReleaseVersions } from "./prepare-release-versions.js";
import releaseConfig from "../release.config.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function removeOwnedTemporaryDirectory(target, parent, expectedPrefix) {
  const resolvedParent = path.resolve(parent);
  const resolvedTarget = path.resolve(target);
  const relativeTarget = path.relative(resolvedParent, resolvedTarget);
  assert.ok(
    relativeTarget && relativeTarget !== ".." &&
      !relativeTarget.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeTarget)
  );
  assert.ok(path.basename(resolvedTarget).startsWith(expectedPrefix));
  fs.rmSync(resolvedTarget, { recursive: true, force: true });
}

test("release preparation updates both package manifests, lockfile roots, and client version.json", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "worshipsync-release-versions-"));
  t.after(() => removeOwnedTemporaryDirectory(cwd, os.tmpdir(), "worshipsync-release-versions-"));

  for (const directory of [".", "client"]) {
    const base = path.join(cwd, directory);
    writeJson(path.join(base, "package.json"), {
      name: directory === "." ? "worship-sync-server" : "worship-sync-client",
      version: "2.41.2",
      private: true,
    });
    writeJson(path.join(base, "package-lock.json"), {
      name: directory === "." ? "worship-sync-server" : "worship-sync-client",
      version: "2.41.2",
      lockfileVersion: 3,
      packages: { "": { version: "2.41.2" } },
    });
  }
  writeJson(path.join(cwd, "client", "src", "version.json"), { version: "2.41.2" });

  prepareReleaseVersions({}, { cwd, nextRelease: { version: "2.42.0" } });

  for (const directory of [".", "client"]) {
    const base = path.join(cwd, directory);
    assert.equal(JSON.parse(fs.readFileSync(path.join(base, "package.json"), "utf8")).version, "2.42.0");
    const lock = JSON.parse(fs.readFileSync(path.join(base, "package-lock.json"), "utf8"));
    assert.equal(lock.version, "2.42.0");
    assert.equal(lock.packages[""].version, "2.42.0");
  }
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(cwd, "client", "src", "version.json"), "utf8")).version,
    "2.42.0"
  );
});

test("release configuration keeps npm registry publication out of its configured plugins", () => {
  const configuredPlugins = releaseConfig.plugins.map((plugin) =>
    Array.isArray(plugin) ? plugin[0] : typeof plugin === "string" ? plugin : "custom"
  );

  assert.equal(configuredPlugins.filter((plugin) => plugin === "@semantic-release/npm").length, 0);
  assert.equal(configuredPlugins.at(-1), "@semantic-release/github");
  const versionPlugin = releaseConfig.plugins.find(
    (plugin) => !Array.isArray(plugin) && typeof plugin === "object" && plugin.prepare
  );
  assert.equal(typeof versionPlugin?.prepare, "function");

  const gitPlugin = releaseConfig.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === "@semantic-release/git");
  assert.deepEqual(gitPlugin[1].assets, [
    "package.json",
    "package-lock.json",
    "client/package.json",
    "client/package-lock.json",
    "client/src/version.json",
    "CHANGELOG.md",
  ]);
  assert.equal(gitPlugin[1].message, "chore(release): ${nextRelease.version} [skip ci]");

  for (const packagePath of ["../package.json", "../client/package.json"]) {
    const packageJson = JSON.parse(fs.readFileSync(new URL(packagePath, import.meta.url), "utf8"));
    for (const lifecycle of ["preversion", "version", "postversion"]) {
      assert.equal(packageJson.scripts?.[lifecycle], undefined, `${packageJson.name} defines npm ${lifecycle}`);
    }
  }
});

test("release and no-release outputs work in an isolated local Git fixture", (t) => {
  const fixtureParent = fs.mkdtempSync(path.join(repositoryRoot, ".tmp-phase8a1-release-fixture-"));
  t.after(() => removeOwnedTemporaryDirectory(fixtureParent, repositoryRoot, ".tmp-phase8a1-release-fixture-"));

  const cwd = path.join(fixtureParent, "worktree");
  const remote = path.join(fixtureParent, "remote.git");
  fs.mkdirSync(cwd);

  const run = (command, args, options = {}) => {
    const result = spawnSync(command, args, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      ...options,
    });
    assert.equal(result.status, 0, `${command} ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`);
    return result.stdout.trim();
  };
  const writeJsonAt = (filePath, value) => writeJson(path.join(cwd, filePath), value);

  run("git", ["init", "--bare", remote], { cwd: fixtureParent });
  run("git", ["init", "--initial-branch=master", cwd], { cwd: fixtureParent });
  run("git", ["config", "user.name", "Release Fixture"]);
  run("git", ["config", "user.email", "release-fixture@example.invalid"]);

  for (const directory of [".", "client"]) {
    const name = directory === "." ? "worship-sync-server" : "worship-sync-client";
    writeJsonAt(path.join(directory, "package.json"), { name, version: "1.0.0", private: true });
    writeJsonAt(path.join(directory, "package-lock.json"), {
      name,
      version: "1.0.0",
      lockfileVersion: 3,
      requires: true,
      packages: { "": { name, version: "1.0.0" } },
    });
  }
  writeJsonAt("client/src/version.json", { version: "1.0.0" });
  fs.writeFileSync(path.join(cwd, "README.md"), "# Controlled release fixture\n", "utf8");

  const prepareVersionsUrl = pathToFileURL(path.join(repositoryRoot, "scripts", "prepare-release-versions.js"));
  fs.writeFileSync(
    path.join(cwd, "release.config.js"),
    `import { prepareReleaseVersions } from ${JSON.stringify(prepareVersionsUrl.href)};\n` +
      `export default { branches: ["master"], plugins: [\n` +
      `  "@semantic-release/commit-analyzer",\n` +
      `  "@semantic-release/release-notes-generator",\n` +
      `  "@semantic-release/changelog",\n` +
      `  { prepare: prepareReleaseVersions },\n` +
      `  ["@semantic-release/git", { assets: ["package.json", "package-lock.json", "client/package.json", "client/package-lock.json", "client/src/version.json", "CHANGELOG.md"], message: "chore(release): \${nextRelease.version} [skip ci]" }],\n` +
      `  "./fixture-publisher.js",\n` +
      `] };\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(cwd, "fixture-publisher.js"),
    `import fs from "node:fs";\nimport path from "node:path";\n` +
      `export async function publish(_pluginConfig, context) {\n` +
      `  fs.writeFileSync(path.join(context.cwd, ".fixture-publisher-called"), context.nextRelease.gitTag);\n` +
      `  return { name: "local fixture publisher", url: "https://example.invalid/" + context.nextRelease.gitTag };\n` +
      `}\n`,
    "utf8"
  );

  run("git", ["add", "."]);
  run("git", ["commit", "-m", "chore: fixture baseline"]);
  run("git", ["tag", "v1.0.0"]);
  run("git", ["remote", "add", "origin", remote]);
  run("git", ["push", "--set-upstream", "origin", "master", "--tags"]);

  fs.writeFileSync(path.join(cwd, "README.md"), "# Controlled release fixture\n\nRelease change.\n", "utf8");
  run("git", ["add", "README.md"]);
  run("git", ["commit", "-m", "feat: controlled release fixture"]);

  const releaseOutput = path.join(fixtureParent, "release-output.txt");
  const releaseEnv = {
    ...process.env,
    CI: "true",
    GITHUB_ACTIONS: "true",
    GITHUB_REF: "refs/heads/master",
    GITHUB_REF_NAME: "master",
    GITHUB_REPOSITORY: "example/worshipsync-release-fixture",
    GITHUB_OUTPUT: releaseOutput,
  };
  run(process.execPath, [path.join(repositoryRoot, "scripts", "semantic-release-with-outputs.js")], {
    env: releaseEnv,
  });

  assert.equal(fs.readFileSync(releaseOutput, "utf8"), "published=true\nversion=1.1.0\ntag=v1.1.0\n");
  assert.equal(fs.readFileSync(path.join(cwd, ".fixture-publisher-called"), "utf8"), "v1.1.0");
  for (const directory of [".", "client"]) {
    const base = path.join(cwd, directory);
    assert.equal(JSON.parse(fs.readFileSync(path.join(base, "package.json"), "utf8")).version, "1.1.0");
    const lock = JSON.parse(fs.readFileSync(path.join(base, "package-lock.json"), "utf8"));
    assert.equal(lock.version, "1.1.0");
    assert.equal(lock.packages[""].version, "1.1.0");
    const committedLock = JSON.parse(run("git", ["show", `v1.1.0:${path.posix.join(directory, "package-lock.json")}`]));
    assert.equal(committedLock.packages[""].version, "1.1.0");
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, "client/src/version.json"), "utf8")).version, "1.1.0");
  assert.equal(run("git", ["log", "-1", "--pretty=%s"]), "chore(release): 1.1.0 [skip ci]");
  assert.equal(run("git", ["describe", "--tags", "--exact-match"]), "v1.1.0");

  fs.writeFileSync(path.join(cwd, "README.md"), "# Controlled release fixture\n\nDocumentation only.\n", "utf8");
  run("git", ["add", "README.md"]);
  run("git", ["commit", "-m", "docs: no release fixture"]);

  const noReleaseOutput = path.join(fixtureParent, "no-release-output.txt");
  run(process.execPath, [path.join(repositoryRoot, "scripts", "semantic-release-with-outputs.js")], {
    env: { ...releaseEnv, GITHUB_OUTPUT: noReleaseOutput },
  });
  assert.equal(fs.readFileSync(noReleaseOutput, "utf8"), "published=false\nversion=\ntag=\n");
  assert.equal(run("git", ["tag", "--list"]), "v1.0.0\nv1.1.0");
});
