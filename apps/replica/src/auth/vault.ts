export type Vault = {
  readonly actorId: string;
  readonly actorName: string;
  /** Base64-encoded. */
  readonly workspaceKey: string;
  readonly epoch: number;
  /** Bearer token for the mediador; absent means not registered, not an exchange with an undefined token. */
  readonly mediadorToken?: string;
  /** Set when this device joined by code, at a mediador its own build config might not name. Absent means "use this build's own mediadorBaseUrl()". */
  readonly mediadorUrl?: string;
};

export type SealedVault = {
  /** Format version — a record from another version must never be read as this one. */
  readonly v: 2;
  readonly salt: string;
  readonly iv: string;
  readonly ct: string;
  readonly iterations: number;
};

/** OWASP recommendation for PBKDF2-HMAC-SHA256. */
export const DEFAULT_ITERATIONS = 600_000;

/** Sanity ceiling for iterations on open, to avoid freezing the thread on an absurd value. */
const MAX_ITERATIONS = 10_000_000;

const STORAGE_KEY = "oncolight.cofre";

const b64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKek(password: string, salt: BufferSource, iterations: number) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function sealVault(
  password: string,
  content: Vault,
  iterations = DEFAULT_ITERATIONS,
): Promise<SealedVault> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const kek = await deriveKek(password, salt, iterations);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    kek,
    new TextEncoder().encode(JSON.stringify(content)),
  );
  return { v: 2, salt: b64(salt.buffer), iv: b64(iv.buffer), ct: b64(ct), iterations };
}

/** No password comparison: a wrong password derives a key that fails to decrypt, covering both a wrong password and tampered content. */
export async function openVault(password: string, sealed: SealedVault): Promise<Vault | undefined> {
  if (sealed.iterations > MAX_ITERATIONS) return undefined;
  try {
    const kek = await deriveKek(password, unb64(sealed.salt), sealed.iterations);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(sealed.iv) },
      kek,
      unb64(sealed.ct),
    );
    return JSON.parse(new TextDecoder().decode(plaintext)) as Vault;
  } catch {
    return undefined;
  }
}

/** Does not swallow write failures (e.g. QuotaExceededError) — the caller decides what to say. */
export function saveVault(sealed: SealedVault): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(sealed));
}

/** Leaves the records sealed and unreadable, which is most of what a wipe is. */
export function forgetVault(): void {
  localStorage.removeItem(STORAGE_KEY);
}

/** A malformed record (unknown version, missing field, wrong type) is treated as absent, not an error. */
function isValidFormat(x: unknown): x is SealedVault {
  if (typeof x !== "object" || x === null) return false;
  const c = x as Record<string, unknown>;
  return (
    c.v === 2 &&
    typeof c.salt === "string" &&
    typeof c.iv === "string" &&
    typeof c.ct === "string" &&
    typeof c.iterations === "number"
  );
}

/** Never throws — a corrupted or malformed record degrades to "no vault stored" rather than locking the user out. */
export function readVault(): SealedVault | undefined {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isValidFormat(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function hasVault(): boolean {
  return readVault() !== undefined;
}

export type ReplicaRegistration =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly reason: "closed" | "denied" | "error" };

// Returns the one-time bearer token — the mediador stores only its SHA-256 digest.
// 409 ("closed") means a replica is already registered for this workspace; a grant
// lifts that limit, and a bad one (used, expired, forged) answers 403 ("denied").
export async function registerReplica(
  baseUrl: string,
  replicaId: string,
  grant?: string,
): Promise<ReplicaRegistration> {
  try {
    const res = await fetch(`${baseUrl}/replicas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(grant ? { replicaId, grant } : { replicaId }),
    });
    if (res.status === 409) return { ok: false, reason: "closed" };
    if (res.status === 403) return { ok: false, reason: "denied" };
    if (!res.ok) return { ok: false, reason: "error" };
    const body = (await res.json()) as { token?: unknown };
    if (typeof body.token !== "string" || body.token.length === 0) {
      return { ok: false, reason: "error" };
    }
    return { ok: true, token: body.token };
  } catch {
    return { ok: false, reason: "error" };
  }
}
