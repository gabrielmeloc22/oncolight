export type Keys = {
  readonly workspace: CryptoKey;
  content(scope: string): CryptoKey | undefined;
};

const AES_GCM = "AES-GCM";
const KEY_USAGES: KeyUsage[] = ["encrypt", "decrypt"];
const NONCE_BYTES = 12;

// Same cost as apps/replica/src/auth/vault.ts — one PBKDF2 iteration count for the whole codebase.
const PBKDF2_ITERATIONS = 600_000;

const encoder = new TextEncoder();

export async function generateKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: AES_GCM, length: 256 }, true, KEY_USAGES);
}

export async function keyFromPhrase(phrase: string, salt: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(phrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: encoder.encode(salt), iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    material,
    { name: AES_GCM, length: 256 },
    true,
    KEY_USAGES,
  );
}

export async function wrapKey(key: CryptoKey, under: CryptoKey): Promise<string> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  return sealBytes(raw, under);
}

export async function unwrapKey(wrapped: string, under: CryptoKey): Promise<CryptoKey> {
  const raw = await openBytes(wrapped, under);
  return crypto.subtle.importKey("raw", raw, AES_GCM, true, KEY_USAGES);
}

// Shared with envelope.ts: both wrap raw bytes under an AES-GCM key with a fresh nonce.
// Not part of the package's public surface — only `./index.ts`'s re-exports are.
export async function sealBytes(
  plaintext: Uint8Array<ArrayBuffer>,
  key: CryptoKey,
): Promise<string> {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: AES_GCM, iv: nonce }, key, plaintext),
  );
  const out = new Uint8Array(nonce.length + ciphertext.length);
  out.set(nonce, 0);
  out.set(ciphertext, nonce.length);
  return toBase64(out);
}

export async function openBytes(sealed: string, key: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = fromBase64(sealed);
  const nonce = bytes.slice(0, NONCE_BYTES);
  const ciphertext = bytes.slice(NONCE_BYTES);
  return new Uint8Array(await crypto.subtle.decrypt({ name: AES_GCM, iv: nonce }, key, ciphertext));
}

function toBase64(bytes: Uint8Array<ArrayBuffer>): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(encoded: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
}
