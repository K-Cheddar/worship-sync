export const CAPACITOR_PRODUCTION_ASSET_DIRECTORY = "dist-capacitor";
export const CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY = "dist-capacitor-development";

export const resolveCapacitorBuildOutputDirectory = (mode) => {
  if (mode === "capacitor-development") return CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY;
  if (mode === "capacitor") return CAPACITOR_PRODUCTION_ASSET_DIRECTORY;
  return "dist";
};

export const resolveCapacitorWebDirectory = (environment = process.env) => {
  const requestedDirectory = String(environment.CAPACITOR_WEB_DIR ?? "").trim();
  if (!requestedDirectory) return CAPACITOR_PRODUCTION_ASSET_DIRECTORY;
  if (
    requestedDirectory !== CAPACITOR_PRODUCTION_ASSET_DIRECTORY &&
    requestedDirectory !== CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY
  ) {
    throw new Error(
      `CAPACITOR_WEB_DIR must be ${CAPACITOR_PRODUCTION_ASSET_DIRECTORY} or ${CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY}.`,
    );
  }
  return requestedDirectory;
};
