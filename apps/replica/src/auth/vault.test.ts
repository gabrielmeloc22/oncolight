import { beforeEach, describe, expect, it } from "vitest";
import { hasVault, openVault, readVault, sealVault } from "./vault.js";

// Same key vault.ts uses internally, to plant corrupted records directly into localStorage.
const STORAGE_KEY = "oncolight.cofre";

const content = {
  actorId: "actor-1",
  actorName: "Ana Carolina",
  workspaceKey: "fake-base64-key",
  epoch: 0,
};

// Low iterations only in tests; production uses 600 thousand.
const FAST = 1_000;

describe("vault", () => {
  it("opens with the right password", async () => {
    const sealed = await sealVault("good-password", content, FAST);
    expect(await openVault("good-password", sealed)).toEqual(content);
  });

  it("returns undefined with the wrong password, without comparing any hash", async () => {
    const sealed = await sealVault("good-password", content, FAST);
    expect(await openVault("bad-password", sealed)).toBeUndefined();
  });

  it("does not store the password hash or the plaintext content", async () => {
    const sealed = await sealVault("good-password", content, FAST);
    const serialized = JSON.stringify(sealed);
    expect(serialized).not.toContain("good-password");
    expect(serialized).not.toContain("actor-1");
    expect(serialized).not.toContain("Ana Carolina");
    expect(Object.keys(sealed).sort()).toEqual(["ct", "iterations", "iv", "salt", "v"]);
  });

  it("uses a fresh salt on every sealing", async () => {
    const a = await sealVault("same", content, FAST);
    const b = await sealVault("same", content, FAST);
    expect(a.salt).not.toBe(b.salt);
    expect(a.ct).not.toBe(b.ct);
  });

  it("does not open with tampered ciphertext", async () => {
    const sealed = await sealVault("good-password", content, FAST);
    const tampered = { ...sealed, ct: `${sealed.ct.slice(0, -4)}AAAA` };
    expect(await openVault("good-password", tampered)).toBeUndefined();
  });

  it("changing the password is a local re-wrap, no server involved", async () => {
    const sealed = await sealVault("old", content, FAST);
    const opened = await openVault("old", sealed);
    const resealed = await sealVault("new", opened!, FAST);
    expect(await openVault("new", resealed)).toEqual(content);
    expect(await openVault("old", resealed)).toBeUndefined();
  });

  it("rejects an absurd iteration count instead of freezing the thread", async () => {
    const sealed = await sealVault("good-password", content, FAST);
    const absurd = { ...sealed, iterations: 2 ** 31 };
    expect(await openVault("good-password", absurd)).toBeUndefined();
  });
});

describe("readVault and hasVault never crash or lock the user out", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("with nothing stored, there is no vault", () => {
    expect(readVault()).toBeUndefined();
    expect(hasVault()).toBe(false);
  });

  it("a corrupted record (not valid JSON) is treated as absent, does not throw", () => {
    localStorage.setItem(STORAGE_KEY, "this is not json{{{");
    expect(readVault()).toBeUndefined();
    expect(hasVault()).toBe(false);
  });

  it("a record with valid JSON but the wrong shape is treated as absent", () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({}));
    expect(readVault()).toBeUndefined();
    expect(hasVault()).toBe(false);
  });

  it("a record of an unknown version is treated as absent", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ v: 99, salt: "a", iv: "b", ct: "c", iterations: 1000 }),
    );
    expect(readVault()).toBeUndefined();
    expect(hasVault()).toBe(false);
  });

  // v1 keyed the payload in Portuguese; rejecting it avoids decrypting into all-undefined fields, sending the user to first-run setup instead.
  it("a v1 record is treated as absent, because its payload keys differ", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ v: 1, salt: "a", iv: "b", ct: "c", iterations: 1000 }),
    );
    expect(readVault()).toBeUndefined();
    expect(hasVault()).toBe(false);
  });

  it("a valid record is read back", async () => {
    const sealed = await sealVault("good-password", content, FAST);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sealed));
    expect(readVault()).toEqual(sealed);
    expect(hasVault()).toBe(true);
  });
});
