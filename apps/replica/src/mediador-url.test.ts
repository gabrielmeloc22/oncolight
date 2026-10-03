import { afterEach, describe, expect, it, vi } from "vitest";
import { mediadorBaseUrl } from "./mediador-url.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mediadorBaseUrl", () => {
  it("reads VITE_MEDIADOR_URL instead of always falling back to the page's own origin", () => {
    // jsdom's default window.location.origin happens to equal .env's configured value, so
    // asserting against that default would pass even if the env var were never read.
    vi.stubEnv("VITE_MEDIADOR_URL", "https://mediador-configurado.example");

    expect(mediadorBaseUrl()).toBe("https://mediador-configurado.example");
  });

  it("falls back to the page's own origin when nothing is configured", () => {
    vi.stubEnv("VITE_MEDIADOR_URL", undefined);

    expect(mediadorBaseUrl()).toBe(window.location.origin);
  });
});
