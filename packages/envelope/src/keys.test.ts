import { describe, expect, it } from "vitest";
import { generateKey, keyFromPhrase, openBytes, sealBytes, unwrapKey, wrapKey } from "./keys.js";

describe("generateKey", () => {
  it("produces a key usable for sealing and opening", async () => {
    const key = await generateKey();
    const sealed = await sealBytes(new TextEncoder().encode("hello"), key);
    const opened = await openBytes(sealed, key);
    expect(new TextDecoder().decode(opened)).toBe("hello");
  });
});

describe("wrapKey / unwrapKey", () => {
  it("round-trips a key through another key", async () => {
    const content = await generateKey();
    const workspace = await generateKey();

    const wrapped = await wrapKey(content, workspace);
    const unwrapped = await unwrapKey(wrapped, workspace);

    const sealed = await sealBytes(new TextEncoder().encode("evolução clínica"), content);
    const opened = await openBytes(sealed, unwrapped);
    expect(new TextDecoder().decode(opened)).toBe("evolução clínica");
  });

  it("refuses a wrapped key opened under the wrong key", async () => {
    const content = await generateKey();
    const workspace = await generateKey();
    const other = await generateKey();

    const wrapped = await wrapKey(content, workspace);
    await expect(unwrapKey(wrapped, other)).rejects.toThrow();
  });
});

describe("keyFromPhrase", () => {
  it("derives the same key from the same phrase and salt", async () => {
    const a = await keyFromPhrase("palavra-secreta", "sal-1");
    const b = await keyFromPhrase("palavra-secreta", "sal-1");

    const sealed = await sealBytes(new TextEncoder().encode("ping"), a);
    const opened = await openBytes(sealed, b);
    expect(new TextDecoder().decode(opened)).toBe("ping");
  });

  it("derives a different key for a different phrase", async () => {
    const a = await keyFromPhrase("palavra-secreta", "sal-1");
    const b = await keyFromPhrase("outra-palavra", "sal-1");

    const sealed = await sealBytes(new TextEncoder().encode("ping"), a);
    await expect(openBytes(sealed, b)).rejects.toThrow();
  });

  it("derives a different key for a different salt", async () => {
    const a = await keyFromPhrase("palavra-secreta", "sal-1");
    const b = await keyFromPhrase("palavra-secreta", "sal-2");

    const sealed = await sealBytes(new TextEncoder().encode("ping"), a);
    await expect(openBytes(sealed, b)).rejects.toThrow();
  });
});
