import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
// From "vitest/config", not "vite": only this version types the `test` block.
import { defineConfig } from "vitest/config";

// Two directories up from this file's URL, not process.cwd(), so it's correct however this config is invoked.
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig({
  // envDir points at the repo root so one .env configures both this app and the mediador; left default, VITE_MEDIADOR_URL would silently fall back to the dev server.
  envDir: repoRoot,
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
