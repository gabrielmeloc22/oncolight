import type { Engine } from "@multi-class-crdt/engine";
import { photoHashes } from "@multi-class-crdt/schema-oncolight";
import { blobHashes, getBlob, putBlob } from "../drafts/store.js";

/**
 * Photographs travel on their own, beside the log rather than inside it: a
 * megabyte in a sync delta would be pulled by every device for ever, and the
 * record has to arrive on a hospital connection that may not carry the images.
 *
 * The bytes are already sealed under the patient's key where they were taken,
 * and named by their own hash, so this moves them without opening them and
 * without knowing which patient they belong to.
 */

export type PhotoSyncResult = {
  readonly sent: number;
  readonly received: number;
  /** Named by the record, held by nobody the mediador has heard from yet. */
  readonly waiting: number;
};

export type PhotoSync = { run(): Promise<PhotoSyncResult> };

export function createPhotoSync(deps: {
  readonly record: Engine["record"];
  readonly token: string;
  readonly baseUrl: string;
  readonly fetch?: typeof globalThis.fetch;
}): PhotoSync {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const authHeader = { Authorization: `Bearer ${deps.token}` };

  /** Which of these the mediador lacks. Asked rather than remembered, so a
   *  restored volume is noticed instead of being assumed still full. */
  async function missingAt(names: readonly string[]): Promise<ReadonlySet<string>> {
    const res = await fetchFn(`${deps.baseUrl}/blobs/missing`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeader },
      body: JSON.stringify({ names }),
    });
    if (!res.ok) throw new Error(`photos: asking what is missing failed with status ${res.status}`);
    const body = (await res.json()) as { missing?: unknown };
    return new Set(Array.isArray(body.missing) ? (body.missing as string[]) : []);
  }

  async function send(name: string): Promise<boolean> {
    const bytes = await getBlob(name);
    if (bytes === undefined) return false;
    const res = await fetchFn(`${deps.baseUrl}/blobs/${name}`, {
      method: "POST",
      headers: authHeader,
      body: bytes,
    });
    return res.ok;
  }

  async function receive(name: string): Promise<boolean> {
    const res = await fetchFn(`${deps.baseUrl}/blobs/${name}`, { headers: authHeader });
    if (!res.ok) return false;
    const stored = await putBlob(await res.blob());
    // The mediador verifies this same hash on the way in, so a mismatch means
    // the bytes changed in transit. The row then sits under its true name,
    // which nothing references, and the photograph stays missing rather than
    // becoming a wrong one.
    return stored === name;
  }

  return {
    async run() {
      const named = deps.record.select(photoHashes()).get();
      if (named.length === 0) return { sent: 0, received: 0, waiting: 0 };

      const held = await blobHashes();
      const missing = await missingAt(named);

      let sent = 0;
      for (const name of named) {
        if (!missing.has(name) || !held.has(name)) continue;
        try {
          if (await send(name)) sent++;
        } catch (reason) {
          console.error("photos: sending one failed —", reason);
        }
      }

      let received = 0;
      let waiting = 0;
      for (const name of named) {
        if (held.has(name)) continue;
        // Recorded on a device that has not uploaded it yet. Nothing to do but
        // ask again next time.
        if (missing.has(name)) {
          waiting++;
          continue;
        }
        try {
          if (await receive(name)) received++;
        } catch (reason) {
          console.error("photos: fetching one failed —", reason);
        }
      }

      return { sent, received, waiting };
    },
  };
}
