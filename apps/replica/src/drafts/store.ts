import Dexie, { type EntityTable } from "dexie";

type DraftRow = { key: string; value: unknown };
type BlobRow = { hash: string; bytes: Blob };

type Db = Dexie & {
  drafts: EntityTable<DraftRow, "key">;
  blobs: EntityTable<BlobRow, "hash">;
};

// Separate database from the operation log — a draft is interface state,
// never a clinical record.
function open(): Db {
  const db = new Dexie("oncolight-drafts") as Db;
  // Two tables, linked only by convention (a draft references a blob hash).
  db.version(1).stores({ drafts: "key", blobs: "hash" });
  return db;
}

/** A fresh session, or the edit of an existing one — `new:` and `edit:` occupy separate key spaces. */
export function draftKey(patientId: string, sessionId?: string): string {
  return sessionId !== undefined ? `edit:${sessionId}` : `new:${patientId}`;
}

export async function readDraft<T>(key: string): Promise<T | undefined> {
  const row = await open().drafts.get(key);
  // Stored untyped — a single Dexie table can't express "different T per row".
  return row?.value as T | undefined;
}

export async function writeDraft<T>(key: string, value: T): Promise<void> {
  await open().drafts.put({ key, value });
}

export async function discardDraft(key: string): Promise<void> {
  await open().drafts.delete(key);
}

// WebCrypto, already available via test-setup's jsdom polyfill.
async function sha256Hex(bytes: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await bytes.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Hash is the primary key, so `put` is idempotent — the same bytes always land on the same row. */
export async function putBlob(bytes: Blob): Promise<string> {
  const hash = await sha256Hex(bytes);
  await open().blobs.put({ hash, bytes });
  return hash;
}

/** Every blob this device holds, by hash alone: the bytes are never read. */
export async function blobHashes(): Promise<ReadonlySet<string>> {
  return new Set((await open().blobs.toCollection().primaryKeys()) as string[]);
}

export async function getBlob(hash: string): Promise<Blob | undefined> {
  const row = await open().blobs.get(hash);
  return row?.bytes;
}

/** Drops photographs whose operations are gone, so the bytes do not outlive the record. */
export async function deleteBlobs(hashes: readonly string[]): Promise<void> {
  if (hashes.length === 0) return;
  await open().blobs.bulkDelete([...hashes]);
}

// fake-indexeddb's store is process-global, so tests must clear both tables between runs.
export async function clearDrafts(): Promise<void> {
  const db = open();
  await db.drafts.clear();
  await db.blobs.clear();
  db.close();
}
