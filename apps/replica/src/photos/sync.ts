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
 *
 * Sending is eager and fetching is not. The record names every photograph the
 * team ever took, which at the measured size is over a gigabyte a year for one
 * unit, so a device that pulled them all would spend the ward's connection and
 * its own storage on images nobody asked to see. One is fetched when a screen
 * is about to show it.
 */

export type PhotoSyncResult = {
  readonly sent: number;
  /** Named by the record, held by nobody the mediador has heard from yet. */
  readonly waiting: number;
};

export type PhotoSync = {
  /** Sends what this device holds and the mediador lacks. Fetches nothing. */
  run(): Promise<PhotoSyncResult>;
  /** Fetches one, because something is about to show it. */
  pull(name: string): Promise<boolean>;
};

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
    async pull(name) {
      if ((await blobHashes()).has(name)) return true;
      try {
        return await receive(name);
      } catch (reason) {
        console.error("photos: fetching one failed —", reason);
        return false;
      }
    },

    async run() {
      const named = deps.record.select(photoHashes()).get();
      if (named.length === 0) return { sent: 0, waiting: 0 };

      const held = await blobHashes();
      const missing = await missingAt(named);

      let sent = 0;
      let waiting = 0;
      for (const name of named) {
        if (!missing.has(name)) continue;
        // Recorded on a device that has not uploaded it yet. Nothing to do but
        // ask again next time.
        if (!held.has(name)) {
          waiting++;
          continue;
        }
        try {
          if (await send(name)) sent++;
        } catch (reason) {
          console.error("photos: sending one failed —", reason);
        }
      }

      return { sent, waiting };
    },
  };
}
