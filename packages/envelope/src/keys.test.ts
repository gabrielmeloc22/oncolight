import { pbkdf2Sync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  generateKey,
  keyFromPhrase,
  openBlob,
  openBytes,
  sealBlob,
  sealBytes,
  unwrapKey,
  wrapKey,
} from "./keys.js";

// Fast, test-only cost — keyFromPhrase takes the real one as a parameter now, so the
// production value (apps/replica/src/auth/vault.ts) never has to live in this package.
const TEST_ITERATIONS = 10;

describe("generateKey", () => {
  it("produces a key usable for sealing and opening", async () => {
    const key = await generateKey();
    const sealed = await sealBytes(new TextEncoder().encode("hello"), key);
    const opened = await openBytes(sealed, key);
    expect(new TextDecoder().decode(opened)).toBe("hello");
  });

  it("mints a 256-bit AES-GCM key", async () => {
    const key = await generateKey();
    expect(key.algorithm).toEqual({ name: "AES-GCM", length: 256 });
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
    const a = await keyFromPhrase("palavra-secreta", "sal-1", TEST_ITERATIONS);
    const b = await keyFromPhrase("palavra-secreta", "sal-1", TEST_ITERATIONS);

    const sealed = await sealBytes(new TextEncoder().encode("ping"), a);
    const opened = await openBytes(sealed, b);
    expect(new TextDecoder().decode(opened)).toBe("ping");
  });

  it("derives a different key for a different phrase", async () => {
    const a = await keyFromPhrase("palavra-secreta", "sal-1", TEST_ITERATIONS);
    const b = await keyFromPhrase("outra-palavra", "sal-1", TEST_ITERATIONS);

    const sealed = await sealBytes(new TextEncoder().encode("ping"), a);
    await expect(openBytes(sealed, b)).rejects.toThrow();
  });

  it("derives a different key for a different salt", async () => {
    const a = await keyFromPhrase("palavra-secreta", "sal-1", TEST_ITERATIONS);
    const b = await keyFromPhrase("palavra-secreta", "sal-2", TEST_ITERATIONS);

    const sealed = await sealBytes(new TextEncoder().encode("ping"), a);
    await expect(openBytes(sealed, b)).rejects.toThrow();
  });

  it("derives a different key for a different iteration count", async () => {
    const a = await keyFromPhrase("palavra-secreta", "sal-1", TEST_ITERATIONS);
    const b = await keyFromPhrase("palavra-secreta", "sal-1", TEST_ITERATIONS + 1);

    const sealed = await sealBytes(new TextEncoder().encode("ping"), a);
    await expect(openBytes(sealed, b)).rejects.toThrow();
  });

  it("derives a 256-bit AES-GCM key", async () => {
    const key = await keyFromPhrase("palavra-secreta", "sal-1", TEST_ITERATIONS);
    expect(key.algorithm).toEqual({ name: "AES-GCM", length: 256 });
  });

  // An independent oracle (Node's own pbkdf2, not Web Crypto) catches a silent hash, iteration
  // or key-length downgrade that two calls to the same (changed) keyFromPhrase would agree on.
  it("derives bytes matching an independent PBKDF2-SHA256 computation", async () => {
    const key = await keyFromPhrase("palavra-secreta", "sal-1", TEST_ITERATIONS);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));

    const expected = pbkdf2Sync("palavra-secreta", "sal-1", TEST_ITERATIONS, 32, "sha256");
    expect(raw).toEqual(new Uint8Array(expected));
  });
});

/**
 * A browser refuses `{ additionalData: undefined }` on an AES-GCM call with
 * "AeadParams: additionalData: Not a BufferSource". Node accepts it, so the real
 * runtime here cannot catch the difference and this stands in for the stricter
 * contract. It shipped once: every inner seal took the no-AAD path, so nothing
 * could sync in a browser while this suite stayed green.
 */
describe("under a browser's stricter AEAD rules", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function rejectValuelessAad(method: "encrypt" | "decrypt"): void {
    const real = crypto.subtle[method].bind(crypto.subtle);
    vi.spyOn(crypto.subtle, method).mockImplementation((algo, key, data) => {
      if (
        typeof algo === "object" &&
        "additionalData" in algo &&
        (algo as AesGcmParams).additionalData === undefined
      ) {
        throw new TypeError(`AeadParams: additionalData: Not a BufferSource`);
      }
      return real(algo as AlgorithmIdentifier, key, data as BufferSource);
    });
  }

  it("round-trips with no additional data", async () => {
    rejectValuelessAad("encrypt");
    rejectValuelessAad("decrypt");
    const key = await generateKey();

    const sealed = await sealBytes(new TextEncoder().encode("sem dados autenticados"), key);

    expect(new TextDecoder().decode(await openBytes(sealed, key))).toBe("sem dados autenticados");
  });

  it("still binds additional data when there is some", async () => {
    rejectValuelessAad("encrypt");
    rejectValuelessAad("decrypt");
    const key = await generateKey();
    const aad = new TextEncoder().encode("op-1");

    const sealed = await sealBytes(new TextEncoder().encode("corpo"), key, aad);

    expect(new TextDecoder().decode(await openBytes(sealed, key, aad))).toBe("corpo");
    await expect(openBytes(sealed, key)).rejects.toThrow();
  });
});

describe("sealBlob / openBlob", () => {
  /** A photograph's worth of bytes, which is what this pair exists for. */
  function photograph(size = 300_000): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(size);
    crypto.getRandomValues(bytes.subarray(0, 65_536));
    return bytes;
  }

  it("gives the bytes back under the same key", async () => {
    const key = await generateKey();
    const original = photograph(4096);

    const opened = await openBlob(await sealBlob(original, key), key);

    expect(opened).toEqual(original);
  });

  it("spends nothing on text, unlike the base64 pair beside it", async () => {
    const key = await generateKey();
    const original = photograph();

    const sealed = await sealBlob(original, key);

    // Nonce and tag only. The base64 form of the same bytes costs a third more,
    // which on one volume of photographs is the difference that matters.
    expect(sealed.byteLength).toBe(original.byteLength + 28);
    expect((await sealBytes(original, key)).length).toBeGreaterThan(original.byteLength * 1.3);
  });

  it("refuses a photograph sealed under another patient's key", async () => {
    const mine = await generateKey();
    const theirs = await generateKey();

    const sealed = await sealBlob(photograph(1024), mine);

    await expect(openBlob(sealed, theirs)).rejects.toThrow();
  });

  it("refuses bytes that were altered in storage or in transit", async () => {
    const key = await generateKey();
    const sealed = await sealBlob(photograph(1024), key);
    const tampered = new Uint8Array(sealed);
    const last = tampered.length - 1;
    tampered[last] = (tampered[last] ?? 0) ^ 0xff;

    await expect(openBlob(tampered, key)).rejects.toThrow();
  });

  it("binds the name it is stored under, so one photograph cannot stand in for another", async () => {
    const key = await generateKey();
    const name = new TextEncoder().encode("a".repeat(64));
    const other = new TextEncoder().encode("b".repeat(64));

    const sealed = await sealBlob(photograph(1024), key, name);

    await expect(openBlob(sealed, key, other)).rejects.toThrow();
    await expect(openBlob(sealed, key, name)).resolves.toBeInstanceOf(Uint8Array);
  });

  it("still reads what the base64 pair sealed, since both share one layout", async () => {
    const key = await generateKey();
    const original = photograph(2048);

    const opened = await openBytes(await sealBytes(original, key), key);

    expect(opened).toEqual(original);
  });
});
