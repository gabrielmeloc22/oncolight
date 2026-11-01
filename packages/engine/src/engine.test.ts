import { describe, expect, it, vi } from "vitest";
import { createEngine, type Engine } from "./engine.js";
import { WORKSPACE } from "./ids.js";
import { amend, attribute, decideIdentity, event, type Op } from "./op.js";
import { attributesOf, eventsOf, type Projection } from "./projection.js";
import type { Schema } from "./schema.js";
import { memoryStore, type OpStore } from "./store.js";

const schema: Schema = {
  entities: {
    patient: {
      fields: {
        name: { kind: "attribute" },
        status: {
          kind: "state",
          absorbing: ["deceased"],
          reversible: ["in_treatment", "completed"],
        },
      },
    },
    session: { fields: {} },
  },
};

const patient = { kind: "patient", id: "p1" };

const nameOfP1: Projection<unknown> = {
  name: "nameOfP1",
  fold: (ops, s) => attributesOf(ops, patient, s).name,
};

const statusOfP1: Projection<unknown> = {
  name: "statusOfP1",
  fold: (ops, s) => attributesOf(ops, patient, s).status,
};

/** Counts occurrences rather than resolving to one winner. */
const sessionCountOfP1: Projection<number> = {
  name: "sessionCountOfP1",
  fold: (ops) => eventsOf(ops, "session", "p1").length,
};

function engine(replica = "a", actor = "ana", now: () => number = () => 1_000) {
  return createEngine({
    store: memoryStore(),
    schema,
    actor: actor as never,
    replica: replica as never,
    now,
  });
}

