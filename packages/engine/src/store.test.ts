import { describe, expect, it } from "vitest";
import type { OpId } from "./ids.js";
import type { Op } from "./op.js";
import { memoryStore, type OpStore } from "./store.js";

const op = (id: string, replica = "a", seq = 1): Op => ({
  type: "attribute",
  id: id as OpId,
  entity: { kind: "patient", id: "p1" },
  scope: "p1",
  field: "name",
  value: "Ana",
  actor: "ana" as never,
  replica: replica as never,
  vv: { [replica]: seq },
  at: 0,
});

const ids = async (store: OpStore) => (await store.all()).map((o) => o.id).sort();

describe("memoryStore.remove", () => {
  it("deletes the named operation and leaves the rest", async () => {
    const s = memoryStore([op("1"), op("2", "a", 2), op("3", "a", 3)]);
    await s.remove(["2" as OpId]);
    expect(await ids(s)).toEqual(["1", "3"]);
  });

  it("deletes several at once", async () => {
    const s = memoryStore([op("1"), op("2", "a", 2), op("3", "a", 3)]);
    await s.remove(["1" as OpId, "3" as OpId]);
    expect(await ids(s)).toEqual(["2"]);
  });

  it("does nothing with an id it does not hold", async () => {
    const s = memoryStore([op("1")]);
    await s.remove(["9" as OpId]);
    expect(await ids(s)).toEqual(["1"]);
  });

  it("is idempotent", async () => {
    const s = memoryStore([op("1"), op("2", "a", 2)]);
    await s.remove(["1" as OpId]);
    await s.remove(["1" as OpId]);
    expect(await ids(s)).toEqual(["2"]);
  });
});
