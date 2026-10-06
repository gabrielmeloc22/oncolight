import { keyFromPhrase, openText, unwrapKey } from "@multi-class-crdt/envelope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ITERATIONS, type Vault } from "../auth/vault.js";
import { BIP39_PT } from "./bip39-pt.js";
import { buildAdmission, generatePhrase } from "./phrase.js";

async function testVault(overrides: Partial<Vault> = {}): Promise<Vault> {
  const key = new Uint8Array(32);
  crypto.getRandomValues(key);
  return {
    actorId: "actor-aparelho-de-origem-da-admissao",
    actorName: "Fernanda Admissao Aparelho De Origem",
    workspaceKey: btoa(String.fromCharCode(...key)),
    epoch: 0,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("generatePhrase", () => {
  it("picks six words, each a real entry from the BIP-39 Portuguese list", () => {
    const words = generatePhrase().split(" ");
    expect(words).toHaveLength(6);
    for (const word of words) expect(BIP39_PT).toContain(word);
  });

  it("draws from exactly 2048 distinct words, the size the index mask depends on", () => {
    // A dropped line makes the mask 2046, silently halving the entropy per word
    // while every other phrase test stays green.
    expect(BIP39_PT).toHaveLength(2048);
    expect(new Set(BIP39_PT).size).toBe(2048);
  });

  it("is drawn fresh each time, not a fixed phrase", () => {
    const phrases = new Set(Array.from({ length: 20 }, () => generatePhrase()));
    expect(phrases.size).toBeGreaterThan(1);
  });
});

describe("buildAdmission", () => {
  it("never puts the workspace key in the code", async () => {
    const vault = await testVault();
    const { payload, phrase } = await buildAdmission(vault, "grant-1");

    expect(JSON.stringify(payload)).not.toContain(vault.workspaceKey);
    expect(phrase.split(" ")).toHaveLength(6);
  });

  it("opens with the spoken phrase and with nothing else", async () => {
    const vault = await testVault();
    const { payload, phrase } = await buildAdmission(vault, "grant-1");

    await expect(
      unwrapKey(
        payload.wrappedWorkspaceKey,
        await keyFromPhrase(phrase, payload.salt, DEFAULT_ITERATIONS),
      ),
    ).resolves.toBeDefined();
    await expect(
      unwrapKey(
        payload.wrappedWorkspaceKey,
        await keyFromPhrase(
          "frase errada completamente diferente",
          payload.salt,
          DEFAULT_ITERATIONS,
        ),
      ),
    ).rejects.toThrow();
  });

  it("carries the caller's grant, actor identity and epoch through untouched", async () => {
    const vault = await testVault({
      actorId: "actor-identidade-especifica-do-teste",
      actorName: "Carolina Identidade Especifica Do Teste",
      epoch: 3,
    });

    const { payload } = await buildAdmission(vault, "grant-especifico-deste-teste");

    expect(payload.actorId).toBe("actor-identidade-especifica-do-teste");
    expect(payload.actorName).toBe("Carolina Identidade Especifica Do Teste");
    expect(payload.epoch).toBe(3);
  });

  it("never puts the grant in the code either, so a photographed code cannot be redeemed", async () => {
    const vault = await testVault();

    const { payload, phrase } = await buildAdmission(vault, "grant-especifico-deste-teste");

    expect(JSON.stringify(payload)).not.toContain("grant-especifico-deste-teste");
    const spoken = await keyFromPhrase(phrase, payload.salt, DEFAULT_ITERATIONS);
    expect(await openText(payload.sealedGrant, spoken)).toBe("grant-especifico-deste-teste");
  });

  it("seals the grant so nothing but the spoken phrase opens it", async () => {
    const vault = await testVault();

    const { payload } = await buildAdmission(vault, "grant-1");

    const wrong = await keyFromPhrase("frase que ninguem falou", payload.salt, DEFAULT_ITERATIONS);
    await expect(openText(payload.sealedGrant, wrong)).rejects.toThrow();
  });

  it("points the new device at the same mediador this one already uses", async () => {
    // Distinct from jsdom's default origin, or a dropped env read would go unnoticed.
    vi.stubEnv("VITE_MEDIADOR_URL", "https://mediador-configurado.example");
    const vault = await testVault();

    const { payload } = await buildAdmission(vault, "grant-1");

    expect(payload.mediadorUrl).toBe("https://mediador-configurado.example");
  });

  it("draws a fresh phrase and salt on every admission, even for the same vault", async () => {
    const vault = await testVault();
    const first = await buildAdmission(vault, "grant-1");
    const second = await buildAdmission(vault, "grant-1");

    expect(first.phrase).not.toBe(second.phrase);
    expect(first.payload.salt).not.toBe(second.payload.salt);
  });
});
