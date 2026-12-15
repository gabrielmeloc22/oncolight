import { afterEach, describe, expect, it, vi } from "vitest";
import type { Vault } from "../auth/vault.js";
import { buildAdmission, parseAdmission } from "./admission.js";

function testVault(overrides: Partial<Vault> = {}): Vault {
  const key = new Uint8Array(32);
  crypto.getRandomValues(key);
  return {
    actorId: "actor-de-quem-convida-neste-teste",
    actorName: "Helena Que Convida",
    workspaceKey: btoa(String.fromCharCode(...key)),
    epoch: 3,
    mediadorToken: "tok-de-quem-convida",
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("buildAdmission", () => {
  it("carries the key to the record and the grant that redeems it", () => {
    const vault = testVault();
    const payload = buildAdmission(vault, "grant-deste-teste");

    expect(payload.workspaceKey).toBe(vault.workspaceKey);
    expect(payload.grant).toBe("grant-deste-teste");
  });

  it("carries who is admitting and under which epoch, so the joining device can be them", () => {
    const vault = testVault({
      actorId: "actor-especifico",
      actorName: "Nome Especifico",
      epoch: 7,
    });
    const payload = buildAdmission(vault, "grant-1");

    expect(payload.actorId).toBe("actor-especifico");
    expect(payload.actorName).toBe("Nome Especifico");
    expect(payload.epoch).toBe(7);
  });

  it("names the mediador this device itself answers to, not the joining device's default", () => {
    vi.stubEnv("VITE_MEDIADOR_URL", "https://mediador-do-ambiente.example");
    const payload = buildAdmission(
      testVault({ mediadorUrl: "https://mediador-deste-vault.example" }),
      "grant-1",
    );

    expect(payload.mediadorUrl).toBe("https://mediador-deste-vault.example");
  });

  it("falls back to the configured mediador when the vault names none", () => {
    vi.stubEnv("VITE_MEDIADOR_URL", "https://mediador-do-ambiente.example");
    const payload = buildAdmission(testVault(), "grant-1");

    expect(payload.mediadorUrl).toBe("https://mediador-do-ambiente.example");
  });
});

describe("parseAdmission", () => {
  it("reads back what buildAdmission wrote", () => {
    const payload = buildAdmission(testVault(), "grant-1");

    expect(parseAdmission(JSON.stringify(payload))).toEqual(payload);
  });

  it("refuses anything that is not JSON, which is most of what a camera sees", () => {
    expect(parseAdmission("https://example.com")).toBeUndefined();
    expect(parseAdmission("")).toBeUndefined();
  });

  it("refuses a payload with no grant, which would register nothing", () => {
    const { grant, ...withoutGrant } = buildAdmission(testVault(), "grant-1");

    expect(parseAdmission(JSON.stringify(withoutGrant))).toBeUndefined();
  });

  it("refuses a payload with no workspace key, which would open nothing", () => {
    const { workspaceKey, ...withoutKey } = buildAdmission(testVault(), "grant-1");

    expect(parseAdmission(JSON.stringify(withoutKey))).toBeUndefined();
  });

  it("refuses an epoch that arrived as text, since it is compared as a number", () => {
    const payload = { ...buildAdmission(testVault(), "grant-1"), epoch: "3" };

    expect(parseAdmission(JSON.stringify(payload))).toBeUndefined();
  });
});
