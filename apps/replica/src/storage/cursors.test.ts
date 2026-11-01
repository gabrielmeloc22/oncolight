import { EMPTY_VV, type VersionVector } from "@multi-class-crdt/engine";
import Dexie, { type EntityTable } from "dexie";
import { beforeEach, describe, expect, it } from "vitest";
import { deleteCursorDatabase, dexieCursorStore } from "./cursors.js";

/** A cursor row as it was stored before the tombstone mark existed. */
type LegacyRow = {
  readonly id: "cursor";
  readonly lastPublishedVV: VersionVector;
  readonly lastMark: number;
};

describe("dexieCursorStore", () => {
  beforeEach(async () => {
    await deleteCursorDatabase("test-cursors");
  });

  it("starts from an empty vector and mark zero", async () => {
    const cursors = dexieCursorStore("test-cursors");
    expect(await cursors.read()).toEqual({
      lastPublishedVV: EMPTY_VV,
      lastMark: 0,
      lastTombstoneMark: 0,
    });
  });

  it("round-trips the cursors through Dexie", async () => {
    const cursors = dexieCursorStore("test-cursors");
    await cursors.write({ lastPublishedVV: { a: 3, b: 1 }, lastMark: 7, lastTombstoneMark: 2 });

    const expected = { lastPublishedVV: { a: 3, b: 1 }, lastMark: 7, lastTombstoneMark: 2 };
    expect(await cursors.read()).toEqual(expected);
    // A fresh handle over the same database sees the same row — durable across app restarts.
    expect(await dexieCursorStore("test-cursors").read()).toEqual(expected);
  });

  it("reads a row written before erasures existed as having drained no tombstones", async () => {
    // Re-draining the whole erasure list once is harmless; missing one is not.
    const db = new Dexie("test-cursors") as Dexie & { meta: EntityTable<LegacyRow, "id"> };
    db.version(1).stores({ meta: "id" });
    await db.meta.put({ id: "cursor", lastPublishedVV: { a: 5 }, lastMark: 9 });
    db.close();

    expect(await dexieCursorStore("test-cursors").read()).toEqual({
      lastPublishedVV: { a: 5 },
      lastMark: 9,
      lastTombstoneMark: 0,
    });
  });

  it("overwrites the previous cursor rather than accumulating rows", async () => {
    const cursors = dexieCursorStore("test-cursors");
    await cursors.write({ lastPublishedVV: { a: 1 }, lastMark: 1, lastTombstoneMark: 1 });
    await cursors.write({ lastPublishedVV: { a: 2 }, lastMark: 2, lastTombstoneMark: 2 });

    expect(await cursors.read()).toEqual({
      lastPublishedVV: { a: 2 },
      lastMark: 2,
      lastTombstoneMark: 2,
    });
  });
});