describe("record.commit", () => {
  it("stamps id, actor, replica, and version vector", async () => {
    const e = await engine();
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const [op] = e.replication.export({});
    expect(op).toMatchObject({ actor: "ana", replica: "a", vv: { a: 1 } });
    expect(op?.id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("gives each operation in the batch its own position in the vector", async () => {
    const e = await engine();
    await e.record.commit([
      attribute(patient, "p1", "name", "Ana"),
      attribute(patient, "p1", "status", "in_treatment"),
    ]);
    expect(e.replication.export({}).map((o) => o.vv.a)).toEqual([1, 2]);
  });

  it("stamps one instant on the whole batch, since one commit happened once", async () => {
    // A clock that advances on every read: if `at` were read per operation, these
    // would differ, and anything grouping a commit back together would come apart.
    let tick = 0;
    const e = await engine("a", "ana", () => ++tick);

    await e.record.commit([
      attribute(patient, "p1", "name", "Ana"),
      attribute(patient, "p1", "recordNumber", "0001"),
      attribute(patient, "p1", "diagnosis", "LLA"),
    ]);

    const stamps = e.replication.export({}).map((o) => o.at);
    expect(new Set(stamps).size).toBe(1);
  });

  it("stamps a later commit with a later instant", async () => {
    let tick = 0;
    const e = await engine("a", "ana", () => ++tick);

    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    await e.record.commit([attribute(patient, "p1", "name", "Ana Beatriz")]);

    const [first, second] = e.replication.export({});
    expect(second?.at).toBeGreaterThan(first?.at ?? 0);
  });

  it("does nothing with an empty batch", async () => {
    const e = await engine();
    await e.record.commit([]);
    expect(e.replication.vv()).toEqual({});
  });

  it("carries an identity decision's verdict and both entities through the log", async () => {
    const e = await engine();
    await e.record.commit([
      decideIdentity({ kind: "item", id: "a" }, WORKSPACE, { kind: "item", id: "b" }, "same"),
    ]);
    const [op] = e.replication.export({});
    expect(op).toMatchObject({
      type: "identity",
      entity: { kind: "item", id: "a" },
      absorbs: { kind: "item", id: "b" },
      verdict: "same",
      scope: WORKSPACE,
    });
  });
});

describe("record.select", () => {
  it("returns the same store for the same projection", async () => {
    const e = await engine();
    expect(e.record.select(nameOfP1)).toBe(e.record.select(nameOfP1));
  });

  it("recomputes after a commit", async () => {
    const e = await engine();
    const s = e.record.select(nameOfP1);
    expect(s.get()).toBeUndefined();
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    expect(s.get()).toBe("Ana");
  });

  it("notifies subscribers", async () => {
    const e = await engine();
    const seen: unknown[] = [];
    e.record.select(nameOfP1).subscribe((v) => seen.push(v));
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    expect(seen).toEqual(["Ana"]);
  });

  it("does not fold a projection that has no subscribers on commit", async () => {
    const e = await engine();
    let folds = 0;
    const counter: Projection<number> = {
      name: "counter",
      fold: () => ++folds,
    };
    e.record.select(counter);
    const before = folds;
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    expect(folds).toBe(before);
  });

  it("select refreshes a stale projection even without a subscriber", async () => {
    const e = await engine();
    e.record.select(nameOfP1);
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    expect(e.record.select(nameOfP1).get()).toBe("Ana");
  });

  it("subscribing after a commit delivers fresh data despite having gone stale", async () => {
    const e = await engine();
    const s = e.record.select(nameOfP1);
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    s.subscribe(vi.fn());
    expect(s.get()).toBe("Ana");
  });

  it("folds per commit track the number of subscribed projections, not the number ever registered", async () => {
    const e = await engine();
    let foldsA = 0;
    let foldsB = 0;
    let foldsC = 0;
    const a: Projection<number> = { name: "a", fold: () => ++foldsA };
    const b: Projection<number> = { name: "b", fold: () => ++foldsB };
    const c: Projection<number> = { name: "c", fold: () => ++foldsC };

    e.record.select(a).subscribe(vi.fn());
    e.record.select(b).subscribe(vi.fn());
    e.record.select(c);

    const before = { a: foldsA, b: foldsB, c: foldsC };
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);

    expect(foldsA).toBe(before.a + 1);
    expect(foldsB).toBe(before.b + 1);
    expect(foldsC).toBe(before.c);
  });
});

describe("record.select with a declared scope", () => {
  /** Reports what the engine handed the fold, rather than folding to a value. */
  function scopesSeen(scope: string): Projection<string[]> {
    return { name: `scopesSeen(${scope})`, scope, fold: (ops) => ops.map((o) => o.scope) };
  }

  const otherPatient = { kind: "patient", id: "p2" };

  it("hands the fold only the operations in that scope", async () => {
    const e = await engine();
    await e.record.commit([
      attribute(patient, "p1", "name", "Ana"),
      attribute(otherPatient, "p2", "name", "Lucas"),
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
    ]);
    expect(e.record.select(scopesSeen("p1")).get()).toEqual(["p1", "p1"]);
    expect(e.record.select(scopesSeen("p3")).get()).toEqual([]);
  });

  it("takes in operations that arrive after construction, committed or imported", async () => {
    const a = await engine("a");
    const seen = scopesSeen("p1");
    expect(a.record.select(seen).get()).toEqual([]);

    await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
    expect(a.record.select(seen).get()).toEqual(["p1"]);

    const b = await engine("b");
    await b.record.commit([attribute(patient, "p1", "name", "Bia")]);
    await a.replication.import(b.replication.export({}));
    expect(a.record.select(seen).get()).toEqual(["p1", "p1"]);
  });

  it("rebuilds from the operation array alone", async () => {
    const a = await engine("a");
    await a.record.commit([
      attribute(patient, "p1", "name", "Ana"),
      attribute(otherPatient, "p2", "name", "Lucas"),
    ]);
    const rebuilt = await createEngine({
      store: memoryStore(a.replication.export({})),
      schema,
      actor: "ana" as never,
      replica: "a" as never,
    });
    expect(rebuilt.record.select(scopesSeen("p1")).get()).toEqual(
      a.record.select(scopesSeen("p1")).get(),
    );
  });
});

describe("record.history", () => {
  it("lists the entity's operations", async () => {
    const e = await engine();
    await e.record.commit([
      attribute(patient, "p1", "name", "Ana"),
      attribute({ kind: "patient", id: "p2" }, "p2", "name", "Lucas"),
    ]);
    expect(e.record.history(patient).get()).toHaveLength(1);
  });

  it("marks an operation as retracted without removing it", async () => {
    const e = await engine();
    await e.record.commit([event({ kind: "session", id: "s1" }, "p1", { data: "x" })]);
    const target = e.replication.export({})[0]!;
    await e.record.commit([
      {
        type: "amendment",
        entity: { kind: "session", id: "s1" },
        scope: "p1",
        target: target.id,
        payload: { retracts: { reason: "recorded on the wrong patient" } },
      },
    ]);
    const h = e.record.history({ kind: "session", id: "s1" }).get();
    expect(h).toHaveLength(2);
    expect(h.find((o) => o.id === target.id)?.retracted).toBe(true);
  });
});

describe("replication", () => {
  it("export returns what the caller doesn't have yet", async () => {
    const e = await engine();
    await e.record.commit([
      attribute(patient, "p1", "name", "Ana"),
      attribute(patient, "p1", "name", "Ana B"),
    ]);
    expect(e.replication.export({})).toHaveLength(2);
    expect(e.replication.export({ a: 1 })).toHaveLength(1);
    expect(e.replication.export({ a: 2 })).toHaveLength(0);
  });

  it("export answers in per-replica sequence order, whatever order the store returned", async () => {
    const source = await engine("a");
    await source.record.commit([
      attribute(patient, "p1", "name", "Ana 1"),
      attribute(patient, "p1", "name", "Ana 2"),
      attribute(patient, "p1", "name", "Ana 3"),
      attribute(patient, "p1", "name", "Ana 4"),
    ]);
    const other = await engine("b");
    await other.record.commit([attribute(patient, "p2", "name", "Bia 1")]);
    await source.replication.import(other.replication.export({}));

    const written = source.replication.export({});
    // Fixed permutation standing in for a shuffled store order.
    const shuffled = [written[3], written[0], written[4], written[2], written[1]] as Op[];
    expect(shuffled.map((o) => o.vv[o.replica])).not.toEqual([1, 2, 3, 4, 1]);

    const restarted = await createEngine({
      store: memoryStore(shuffled),
      schema,
      actor: "ana" as never,
      replica: "a" as never,
      now: () => 1_000,
    });

    const exported = restarted.replication.export({});
    expect(exported.map((o) => `${o.replica}${o.vv[o.replica]}`)).toEqual([
      "a1",
      "a2",
      "a3",
      "a4",
      "b1",
    ]);
  });

  it("makes every prefix of export a contiguous prefix of each replica's sequence", async () => {
    const source = await engine("a");
    await source.record.commit([
      attribute(patient, "p1", "name", "Ana 1"),
      attribute(patient, "p1", "name", "Ana 2"),
      attribute(patient, "p1", "name", "Ana 3"),
    ]);
    const other = await engine("b");
    await other.record.commit([
      attribute(patient, "p2", "name", "Bia 1"),
      attribute(patient, "p2", "name", "Bia 2"),
    ]);
    await source.replication.import(other.replication.export({}));
    const written = source.replication.export({});
    const restarted = await createEngine({
      store: memoryStore([written[4], written[1], written[3], written[0], written[2]] as Op[]),
      schema,
      actor: "ana" as never,
      replica: "a" as never,
      now: () => 1_000,
    });

    const exported = restarted.replication.export({});
    for (let cut = 1; cut <= exported.length; cut++) {
      const prefix = exported.slice(0, cut);
      const published: Record<string, number> = {};
      for (const op of prefix) {
        published[op.replica] = Math.max(published[op.replica] ?? 0, op.vv[op.replica] ?? 0);
      }
      const stranded = exported
        .slice(cut)
        .filter((op) => (op.vv[op.replica] ?? 0) <= (published[op.replica] ?? 0));
      expect(stranded).toEqual([]);
    }
  });

  it("import applies and counts", async () => {
    const source = await engine("a");
    await source.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const target = await engine("b");
    const r = await target.replication.import(source.replication.export({}));
    expect(r).toMatchObject({ applied: 1, duplicates: 0 });
    expect(target.record.select(nameOfP1).get()).toBe("Ana");
  });

  it("import is idempotent", async () => {
    const source = await engine("a");
    await source.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const batch = source.replication.export({});
    const target = await engine("b");
    await target.replication.import(batch);
    const second = await target.replication.import(batch);
    expect(second).toMatchObject({ applied: 0, duplicates: 1 });
    expect(target.replication.export({})).toHaveLength(1);
  });

  it("applies an operation delivered twice inside one batch only once", async () => {
    const source = await engine("a");
    await source.record.commit([
      event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" }),
    ]);
    const batch = source.replication.export({});
    expect(batch).toHaveLength(1);

    const target = await engine("b");
    const r = await target.replication.import([...batch, ...batch]);

    expect(r).toMatchObject({ applied: 1, duplicates: 1 });
    expect(target.replication.export({})).toHaveLength(1);
    expect(target.record.select(sessionCountOfP1).get()).toBe(1);
  });

  it("counts within-batch repeats and already-known operations alike", async () => {
    const source = await engine("a");
    await source.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const known = source.replication.export({});
    await source.record.commit([attribute(patient, "p1", "name", "Ana B")]);
    const fresh = source.replication.export({}).filter((o) => !known.some((k) => k.id === o.id));
    expect(fresh).toHaveLength(1);

    const target = await engine("b");
    await target.replication.import(known);
    const r = await target.replication.import([...known, ...fresh, ...fresh]);

    expect(r).toMatchObject({ applied: 1, duplicates: 2 });
    expect(target.replication.export({})).toHaveLength(2);
    expect(target.record.select(nameOfP1).get()).toBe("Ana B");
  });

  it("applies operations out of order without buffering", async () => {
    const source = await engine("a");
    await source.record.commit([
      attribute(patient, "p1", "name", "Ana"),
      attribute(patient, "p1", "name", "Ana B"),
    ]);
    const batch = source.replication.export({});
    const target = await engine("b");
    await target.replication.import([batch[1]!]);
    expect(target.record.select(nameOfP1).get()).toBe("Ana B");
    await target.replication.import([batch[0]!]);
    expect(target.record.select(nameOfP1).get()).toBe("Ana B");
  });

  it("reports a gap when a position is missing", async () => {
    const source = await engine("a");
    await source.record.commit([
      attribute(patient, "p1", "name", "Ana"),
      attribute(patient, "p1", "name", "Ana B"),
    ]);
    const target = await engine("b");
    const r = await target.replication.import([source.replication.export({})[1]!]);
    expect(r.gaps).toEqual({ a: 1 });
  });

  it("reports a gap revealed by another replica's operation's version vector", async () => {
    const a = await engine("a");
    await a.record.commit([
      attribute(patient, "p1", "name", "Ana 1"),
      attribute(patient, "p1", "name", "Ana 2"),
      attribute(patient, "p1", "name", "Ana 3"),
      attribute(patient, "p1", "name", "Ana 4"),
      attribute(patient, "p1", "name", "Ana 5"),
    ]);
    const b = await engine("b");
    await b.replication.import(a.replication.export({}));
    const beforeBsCommit = b.replication.vv();
    await b.record.commit([attribute(patient, "p1", "name", "Ana B")]);
    const bsOp = b.replication.export(beforeBsCommit)[0]!;
    const c = await engine("c");
    const r = await c.replication.import([bsOp]);
    expect(r.gaps).toEqual({ a: 5 });
  });

  it("round trip between two replicas converges", async () => {
    const a = await engine("a");
    const b = await engine("b");
    await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
    await b.record.commit([attribute(patient, "p1", "status", "deceased")]);
    await b.replication.import(a.replication.export(b.replication.vv()));
    await a.replication.import(b.replication.export(a.replication.vv()));
    expect(a.replication.export({})).toHaveLength(2);
    expect(b.replication.export({})).toHaveLength(2);
  });

  it("reports a field two replicas wrote concurrently", async () => {
    const a = await engine("a");
    await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const aOp = a.replication.export({})[0]!;

    const b = await engine("b");
    await b.record.commit([attribute(patient, "p1", "name", "Beatriz")]);
    const bOp = b.replication.export({})[0]!;

    const r = await a.replication.import([bOp]);
    expect(r.divergences).toHaveLength(1);
    const [d] = r.divergences;
    expect(d).toMatchObject({ entity: patient, field: "name" });
    expect([...d!.ops].sort()).toEqual([aOp.id, bOp.id].sort());
  });

  it("reports nothing for a sequential edit history", async () => {
    const a = await engine("a");
    await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
    await a.record.commit([attribute(patient, "p1", "name", "Ana Beatriz")]);
    await a.record.commit([attribute(patient, "p1", "name", "Ana B.")]);

    const b = await engine("b");
    const r = await b.replication.import(a.replication.export({}));
    expect(r.divergences).toEqual([]);
  });

  it("reports nothing when the import applied nothing", async () => {
    const a = await engine("a");
    await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const batch = a.replication.export({});
    const b = await engine("b");
    await b.replication.import(batch);
    const r = await b.replication.import(batch);
    expect(r).toMatchObject({ applied: 0, duplicates: 1, divergences: [] });
  });

  describe("divergences (whole-log form)", () => {
    it("reports the same divergence a fresh call would find via import", async () => {
      const a = await engine("a");
      await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
      const aOp = a.replication.export({})[0]!;

      const b = await engine("b");
      await b.record.commit([attribute(patient, "p1", "name", "Beatriz")]);
      const bOp = b.replication.export({})[0]!;

      await a.replication.import([bOp]);

      expect(a.replication.divergences()).toHaveLength(1);
      const [d] = a.replication.divergences();
      expect(d).toMatchObject({ entity: patient, field: "name" });
      expect([...d!.ops].sort()).toEqual([aOp.id, bOp.id].sort());
    });

    it("keeps reporting a divergence after a later import that touches a different entity", async () => {
      const a = await engine("a");
      await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
      const b = await engine("b");
      await b.record.commit([attribute(patient, "p1", "name", "Beatriz")]);
      await a.replication.import(b.replication.export({}));
      expect(a.replication.divergences()).toHaveLength(1);

      const c = await engine("c");
      await c.record.commit([event({ kind: "session", id: "s1" }, "p1", { date: "2026-09-01" })]);
      const secondImport = await a.replication.import(c.replication.export({}));

      expect(secondImport.divergences).toEqual([]);
      expect(a.replication.divergences()).toHaveLength(1);
    });

    it("reports nothing when nothing in the log is concurrent", async () => {
      const a = await engine("a");
      await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
      expect(a.replication.divergences()).toEqual([]);
    });
  });

  describe("identity divergences", () => {
    const x = { kind: "item", id: "x" };
    const y = { kind: "item", id: "y" };

    it("reports a pair two replicas decided differently", async () => {
      const a = await engine("a");
      await a.record.commit([decideIdentity(x, WORKSPACE, y, "same")]);
      const aOp = a.replication.export({})[0]!;

      const b = await engine("b");
      await b.record.commit([decideIdentity(x, WORKSPACE, y, "distinct")]);
      const bOp = b.replication.export({})[0]!;

      const r = await a.replication.import([bOp]);
      expect(r.divergences).toHaveLength(1);
      expect(r.divergences[0]).toMatchObject({ kind: "identity", entity: x, other: y });
      expect([...r.divergences[0]!.ops].sort()).toEqual([aOp.id, bOp.id].sort());
    });

    it("reports nothing when both replicas agreed and only named different survivors", async () => {
      const a = await engine("a");
      await a.record.commit([decideIdentity(x, WORKSPACE, y, "same")]);
      const b = await engine("b");
      await b.record.commit([decideIdentity(y, WORKSPACE, x, "same")]);
      const r = await a.replication.import(b.replication.export({}));
      expect(r.divergences).toEqual([]);
    });

    it("reports nothing when one verdict replaced another in sequence", async () => {
      const a = await engine("a");
      await a.record.commit([decideIdentity(x, WORKSPACE, y, "same")]);
      await a.record.commit([decideIdentity(x, WORKSPACE, y, "distinct")]);
      const b = await engine("b");
      const r = await b.replication.import(a.replication.export({}));
      expect(r.divergences).toEqual([]);
    });

    // The imported operation names the pair's second entity, which is the only side
    // an import-scoped report would otherwise be looking for.
    it("reports a disputed pair the import named from its far side", async () => {
      const a = await engine("a");
      await a.record.commit([decideIdentity(x, WORKSPACE, y, "same")]);
      const b = await engine("b");
      await b.record.commit([decideIdentity(y, WORKSPACE, x, "distinct")]);
      const r = await a.replication.import(b.replication.export({}));
      expect(r.divergences).toHaveLength(1);
    });

    it("keeps reporting a disputed pair from the whole-log form", async () => {
      const a = await engine("a");
      await a.record.commit([decideIdentity(x, WORKSPACE, y, "same")]);
      const b = await engine("b");
      await b.record.commit([decideIdentity(x, WORKSPACE, y, "distinct")]);
      await a.replication.import(b.replication.export({}));
      expect(a.replication.divergences()).toMatchObject([{ kind: "identity" }]);
    });
  });

  describe("subscribe", () => {
    it("notifies after a local commit", async () => {
      const a = await engine("a");
      const listener = vi.fn();
      a.replication.subscribe(listener);

      await a.record.commit([attribute(patient, "p1", "name", "Ana")]);

      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("notifies after an import that applies at least one operation", async () => {
      const a = await engine("a");
      const b = await engine("b");
      await b.record.commit([attribute(patient, "p1", "name", "Ana")]);
      const listener = vi.fn();
      a.replication.subscribe(listener);

      await a.replication.import(b.replication.export({}));

      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("stops notifying once unsubscribed", async () => {
      const a = await engine("a");
      const listener = vi.fn();
      const unsubscribe = a.replication.subscribe(listener);
      unsubscribe();

      await a.record.commit([attribute(patient, "p1", "name", "Ana")]);

      expect(listener).not.toHaveBeenCalled();
    });
  });

  it("does not report an overridden absorbing write as a divergence", async () => {
    // Causally dominates and still loses — overridden, not concurrent.
    const a = await engine("a");
    await a.record.commit([attribute(patient, "p1", "status", "deceased")]);
    const b = await engine("b");
    await b.replication.import(a.replication.export({}));
    await b.record.commit([attribute(patient, "p1", "status", "in_treatment")]);

    const r = await a.replication.import(b.replication.export(a.replication.vv()));

    expect(r.divergences).toEqual([]);
    expect(a.record.select(statusOfP1).get()).toBe("deceased");
  });

  describe("competing corrections", () => {
    const session = { kind: "session", id: "s1" };

    /** Throws rather than returning undefined — a miss means the test is broken. */
    function held(e: Engine, match: (op: Op) => boolean): Op {
      const op = e.replication.export({}).find(match);
      if (!op) throw new Error("expected the operation to be in the replica's log");
      return op;
    }

    const isAmendment = (o: Op) => o.type === "amendment";

    it("reports two concurrent corrections of one attribute operation", async () => {
      const a = await engine("a");
      await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
      const original = held(a, (o) => o.type !== "amendment");

      const b = await engine("b");
      await b.replication.import([original]);

      await a.record.commit([amend(patient, "p1", original.id, { replaces: { value: "Ana B." } })]);
      await b.record.commit([
        amend(patient, "p1", original.id, { replaces: { value: "Ana Beatriz" } }),
      ]);
      const correctionOfA = held(a, isAmendment);
      const correctionOfB = held(b, isAmendment);

      const r = await a.replication.import(b.replication.export(a.replication.vv()));

      expect(r.divergences).toEqual([
        {
          kind: "correction",
          entity: patient,
          target: original.id,
          ops: [correctionOfA.id, correctionOfB.id].sort(),
        },
      ]);
      expect(a.record.select(nameOfP1).get()).toBe("Ana Beatriz");
    });

    it("reports two concurrent corrections of one event, which has no field to name", async () => {
      const a = await engine("a");
      await a.record.commit([event(session, "p1", { date: "2026-09-01" })]);
      const original = held(a, (o) => o.type !== "amendment");

      const b = await engine("b");
      await b.replication.import([original]);

      await a.record.commit([
        amend(session, "p1", original.id, { replaces: { date: "2026-09-02" } }),
      ]);
      await b.record.commit([
        amend(session, "p1", original.id, { replaces: { date: "2026-09-03" } }),
      ]);
      const correctionOfA = held(a, isAmendment);
      const correctionOfB = held(b, isAmendment);

      const r = await a.replication.import(b.replication.export(a.replication.vv()));

      expect(r.divergences).toEqual([
        {
          kind: "correction",
          entity: session,
          target: original.id,
          ops: [correctionOfA.id, correctionOfB.id].sort(),
        },
      ]);
    });

    it("reports a correction a concurrent retraction discarded", async () => {
      const a = await engine("a");
      await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
      const original = held(a, (o) => o.type !== "amendment");

      const b = await engine("b");
      await b.replication.import([original]);

      await a.record.commit([amend(patient, "p1", original.id, { replaces: { value: "Ana B." } })]);
      await b.record.commit([
        amend(patient, "p1", original.id, { retracts: { reason: "Cadastro em duplicidade." } }),
      ]);

      const r = await a.replication.import(b.replication.export(a.replication.vv()));

      expect(r.divergences).toHaveLength(1);
      expect(r.divergences[0]).toMatchObject({ kind: "correction", target: original.id });
      expect(a.record.select(nameOfP1).get()).toBeUndefined();
    });

    it("reports nothing when two concurrent retractions agree", async () => {
      const a = await engine("a");
      await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
      const original = held(a, (o) => o.type !== "amendment");

      const b = await engine("b");
      await b.replication.import([original]);

      await a.record.commit([
        amend(patient, "p1", original.id, { retracts: { reason: "Paciente errado." } }),
      ]);
      await b.record.commit([
        amend(patient, "p1", original.id, { retracts: { reason: "Cadastro em duplicidade." } }),
      ]);

      const r = await a.replication.import(b.replication.export(a.replication.vv()));

      expect(r.divergences).toEqual([]);
    });

    it("reports nothing when the second correction saw the first", async () => {
      const a = await engine("a");
      await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
      const original = held(a, (o) => o.type !== "amendment");
      await a.record.commit([amend(patient, "p1", original.id, { replaces: { value: "Ana B." } })]);

      const b = await engine("b");
      await b.replication.import(a.replication.export({}));
      await b.record.commit([
        amend(patient, "p1", original.id, { replaces: { value: "Ana Beatriz" } }),
      ]);

      const r = await a.replication.import(b.replication.export(a.replication.vv()));

      expect(r.divergences).toEqual([]);
    });

    it("reports nothing once one of the two competing corrections is itself retracted", async () => {
      const a = await engine("a");
      await a.record.commit([attribute(patient, "p1", "name", "Ana")]);
      const original = held(a, (o) => o.type !== "amendment");

      const b = await engine("b");
      await b.replication.import([original]);

      await a.record.commit([amend(patient, "p1", original.id, { replaces: { value: "Ana B." } })]);
      await b.record.commit([
        amend(patient, "p1", original.id, { replaces: { value: "Ana Beatriz" } }),
      ]);
      const correctionOfA = held(a, isAmendment);

      await a.replication.import(b.replication.export(a.replication.vv()));
      expect(a.replication.divergences()).toHaveLength(1);

      await a.record.commit([
        amend(patient, "p1", correctionOfA.id, { retracts: { reason: "Correção indevida." } }),
      ]);

      expect(a.replication.divergences()).toEqual([]);
      expect(a.record.select(nameOfP1).get()).toBe("Ana Beatriz");
    });
  });
});

describe("replication.remove", () => {
  const session = { kind: "session", id: "s1" };
  /** `export({})` is the whole log, whatever any projection says. */
  const logOf = (e: Engine) => e.replication.export({});
  const absent = "f".repeat(32) as never;

  it("deletes the named operation and leaves the rest", async () => {
    const e = await engine();
    await e.record.commit([
      attribute(patient, "p1", "name", "Ana"),
      attribute(patient, "p1", "status", "in_treatment"),
    ]);
    const [first, second] = logOf(e);

    expect(await e.replication.remove([first!.id])).toBe(1);
    expect(logOf(e).map((o) => o.id)).toEqual([second!.id]);
  });

  it("deletes from storage, not only from the log in memory", async () => {
    const store = memoryStore();
    const e = await createEngine({
      store,
      schema,
      actor: "ana" as never,
      replica: "a" as never,
      now: () => 1_000,
    });
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);

    await e.replication.remove([logOf(e)[0]!.id]);

    expect(await store.all()).toEqual([]);
  });

  it("does nothing with an id it does not hold", async () => {
    const e = await engine();
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const listener = vi.fn();
    e.replication.subscribe(listener);

    expect(await e.replication.remove([absent])).toBe(0);

    expect(logOf(e)).toHaveLength(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it("deletes what it holds and ignores the rest of the same call", async () => {
    const e = await engine();
    await e.record.commit([
      attribute(patient, "p1", "name", "Ana"),
      attribute(patient, "p1", "status", "in_treatment"),
    ]);

    expect(await e.replication.remove([logOf(e)[0]!.id, absent])).toBe(1);
    expect(logOf(e)).toHaveLength(1);
  });

  it("is idempotent", async () => {
    const e = await engine();
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const id = logOf(e)[0]!.id;

    expect(await e.replication.remove([id])).toBe(1);
    expect(await e.replication.remove([id])).toBe(0);
    expect(logOf(e)).toEqual([]);
  });

  it("notifies replication subscribers", async () => {
    const e = await engine();
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const listener = vi.fn();
    e.replication.subscribe(listener);

    await e.replication.remove([logOf(e)[0]!.id]);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("refreshes a subscribed projection, which stops reflecting the operation", async () => {
    const e = await engine();
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const seen: unknown[] = [];
    e.record.select(nameOfP1).subscribe((v) => seen.push(v));

    await e.replication.remove([logOf(e)[0]!.id]);

    expect(seen).toEqual([undefined]);
  });

  it("stales a projection nobody listens to, which recomputes on the next read", async () => {
    const e = await engine();
    await e.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const s = e.record.select(nameOfP1);
    expect(s.get()).toBe("Ana");

    await e.replication.remove([logOf(e)[0]!.id]);

    expect(s.get()).toBeUndefined();
    expect(e.record.select(nameOfP1).get()).toBeUndefined();
  });

  it("stops handing the operation to a projection that declared its scope", async () => {
    const e = await engine();
    await e.record.commit([event(session, "p1", { date: "2026-09-01" })]);
    const scoped: Projection<number> = {
      name: "sessionsOfP1",
      scope: "p1",
      fold: (ops) => eventsOf(ops, "session", "p1").length,
    };
    expect(e.record.select(scoped).get()).toBe(1);

    await e.replication.remove([logOf(e)[0]!.id]);

    expect(e.record.select(scoped).get()).toBe(0);
  });

  it("stales a history nobody listens to", async () => {
    const e = await engine();
    await e.record.commit([
      event(session, "p1", { date: "2026-09-01" }),
      event(session, "p1", { date: "2026-09-02" }),
    ]);
    const h = e.record.history(session);
    expect(h.get()).toHaveLength(2);

    await e.replication.remove([logOf(e)[0]!.id]);

    expect(h.get()).toHaveLength(1);
  });

  it("refreshes a subscribed history", async () => {
    const e = await engine();
    await e.record.commit([
      event(session, "p1", { date: "2026-09-01" }),
      event(session, "p1", { date: "2026-09-02" }),
    ]);
    const seen: number[] = [];
    e.record.history(session).subscribe((h) => seen.push(h.length));

    await e.replication.remove([logOf(e)[0]!.id]);

    expect(seen).toEqual([1]);
  });

  it("keeps the version vector, since the replica has still seen the operation", async () => {
    const e = await engine();
    await e.record.commit([
      attribute(patient, "p1", "name", "Ana"),
      attribute(patient, "p1", "status", "in_treatment"),
    ]);
    expect(e.replication.vv()).toEqual({ a: 2 });

    await e.replication.remove([logOf(e)[1]!.id]);

    expect(e.replication.vv()).toEqual({ a: 2 });
  });

  it("counts a deleted operation delivered again as a duplicate instead of applying it", async () => {
    const source = await engine("a");
    await source.record.commit([attribute(patient, "p1", "name", "Ana")]);
    const batch = source.replication.export({});
    const target = await engine("b");
    await target.replication.import(batch);
    await target.replication.remove([batch[0]!.id]);

    const r = await target.replication.import(batch);

    expect(r).toMatchObject({ applied: 0, duplicates: 1 });
    expect(logOf(target)).toEqual([]);
    expect(target.record.select(nameOfP1).get()).toBeUndefined();
  });

  it("does not report a deleted position as a gap, since it was received", async () => {
    const source = await engine("a");
    await source.record.commit([
      attribute(patient, "p1", "name", "Ana 1"),
      attribute(patient, "p1", "name", "Ana 2"),
      attribute(patient, "p1", "name", "Ana 3"),
    ]);
    const target = await engine("b");
    await target.replication.import(source.replication.export({}));
    await target.replication.remove([logOf(target)[1]!.id]);

    await source.record.commit([attribute(patient, "p1", "name", "Ana 4")]);
    const r = await target.replication.import(source.replication.export(target.replication.vv()));

    expect(r.applied).toBe(1);
    expect(r.gaps).toEqual({});
  });
});

describe("replication.remove across a reopen", () => {
  const logOf = (e: Engine) => e.replication.export({});

  /** A new engine over a store that is already carrying history — a restart. */
  function reopen(store: OpStore, replica = "b") {
    return createEngine({
      store,
      schema,
      actor: "ana" as never,
      replica: replica as never,
      now: () => 1_000,
    });
  }

  /**
   * Three operations from "a", of which the middle one is erased on "b", plus a
   * fourth that "a" wrote afterwards and "b" has not seen.
   */
  async function erasedMiddleOp(): Promise<{
    store: OpStore;
    batch: readonly Op[];
    later: readonly Op[];
  }> {
    const source = await engine("a");
    await source.record.commit([
      attribute(patient, "p1", "name", "Ana 1"),
      attribute(patient, "p1", "name", "Ana 2"),
      attribute(patient, "p1", "name", "Ana 3"),
    ]);
    const batch = source.replication.export({});
    const store = memoryStore();
    const target = await reopen(store);
    await target.replication.import(batch);
    await target.replication.remove([batch[1]!.id]);
    await source.record.commit([attribute(patient, "p1", "name", "Ana 4")]);
    const later = source.replication.export({ a: batch.length });
    return { store, batch, later };
  }

  it("reports no gap for an erased position after the store is reopened", async () => {
    const { store, later } = await erasedMiddleOp();

    const reopened = await reopen(store);
    // A later operation, never the erased batch: re-importing that batch could
    // re-apply the erased operation and refill the count, hiding the gap.
    const r = await reopened.replication.import(later);

    expect(logOf(reopened)).toHaveLength(3);
    // The erased position is accounted for, not counted as still missing.
    expect(r.gaps).toEqual({});
  });

  it("still treats an erased operation as a duplicate after the store is reopened", async () => {
    const { store, batch } = await erasedMiddleOp();

    const reopened = await reopen(store);
    const r = await reopened.replication.import(batch);

    expect(r).toMatchObject({ applied: 0, duplicates: 3 });
    expect(logOf(reopened)).toHaveLength(2);
    expect(logOf(reopened).some((o) => o.id === batch[1]!.id)).toBe(false);
  });

  it("keeps the erased operation's position in the version vector after a reopen", async () => {
    const source = await engine("a");
    await source.record.commit([
      attribute(patient, "p1", "name", "Ana 1"),
      attribute(patient, "p1", "name", "Ana 2"),
    ]);
    const batch = source.replication.export({});
    const store = memoryStore();
    const target = await reopen(store);
    await target.replication.import(batch);
    // The last operation, so no surviving operation still carries its position:
    // this is the only case where a reopen could silently retract the vector.
    await target.replication.remove([batch[1]!.id]);
    expect(target.replication.vv()).toEqual({ a: 2 });

    const reopened = await reopen(store);

    // Erasing is not un-seeing: the position stays claimed, so no peer is ever
    // asked for that operation again.
    expect(reopened.replication.vv()).toEqual({ a: 2 });
  });

  it("counts an erasure once however many times it is applied", async () => {
    const { store, batch } = await erasedMiddleOp();
    const again = await reopen(store);

    // The tombstone drain re-offers the same ids on every sync.
    expect(await again.replication.remove([batch[1]!.id])).toBe(0);
    const reopened = await reopen(store);

    expect(await reopened.replication.import(batch)).toMatchObject({ gaps: {} });
    expect((await store.removed()).filter((r) => r.id === batch[1]!.id)).toHaveLength(1);
  });
});
