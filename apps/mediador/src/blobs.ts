import { createHash, randomBytes } from "node:crypto";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Photographs, sealed by the replica that took them, stored as files beside the
 * log. The mediador cannot open one any more than it can open an operation.
 *
 * A blob's name is the SHA-256 of its contents, so the store can verify on the
 * way in that a file is what it claims to be, and a reader can verify on the way
 * out. There is no second index: the directory is the index, which is also why
 * there is nothing for a crash to leave inconsistent.
 */

/** The only shape a name may take, checked before it ever reaches the filesystem. */
const NAME = /^[0-9a-f]{64}$/;

export type BlobStore = {
  /** Refuses bytes that do not hash to `name`, so a stored file never lies. */
  put(name: string, bytes: Uint8Array): Promise<{ stored: boolean }>;
  get(name: string): Promise<Uint8Array | undefined>;
  /** Whether it is held, without reading it: asked of many names at once. */
  has(name: string): Promise<boolean>;
  remove(name: string): Promise<{ removed: boolean }>;
};

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function openBlobs(directory: string): BlobStore {
  /** Two characters of fan-out: directories of hundreds of files, not one of thousands. */
  function pathFor(name: string): string | undefined {
    if (!NAME.test(name)) return undefined;
    return join(directory, name.slice(0, 2), name.slice(2));
  }

  return {
    async put(name, bytes) {
      const path = pathFor(name);
      if (path === undefined || sha256(bytes) !== name) return { stored: false };

      await mkdir(dirname(path), { recursive: true });
      // Written aside and moved into place, because rename within one filesystem
      // is atomic: a dropped upload leaves a partial file under a name nobody
      // asks for, never half a photograph under the name of a whole one.
      const partial = `${path}.${randomBytes(8).toString("hex")}.part`;
      try {
        await writeFile(partial, bytes);
        await rename(partial, path);
      } catch (reason) {
        await rm(partial, { force: true });
        throw reason;
      }
      return { stored: true };
    },

    async has(name) {
      const path = pathFor(name);
      if (path === undefined) return false;
      try {
        await access(path);
        return true;
      } catch {
        return false;
      }
    },

    async get(name) {
      const path = pathFor(name);
      if (path === undefined) return undefined;
      try {
        return await readFile(path);
      } catch {
        return undefined;
      }
    },

    // Unlinking returns the space now. Erasing a patient has to leave nothing
    // behind, and the sealed bytes are unreadable from that moment anyway.
    async remove(name) {
      const path = pathFor(name);
      if (path === undefined) return { removed: false };
      try {
        await rm(path);
        return { removed: true };
      } catch {
        return { removed: false };
      }
    },
  };
}
