import { EMPTY_VV } from "@multi-class-crdt/engine";
import { beforeEach, describe, expect, it } from "vitest";
import { deleteCursorDatabase, dexieCursorStore } from "./cursors.js";

describe("dexieCursorStore", () => {
  beforeEach(async () => {
    await deleteCursorDatabase("test-cursors");
  });

  it("starts from an empty vector and mark zero", async () => {
    const cursors = dexieCursorStore("test-cursors");
    expect(await cursors.read()).toEqual({ lastPublishedVV: EMPTY_VV, lastMark: 0 });
  });

  it("round-trips the cursors through Dexie", async () => {
    const cursors = dexieCursorStore("test-cursors");
    await cursors.write({ lastPublishedVV: { a: 3, b: 1 }, lastMark: 7 });

    expect(await cursors.read()).toEqual({ lastPublishedVV: { a: 3, b: 1 }, lastMark: 7 });
    // A fresh handle over the same database sees the same row — durable across app restarts.
    expect(await dexieCursorStore("test-cursors").read()).toEqual({
      lastPublishedVV: { a: 3, b: 1 },
      lastMark: 7,
    });
  });

  it("overwrites the previous cursor rather than accumulating rows", async () => {
    const cursors = dexieCursorStore("test-cursors");
    await cursors.write({ lastPublishedVV: { a: 1 }, lastMark: 1 });
    await cursors.write({ lastPublishedVV: { a: 2 }, lastMark: 2 });

    expect(await cursors.read()).toEqual({ lastPublishedVV: { a: 2 }, lastMark: 2 });
  });
});
