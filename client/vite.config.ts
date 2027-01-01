import { defineConfig, loadEnv, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import { VitePWA } from "vite-plugin-pwa";
import { resolve } from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { resolveCapacitorBuildOutputDirectory } from "./scripts/capacitor-build-staging.mjs";
import { resolveAndroidDevelopmentEnvironment } from "./scripts/android-development-api.mjs";
import { requireAndroidReleaseCertificateSha256 } from "./scripts/android-release-certificate.mjs";

const configDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => {
  const isProductionCapacitorBuild = mode === "capacitor";
  const isDev = mode === "development";
  const isHerokuBuild = mode === "heroku";
  const isCapacitorBuild = mode === "capacitor" || mode === "capacitor-development";
  const isCapacitorDevelopmentBuild = mode === "capacitor-development";
  if (isHerokuBuild) {
    const herokuEnvironment = loadEnv(mode, configDir, "VITE_");
    process.env.VITE_ANDROID_RELEASE_CERT_SHA256 = requireAndroidReleaseCertificateSha256(
      process.env.VITE_ANDROID_RELEASE_CERT_SHA256 ?? herokuEnvironment.VITE_ANDROID_RELEASE_CERT_SHA256,
    );
  }
  if (isProductionCapacitorBuild) {
    // A local .env.local may set NODE_ENV for web development. Do not let that
    // turn a release APK build into a development bundle or leak its web API URL.
    process.env.NODE_ENV = "production";
    process.env.VITE_API_BASE_PATH = "/";
    process.env.VITE_ELECTRON_API_URL = "";
  }
  if (isCapacitorDevelopmentBuild) {
    const modeEnvironment = loadEnv(mode, configDir, "WORSHIPSYNC_ANDROID_DEV_API_URL");
    const developmentEnvironment = resolveAndroidDevelopmentEnvironment({
      processEnvironment: process.env,
      modeEnvironment,
    });
    process.env.VITE_CAPACITOR_API_URL = developmentEnvironment.VITE_CAPACITOR_API_URL;
    process.env.VITE_API_ENVIRONMENT = developmentEnvironment.VITE_API_ENVIRONMENT;
  }
  const enableSentryUpload =
    !isHerokuBuild && Boolean(process.env.SENTRY_AUTH_TOKEN);

  const plugins: PluginOption[] = [
    react(),
    {
      name: "worshipsync-development-media-origin",
      transformIndexHtml(html) {
        if (!isDev && !isCapacitorDevelopmentBuild) return html;
        return html.replace(
          "media-src 'self' blob: media-cache: worshipsync-media:",
          "media-src 'self' blob: media-cache: worshipsync-media: https://local.worshipsync.net:5000",
        );
      },
    },
  ];

  if (enableSentryUpload) {
    plugins.push(
      sentryVitePlugin({
        authToken: process.env.SENTRY_AUTH_TOKEN,
        org: "worshipsync",
        project: "javascript-react",
      }),
    );
  }

  if (!isCapacitorBuild) {
    plugins.push(
      VitePWA({
        strategies: "injectManifest",
        srcDir: "src",
        filename: "service-worker.ts",
        injectManifest: {
          maximumFileSizeToCacheInBytes: 7 * 1024 * 1024, // 7 MiB (main bundle is over 5 MiB)
        },
      }),
    );
  }

  return {
    root: ".",
    base: "/",
    build: {
      // Production APKs must not package source maps that can retain local
      // development hostnames and diagnostic source. Capacitor development
      // builds keep maps available for local debugging.
      sourcemap: !isHerokuBuild && mode !== "capacitor",
      outDir: isCapacitorBuild
        ? resolveCapacitorBuildOutputDirectory(mode)
        : "dist",
      rollupOptions: {
        input: {
          index: resolve(configDir, "index.html"),
        },
      },
      commonjsOptions: {
        include: [/pouchdb/, /node_modules/],
        transformMixedEsModules: true,
        esmExternals: true,
      },
    },
    optimizeDeps: {
      // PouchDB subclasses Node's EventEmitter; Vite must resolve a real `events`
      // constructor (see apache/pouchdb#9078, #9118).
      include: ["pouchdb-browser", "events"],
      esbuildOptions: {
        define: isCapacitorBuild ? { global: "globalThis" } : {},
      },
    },
    define: isCapacitorBuild ? { global: "globalThis" } : {},
    plugins,
    server: isDev
      ? {
          host: "local.worshipsync.net",
          port: 3001,
          https: {
            key: fs.readFileSync("./local.worshipsync.net-key.pem"),
            cert: fs.readFileSync("./local.worshipsync.net.pem"),
          },
        }
      : undefined,
    resolve: {
      dedupe: ["events"],
      alias: {
        "@/": resolve(configDir, "./src"),
        "@/utils": resolve(configDir, "./src/utils"),
        "@/components": resolve(configDir, "./src/components"),
        "@/containers": resolve(configDir, "./src/containers"),
        "@/pages": resolve(configDir, "./src/pages"),
        "@/context": resolve(configDir, "./src/context"),
        "@/hooks": resolve(configDir, "./src/hooks"),
      },
    },
  };
});
