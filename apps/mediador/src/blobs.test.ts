import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BlobStore, openBlobs } from "./blobs.js";

let directory = "";
let blobs: BlobStore;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "oncolight-blobs-"));
  blobs = openBlobs(directory);
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** What a replica does before uploading: the name is the contents. */
function sealed(text: string): { name: string; bytes: Uint8Array } {
  const bytes = new TextEncoder().encode(text);
  return { name: createHash("sha256").update(bytes).digest("hex"), bytes };
}

/** `readFile` answers a Buffer, so the bytes are compared as what they carry. */
async function storedText(store: BlobStore, name: string): Promise<string | undefined> {
  const bytes = await store.get(name);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
}

describe("openBlobs", () => {
  it("hands back exactly the bytes it was given", async () => {
    const { name, bytes } = sealed("sealed photograph");

    expect(await blobs.put(name, bytes)).toEqual({ stored: true });

    expect(await storedText(blobs, name)).toBe("sealed photograph");
  });

  it("refuses bytes that do not hash to the name they arrived under", async () => {
    const { name } = sealed("the photograph that was promised");
    const other = new TextEncoder().encode("a different photograph");

    // Without this the store would hold a file that lies about its contents,
    // and nothing downstream could ever detect it.
    expect(await blobs.put(name, other)).toEqual({ stored: false });
    expect(await blobs.get(name)).toBeUndefined();
  });

  it("refuses a name that is not a hash, before it reaches the filesystem", async () => {
    const bytes = new TextEncoder().encode("anywhere but here");

    for (const name of ["../escape", "..", `../../${"a".repeat(58)}`, "A".repeat(64), "abc"]) {
      expect(await blobs.put(name, bytes)).toEqual({ stored: false });
      expect(await blobs.get(name)).toBeUndefined();
      expect(await blobs.remove(name)).toEqual({ removed: false });
    }

    expect(readdirSync(directory)).toEqual([]);
  });

  it("cannot be walked out of its own directory by a crafted name", async () => {
    // The store splits a name after two characters, so "..name" would address
    // the parent directory. An authenticated caller must not be able to read a
    // file the store was never given, nor delete one.
    const outside = join(directory, "..", "segredo.txt");
    writeFileSync(outside, "não é uma fotografia");

    try {
      expect(await blobs.get("..segredo.txt")).toBeUndefined();
      expect(await blobs.remove("..segredo.txt")).toEqual({ removed: false });
      expect(existsSync(outside)).toBe(true);
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it("leaves no temporary file behind once a photograph is stored", async () => {
    const { name, bytes } = sealed("sealed photograph");

    await blobs.put(name, bytes);

    // One file under the shard, not the temporary one it was written as.
    expect(readdirSync(join(directory, name.slice(0, 2)))).toEqual([name.slice(2)]);
  });

  it("takes the same photograph twice without complaint", async () => {
    const { name, bytes } = sealed("sealed photograph");

    expect(await blobs.put(name, bytes)).toEqual({ stored: true });
    expect(await blobs.put(name, bytes)).toEqual({ stored: true });

    expect(await storedText(blobs, name)).toBe("sealed photograph");
  });

  it("says what it holds without reading it", async () => {
    const { name, bytes } = sealed("sealed photograph");
    expect(await blobs.has(name)).toBe(false);

    await blobs.put(name, bytes);

    expect(await blobs.has(name)).toBe(true);
    expect(await blobs.has("..segredo.txt")).toBe(false);
    await blobs.remove(name);
    expect(await blobs.has(name)).toBe(false);
  });

  it("answers nothing for a photograph it was never given", async () => {
    const { name } = sealed("never uploaded");

    expect(await blobs.get(name)).toBeUndefined();
  });

  it("removes a photograph, and says so only when it held one", async () => {
    const { name, bytes } = sealed("sealed photograph");
    await blobs.put(name, bytes);

    expect(await blobs.remove(name)).toEqual({ removed: true });

    expect(await blobs.get(name)).toBeUndefined();
    // Erasing the same patient twice is not an error, and claims nothing twice.
    expect(await blobs.remove(name)).toEqual({ removed: false });
  });
});
