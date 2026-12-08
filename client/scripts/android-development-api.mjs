export const DEFAULT_ANDROID_DEVELOPMENT_API_URL = "https://local.worshipsync.net:5000/";

/** Resolve only development-specific overrides; the shared .env may describe production. */
export const resolveAndroidDevelopmentEnvironment = ({
  processEnvironment = process.env,
  modeEnvironment = {},
} = {}) => ({
  VITE_CAPACITOR_API_URL:
    processEnvironment.VITE_CAPACITOR_API_URL ??
    processEnvironment.WORSHIPSYNC_ANDROID_DEV_API_URL ??
    modeEnvironment.WORSHIPSYNC_ANDROID_DEV_API_URL ??
    DEFAULT_ANDROID_DEVELOPMENT_API_URL,
  VITE_API_ENVIRONMENT: processEnvironment.VITE_API_ENVIRONMENT ?? "development",
});
