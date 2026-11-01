import type { Op, OpId, OpStore } from "@multi-class-crdt/engine";
import { beforeEach, describe, expect, it } from "vitest";
import { deleteDatabase, dexieStore } from "./dexie.js";

const op = (id: string, replica = "a", seq = 1): Op => ({
  type: "attribute",
  id: id as never,
  entity: { kind: "patient", id: "p1" },
  scope: "p1",
  field: "name",
  value: "Ana",
  actor: "ana" as never,
  replica: replica as never,
  vv: { [replica]: seq },
  at: 0,
});

describe("dexieStore", () => {
  beforeEach(async () => {
    await deleteDatabase("test");
  });

  it("starts empty", async () => {
    expect(await dexieStore("test").all()).toEqual([]);
  });

  it("persists across instances, which is the point of being durable", async () => {
    await dexieStore("test").append([op("1")]);
    expect(await dexieStore("test").all()).toHaveLength(1);
  });

  it("ignores an already-recorded operation instead of duplicating it", async () => {
    const s = dexieStore("test");
    await s.append([op("1")]);
    await s.append([op("1")]);
    expect(await s.all()).toHaveLength(1);
  });

  it("writes the whole batch in one transaction", async () => {
    const s = dexieStore("test");
    await s.append([op("1"), op("2", "a", 2), op("3", "a", 3)]);
    expect(await s.all()).toHaveLength(3);
  });

  it("exposes no update path: operations are written and deleted, never changed", () => {
    const s = dexieStore("test");
    expect(Object.keys(s).sort()).toEqual(["all", "append", "remove"]);
  });

  describe("remove", () => {
    const idsOf = async (s: OpStore) => (await s.all()).map((o) => o.id).sort();

    it("deletes the named operations and leaves the rest", async () => {
      const s = dexieStore("test");
      await s.append([op("1"), op("2", "a", 2), op("3", "a", 3)]);
      await s.remove(["1" as OpId, "3" as OpId]);
      expect(await idsOf(s)).toEqual(["2"]);
    });

    it("does nothing with an id it does not hold", async () => {
      const s = dexieStore("test");
      await s.append([op("1")]);
      await s.remove(["9" as OpId]);
      expect(await idsOf(s)).toEqual(["1"]);
    });

    it("is idempotent", async () => {
      const s = dexieStore("test");
      await s.append([op("1"), op("2", "a", 2)]);
      await s.remove(["1" as OpId]);
      await s.remove(["1" as OpId]);
      expect(await idsOf(s)).toEqual(["2"]);
    });

    it("deletes durably, which is the point of deleting at all", async () => {
      await dexieStore("test").append([op("1")]);
      await dexieStore("test").remove(["1" as OpId]);
      expect(await dexieStore("test").all()).toEqual([]);
    });
  });
});
