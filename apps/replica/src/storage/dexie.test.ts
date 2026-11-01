import {
  createEngine,
  type Op,
  type OpId,
  type OpStore,
  type Schema,
} from "@multi-class-crdt/engine";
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
    expect(Object.keys(s).sort()).toEqual(["all", "append", "remove", "removed"]);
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

  describe("residue of a deleted operation", () => {
    it("keeps the replica and position of what it deleted, durably", async () => {
      await dexieStore("test").append([op("1"), op("2", "b", 7)]);
      await dexieStore("test").remove(["2" as OpId]);

      // A fresh handle over the same database: this is what a restart sees.
      expect(await dexieStore("test").removed()).toEqual([{ id: "2", replica: "b", seq: 7 }]);
    });

    it("records nothing for an id the table never held", async () => {
      await dexieStore("test").append([op("1")]);
      await dexieStore("test").remove(["9" as OpId]);

      expect(await dexieStore("test").removed()).toEqual([]);
    });

    it("keeps one entry however many times the same id is removed", async () => {
      const s = dexieStore("test");
      await s.append([op("1")]);
      await s.remove(["1" as OpId]);
      await s.remove(["1" as OpId]);

      expect(await dexieStore("test").removed()).toEqual([{ id: "1", replica: "a", seq: 1 }]);
    });
  });

  // The defect this guards against is invisible to any test that keeps one
  // handle: the residue has to survive the database being opened again.
  describe("an engine over a reopened database", () => {
    const schema: Schema = { entities: { patient: { fields: { name: { kind: "attribute" } } } } };

    function engineOver(store: OpStore, replica = "b") {
      return createEngine({
        store,
        schema,
        actor: "ana" as never,
        replica: replica as never,
        now: () => 1_000,
      });
    }

    /** Three operations from "a", the middle one erased on this device. */
    async function erasedMiddleOp(): Promise<readonly Op[]> {
      const batch = [op("1", "a", 1), op("2", "a", 2), op("3", "a", 3)];
      const first = await engineOver(dexieStore("test"));
      await first.replication.import(batch);
      expect(await first.replication.remove(["2" as OpId])).toBe(1);
      return batch;
    }

    it("reports no phantom gap for an erased position", async () => {
      await erasedMiddleOp();

      const reopened = await engineOver(dexieStore("test"));
      // A later operation, never the erased batch: re-importing that batch could
      // re-apply the erased operation and refill the count, hiding the gap.
      const r = await reopened.replication.import([op("4", "a", 4)]);

      expect(r.applied).toBe(1);
      expect(r.gaps).toEqual({});
    });

    it("still refuses the erased operation as a duplicate", async () => {
      const batch = await erasedMiddleOp();

      const reopened = await engineOver(dexieStore("test"));
      await reopened.replication.import(batch);

      expect(
        reopened.replication
          .export({})
          .map((o) => o.id)
          .sort(),
      ).toEqual(["1", "3"]);
    });

    it("keeps the erased position in the version vector", async () => {
      const first = await engineOver(dexieStore("test"));
      await first.replication.import([op("1", "a", 1), op("2", "a", 2)]);
      // The last operation, so no surviving operation still carries its
      // position: the only case where a reopen could silently retract it.
      expect(await first.replication.remove(["2" as OpId])).toBe(1);

      const reopened = await engineOver(dexieStore("test"));

      expect(reopened.replication.vv()).toEqual({ a: 2 });
    });
  });
});
