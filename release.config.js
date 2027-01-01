import { prepareReleaseVersions } from "./scripts/prepare-release-versions.js";

export default {
  branches: ["master"],
  plugins: [
    "@semantic-release/commit-analyzer",
    "@semantic-release/release-notes-generator",
    "@semantic-release/changelog",
    { prepare: prepareReleaseVersions },
    [
      "@semantic-release/git",
      {
        assets: [
          "package.json",
          "package-lock.json",
          "client/package.json",
          "client/package-lock.json",
          "client/src/version.json",
          "CHANGELOG.md",
        ],
        message: "chore(release): ${nextRelease.version} [skip ci]",
      },
    ],
    "@semantic-release/github",
  ],
};
