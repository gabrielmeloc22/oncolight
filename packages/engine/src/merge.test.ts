import { describe, expect, it } from "vitest";
import { resolveAttribute, resolveState } from "./merge.js";
import type { AttributeOp } from "./op.js";
import type { StateClass } from "./schema.js";

/** Narrows a `resolveState` result to its resolved shape. */
function resolved(r: ReturnType<typeof resolveState>) {
  return r && "value" in r ? r : undefined;
}

type Partitioned = {
  readonly winner: string;
  readonly superseded: readonly string[];
  readonly concurrent: readonly string[];
  readonly overridden: readonly string[];
};

/** Every operation other than the winner lands in exactly one of superseded/concurrent/overridden. */
function assertPartition(ids: readonly string[], r: Partitioned | undefined) {
  if (!r) throw new Error("expected a resolution");
  const losers = ids.filter((id) => id !== r.winner);
  const buckets = [r.superseded, r.concurrent, r.overridden];
  expect([...buckets.flat()].sort()).toEqual([...losers].sort());
  const seen = new Set<string>();
  for (const bucket of buckets) {
    for (const id of bucket) {
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
  }
}

const patient = { kind: "patient", id: "p1" };

/** Builds an `attribute` operation with an explicit version vector. */
function op(
  id: string,
  replica: string,
  vv: Record<string, number>,
  field: string,
  value: unknown,
): AttributeOp {
  return {
    type: "attribute",
    id: id as never,
    entity: patient,
    scope: "p1",
    field,
    value,
    actor: "actor" as never,
    replica: replica as never,
    vv,
    at: 0,
  };
}

const status: StateClass = {
  kind: "state",
  absorbing: ["deceased"],
  reversible: ["in_treatment", "completed"],
};

describe("resolveAttribute", () => {
  it("the causally later operation wins", () => {
    const older = op("1", "a", { a: 1 }, "name", "Ana");
    const newer = op("2", "a", { a: 2 }, "name", "Ana Beatriz");
    expect(resolveAttribute([older, newer])?.value).toBe("Ana Beatriz");
  });

  it("preserves the loser, which is what makes LWW defensible here", () => {
    const older = op("1", "a", { a: 1 }, "name", "Ana");
    const newer = op("2", "a", { a: 2 }, "name", "Ana Beatriz");
    expect(resolveAttribute([older, newer])?.superseded).toEqual(["1"]);
  });

  it("reports a sequential edit as superseded, never as concurrent", () => {
    const v1 = op("1", "a", { a: 1 }, "field", "v1");
    const v2 = op("2", "a", { a: 2 }, "field", "v2");
    const r = resolveAttribute([v1, v2]);
    expect(r?.winner).toBe("2");
    expect(r?.superseded).toEqual(["1"]);
    expect(r?.concurrent).toEqual([]);
  });

  it("reports two replicas writing without seeing each other as concurrent", () => {
    const a = op("1", "a", { a: 1 }, "field", "A");
    const b = op("2", "b", { b: 1 }, "field", "B");
    const r = resolveAttribute([a, b]);
    expect(r?.winner).toBe("2");
    expect(r?.superseded).toEqual([]);
    expect(r?.concurrent).toEqual(["1"]);
  });

  it("separates the two in one resolution", () => {
    const v1 = op("1", "b", { b: 1 }, "field", "v1");
    const v2 = op("2", "b", { b: 2 }, "field", "v2");
    const w = op("3", "a", { a: 1 }, "field", "w");
    const r = resolveAttribute([v1, v2, w]);
    expect(r?.winner).toBe("2");
    expect(r?.superseded).toEqual(["1"]);
    expect(r?.concurrent).toEqual(["3"]);
    expect(r?.overridden).toEqual([]);
  });

  it("leaves overridden empty for a plain LWW field", () => {
    const v1 = op("1", "a", { a: 1 }, "field", "v1");
    const v2 = op("2", "a", { a: 2 }, "field", "v2");
    const w = op("3", "b", { b: 1 }, "field", "w");
    expect(resolveAttribute([v1, v2, w])?.overridden).toEqual([]);
  });

  it("breaks ties among concurrents deterministically", () => {
    const x = op("1", "a", { a: 1 }, "city", "Santos");
    const y = op("2", "b", { b: 1 }, "city", "Sao Paulo");
    expect(resolveAttribute([x, y])?.value).toBe("Sao Paulo");
    expect(resolveAttribute([y, x])?.value).toBe("Sao Paulo");
  });

  it("does not depend on input order", () => {
    const ops = [
      op("1", "a", { a: 1 }, "name", "A"),
      op("2", "b", { b: 1 }, "name", "B"),
      op("3", "a", { a: 2, b: 1 }, "name", "C"),
    ];
    const expected = resolveAttribute(ops)?.value;
    for (const perm of [
      [2, 0, 1],
      [1, 2, 0],
      [2, 1, 0],
    ]) {
      expect(resolveAttribute(perm.map((i) => ops[i]!))?.value).toBe(expected);
    }
  });

  it("returns undefined with no operations", () => {
    expect(resolveAttribute([])).toBeUndefined();
  });
});

describe("resolveState", () => {
  it("deceased absorbs, even if written earlier", () => {
    const death = op("1", "a", { a: 1 }, "status", "deceased");
    const after = op("2", "b", { b: 1 }, "status", "in_treatment");
    expect(resolved(resolveState([death, after], status))?.value).toBe("deceased");
  });

  it("a late replica does not resurrect the patient", () => {
    const death = op("1", "a", { a: 1 }, "status", "deceased");
    const late = op("2", "b", { a: 1, b: 1 }, "status", "in_treatment");
    expect(resolved(resolveState([death, late], status))?.value).toBe("deceased");
  });

  it("the absorbed operation stays recorded, not discarded", () => {
    const death = op("1", "a", { a: 1 }, "status", "deceased");
    const late = op("2", "b", { a: 1, b: 1 }, "status", "in_treatment");
    const r = resolved(resolveState([death, late], status));
    expect(r?.superseded).toEqual([]);
    expect(r?.concurrent).toEqual([]);
    expect(r?.overridden).toEqual(["2"]);
  });

  it("classifies a write that dominated the winner as overridden, not concurrent", () => {
    const death = op("1", "a", { a: 1 }, "status", "deceased");
    const late = op("2", "a", { a: 2 }, "status", "in_treatment");
    const r = resolved(resolveState([death, late], status));
    expect(r?.overridden).toEqual(["2"]);
    expect(r?.concurrent).toEqual([]);
    expect(r?.superseded).toEqual([]);
  });

  it("resolves a state field with the same separation", () => {
    const v1 = op("1", "b", { b: 1 }, "status", "in_treatment");
    const v2 = op("2", "b", { b: 2 }, "status", "completed");
    const w = op("3", "a", { a: 1 }, "status", "in_treatment");
    const r = resolved(resolveState([v1, v2, w], status));
    expect(r?.winner).toBe("2");
    expect(r?.superseded).toEqual(["1"]);
    expect(r?.concurrent).toEqual(["3"]);
    expect(r?.overridden).toEqual([]);
  });

  it("IN TREATMENT merged with COMPLETED never produces deceased", () => {
    const x = op("1", "a", { a: 1 }, "status", "in_treatment");
    const y = op("2", "b", { b: 1 }, "status", "completed");
    const r = resolved(resolveState([x, y], status));
    expect(r?.value).not.toBe("deceased");
    expect(["in_treatment", "completed"]).toContain(r?.value);
  });

  it("relapse is recordable: completed goes back to in treatment", () => {
    const end = op("1", "a", { a: 1 }, "status", "completed");
    const relapse = op("2", "a", { a: 2 }, "status", "in_treatment");
    expect(resolved(resolveState([end, relapse], status))?.value).toBe("in_treatment");
  });

  it("reports unresolved when operations exist but none carries a declared value", () => {
    const ops = [op("1", "a", { a: 1 }, "status", "em_remissao")];
    const r = resolveState(ops, status);
    expect(r).toEqual({ unresolved: true, candidates: ["1"] });
  });

  it("still returns undefined when there are no operations at all", () => {
    expect(resolveState([], status)).toBeUndefined();
  });

  it("a declared value alongside an undeclared one still resolves normally", () => {
    const declared = op("1", "a", { a: 1 }, "status", "deceased");
    const undeclared = op("2", "b", { b: 1 }, "status", "em_remissao");
    expect(resolveState([declared, undeclared], status)).toEqual({
      value: "deceased",
      winner: "1",
      superseded: [],
      concurrent: ["2"],
      overridden: [],
    });
  });

  it("deceased absorbs regardless of input order", () => {
    const ops = [
      op("1", "a", { a: 1 }, "status", "in_treatment"),
      op("2", "b", { b: 1 }, "status", "deceased"),
      op("3", "c", { c: 1 }, "status", "completed"),
    ];
    for (const perm of [
      [0, 1, 2],
      [2, 1, 0],
      [1, 0, 2],
      [2, 0, 1],
    ]) {
      expect(
        resolved(
          resolveState(
            perm.map((i) => ops[i]!),
            status,
          ),
        )?.value,
      ).toBe("deceased");
    }
  });
});

describe("Resolution partition", () => {
  it("puts every loser in exactly one bucket", () => {
    // sequential edit: superseded
    assertPartition(
      ["1", "2"],
      resolveAttribute([
        op("1", "a", { a: 1 }, "field", "v1"),
        op("2", "a", { a: 2 }, "field", "v2"),
      ]),
    );

    // disjoint replicas: concurrent
    assertPartition(
      ["1", "2"],
      resolveAttribute([
        op("1", "a", { a: 1 }, "field", "A"),
        op("2", "b", { b: 1 }, "field", "B"),
      ]),
    );

    // one superseded, one concurrent
    assertPartition(
      ["1", "2", "3"],
      resolveAttribute([
        op("1", "a", { a: 1 }, "field", "v1"),
        op("2", "a", { a: 2 }, "field", "v2"),
        op("3", "b", { b: 1 }, "field", "w"),
      ]),
    );

    // absorbing override
    assertPartition(
      ["1", "2"],
      resolved(
        resolveState(
          [
            op("1", "a", { a: 1 }, "status", "deceased"),
            op("2", "a", { a: 2 }, "status", "in_treatment"),
          ],
          status,
        ),
      ),
    );

    // all three buckets at once
    assertPartition(
      ["1", "2", "3", "4"],
      resolved(
        resolveState(
          [
            op("1", "a", { a: 1 }, "status", "in_treatment"),
            op("2", "a", { a: 2 }, "status", "deceased"),
            op("3", "b", { b: 1 }, "status", "in_treatment"),
            op("4", "a", { a: 3 }, "status", "in_treatment"),
          ],
          status,
        ),
      ),
    );
  });
});
