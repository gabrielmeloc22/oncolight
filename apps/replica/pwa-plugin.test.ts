// @vitest-environment node
// Importing vite.config.ts pulls in esbuild transitively, which corrupts TextEncoder/Uint8Array under jsdom — this file opts into plain Node.
import { describe, expect, it } from "vitest";
import config from "./vite.config";

describe("vite.config", () => {
  it("wires vite-plugin-pwa so the build precaches the app shell", () => {
    const plugins = (config.plugins ?? []).flat(Infinity) as Array<{ name?: string } | undefined>;
    const pwaPlugin = plugins.find((plugin) => plugin?.name === "vite-plugin-pwa");

    expect(pwaPlugin).toBeDefined();
  });
});
