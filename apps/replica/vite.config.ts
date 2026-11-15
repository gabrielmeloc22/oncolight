import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
// From "vitest/config", not "vite": only this version types the `test` block.
import { defineConfig } from "vitest/config";

// Two directories up from this file's URL, not process.cwd(), so it's correct however this config is invoked.
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

// Read rather than imported: a JSON import would need resolveJsonModule across
// every consumer of this config, and the version belongs to the package anyway.
const { version } = JSON.parse(
  readFileSync(fileURLToPath(new URL("./package.json", import.meta.url)), "utf8"),
) as { readonly version: string };

// Year and month of the build, so the About screen can name a build without a
// value anyone has to remember to bump by hand.
const buildStamp = new Date().toISOString().slice(0, 7).replace("-", ".");

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __APP_BUILD__: JSON.stringify(buildStamp),
  },
  // envDir points at the repo root so one .env configures both this app and the mediador; left default, VITE_MEDIADOR_URL would silently fall back to the dev server.
  envDir: repoRoot,
  resolve: {
    alias: Object.fromEntries(
      ["html2canvas", "canvg", "dompurify"].map((optional) => [
        optional,
        fileURLToPath(new URL("./src/jspdf-unused.ts", import.meta.url)),
      ]),
    ),
  },
  plugins: [
    react(),
    tailwindcss(),
    // Precaches the app shell only — data sync runs through the exchange client, not the service worker.
    VitePWA({
      registerType: "autoUpdate",
      manifest: {
        name: "OncoLight",
        short_name: "OncoLight",
        lang: "pt-BR",
        theme_color: "#7C5CC4",
        background_color: "#F5F1FC",
        display: "standalone",
        icons: [
          {
            src: "icons/icon-192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "icons/icon-512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "icons/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
    }),
  ],
  // Vite rejects unrecognized Host headers, which a tunnel's hostname always is; both server and preview need this since the PWA test runs against preview.
  server: { allowedHosts: true },
  preview: { allowedHosts: true },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
  },
});
