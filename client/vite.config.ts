import { defineConfig, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import { VitePWA } from "vite-plugin-pwa";
import { resolve } from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const configDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => {
  const isDev = mode === "development";
  const isHerokuBuild = mode === "heroku";
  const isCapacitorBuild = mode === "capacitor" || mode === "capacitor-development";
  const isCapacitorDevelopmentBuild = mode === "capacitor-development";
  const enableSentryUpload =
    !isHerokuBuild && Boolean(process.env.SENTRY_AUTH_TOKEN);

  const plugins: PluginOption[] = [react()];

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
      sourcemap: !isHerokuBuild,
      outDir: isCapacitorBuild ? "dist-capacitor" : "dist",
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
