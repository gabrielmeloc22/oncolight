export type Keys = {
  readonly workspace: CryptoKey;
  content(scope: string): CryptoKey | undefined;
};

const AES_GCM = "AES-GCM";
const KEY_USAGES: KeyUsage[] = ["encrypt", "decrypt"];
const NONCE_BYTES = 12;

export const encoder = new TextEncoder();

export async function generateKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: AES_GCM, length: 256 }, true, KEY_USAGES);
}

// `iterations` is the caller's to supply — apps/replica/src/auth/vault.ts already owns that
// number, so it lives in exactly one place instead of risking two costs drifting apart.
export async function keyFromPhrase(
  phrase: string,
  salt: string,
  iterations: number,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(phrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: encoder.encode(salt), iterations, hash: "SHA-256" },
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
// Kept out of `./index.ts`'s re-exports — the package's public surface by convention, not
// by enforcement. `additionalData` is authenticated but not encrypted: a mismatch at open
// time fails the same way tampered ciphertext does.
/**
 * Omits `additionalData` entirely when there is none. Browsers reject the key
 * present with an undefined value ("additionalData: Not a BufferSource");
 * Node accepts it, so a test runtime cannot catch the difference.
 */
function aeadParams(nonce: Uint8Array<ArrayBuffer>, additionalData?: Uint8Array<ArrayBuffer>) {
  return additionalData === undefined
    ? { name: AES_GCM, iv: nonce }
    : { name: AES_GCM, iv: nonce, additionalData };
}

/**
 * Nonce followed by ciphertext, as bytes. Public because a photograph is sealed
 * under a patient's key and then stored and moved as it is: base64 would spend
 * a third of a volume, and of a hospital's upload, on text nothing reads.
 */
export async function sealBlob(
  plaintext: Uint8Array<ArrayBuffer>,
  key: CryptoKey,
  additionalData?: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(aeadParams(nonce, additionalData), key, plaintext),
  );
  const out = new Uint8Array(nonce.length + ciphertext.length);
  out.set(nonce, 0);
  out.set(ciphertext, nonce.length);
  return out;
}

export async function openBlob(
  sealed: Uint8Array<ArrayBuffer>,
  key: CryptoKey,
  additionalData?: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const nonce = sealed.slice(0, NONCE_BYTES);
  const ciphertext = sealed.slice(NONCE_BYTES);
  return new Uint8Array(
    await crypto.subtle.decrypt(aeadParams(nonce, additionalData), key, ciphertext),
  );
}

export async function sealBytes(
  plaintext: Uint8Array<ArrayBuffer>,
  key: CryptoKey,
  additionalData?: Uint8Array<ArrayBuffer>,
): Promise<string> {
  return toBase64(await sealBlob(plaintext, key, additionalData));
}

/** A short secret, sealed under a key the recipient derives rather than receives. */
export async function sealText(plaintext: string, key: CryptoKey): Promise<string> {
  return sealBytes(encoder.encode(plaintext), key);
}

export async function openText(sealed: string, key: CryptoKey): Promise<string> {
  return new TextDecoder().decode(await openBytes(sealed, key));
}

export async function openBytes(
  sealed: string,
  key: CryptoKey,
  additionalData?: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  return openBlob(fromBase64(sealed), key, additionalData);
}

// Chunked: spreading the whole array into String.fromCharCode blows the call stack past ~100k bytes.
function toBase64(bytes: Uint8Array<ArrayBuffer>): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(out);
}

function fromBase64(encoded: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
}
