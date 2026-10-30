import { describe, expect, it } from "vitest";
import { absorptionsOf, identityPairs, pairKey } from "./identity.js";
import type { EntityRef } from "./ids.js";
import type { IdentityOp, IdentityVerdict, Op } from "./op.js";

const ref = (id: string): EntityRef => ({ kind: "item", id });

/** Builds an identity operation with an explicit version vector. */
function decided(
  id: string,
  replica: string,
  vv: Record<string, number>,
  entity: string,
  absorbs: string,
  verdict: IdentityVerdict,
): IdentityOp {
  return {
    type: "identity",
    id: id as never,
    entity: ref(entity),
    absorbs: ref(absorbs),
    verdict,
    scope: "__workspace__",
    actor: "someone" as never,
    replica: replica as never,
    vv,
    at: 0,
  };
}

function absorbedBy(ops: readonly Op[]): Record<string, string> {
  return Object.fromEntries(
    absorptionsOf(identityPairs(ops)).map((a) => [a.absorbed.id, a.survivor.id]),
  );
}

describe("pairKey", () => {
  it("keys a pair the same whichever way round the two entities are given", () => {
    expect(pairKey(ref("b"), ref("a"))).toBe(pairKey(ref("a"), ref("b")));
  });

  it("keeps pairs of different entities apart", () => {
    expect(pairKey(ref("a"), ref("b"))).not.toBe(pairKey(ref("a"), ref("c")));
  });

  it("keeps two kinds that use the same ids in separate pairs", () => {
    expect(pairKey({ kind: "other", id: "a" }, { kind: "other", id: "b" })).not.toBe(
      pairKey(ref("a"), ref("b")),
    );
  });
});

const unrelated: Op = {
  type: "attribute",
  id: "u1" as never,
  entity: ref("x"),
  scope: "__workspace__",
  field: "label",
  value: "anything",
  actor: "someone" as never,
  replica: "a" as never,
  vv: { a: 1 },
  at: 0,
};

describe("identityPairs", () => {
  it("finds nothing in a log that holds no identity operation", () => {
    expect(identityPairs([unrelated])).toEqual([]);
  });

  it("groups both directions of the same pair into one entry", () => {
    const pairs = identityPairs([
      decided("o1", "a", { a: 1 }, "x", "y", "same"),
      decided("o2", "a", { a: 2 }, "y", "x", "same"),
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]?.entities.map((e) => e.id)).toEqual(["x", "y"]);
  });

  it("lets a later verdict supersede an earlier one without disputing it", () => {
    const pairs = identityPairs([
      decided("o1", "a", { a: 1 }, "x", "y", "same"),
      decided("o2", "a", { a: 2 }, "x", "y", "distinct"),
    ]);
    expect(pairs[0]).toMatchObject({ verdict: "distinct", disputed: [] });
  });

  it("leaves two concurrent verdicts that agree undisputed, whoever was named survivor", () => {
    const pairs = identityPairs([
      decided("o1", "a", { a: 1 }, "x", "y", "same"),
      decided("o2", "b", { b: 1 }, "y", "x", "same"),
    ]);
    expect(pairs[0]).toMatchObject({ verdict: "same", disputed: [] });
  });

  it("disputes two concurrent verdicts that disagree, naming every operation involved", () => {
    const pairs = identityPairs([
      decided("o1", "a", { a: 1 }, "x", "y", "same"),
      decided("o2", "b", { b: 1 }, "x", "y", "distinct"),
    ]);
    expect([...(pairs[0]?.disputed ?? [])].sort()).toEqual(["o1", "o2"]);
  });

  it("stops disputing a pair once one decision dominates both sides", () => {
    const pairs = identityPairs([
      decided("o1", "a", { a: 1 }, "x", "y", "same"),
      decided("o2", "b", { b: 1 }, "x", "y", "distinct"),
      decided("o3", "a", { a: 2, b: 1 }, "x", "y", "same"),
    ]);
    expect(pairs[0]).toMatchObject({ verdict: "same", disputed: [] });
  });

  // The pair decided first is the one that sorts second, so the order asserted here
  // is the pair key's and never the log's.
  it("keeps separate pairs separate and in key order, disputing only the one that disagrees", () => {
    const pairs = identityPairs([
      decided("o1", "a", { a: 1 }, "x", "z", "same"),
      decided("o2", "a", { a: 2 }, "x", "y", "same"),
      decided("o3", "b", { b: 1 }, "x", "y", "distinct"),
    ]);
    expect(pairs.map((p) => [p.entities.map((e) => e.id), p.disputed.length])).toEqual([
      [["x", "y"], 2],
      [["x", "z"], 0],
    ]);
  });
});

describe("absorptionsOf", () => {
  it("absorbs nothing from a pair judged distinct", () => {
    expect(absorbedBy([decided("o1", "a", { a: 1 }, "x", "y", "distinct")])).toEqual({});
  });

  it("keeps the smallest id of the pair, not the one the writer named as survivor", () => {
    expect(absorbedBy([decided("o1", "a", { a: 1 }, "y", "x", "same")])).toEqual({ y: "x" });
  });

  it("converges on one survivor when two replicas concurrently named different ones", () => {
    const ops = [
      decided("o1", "a", { a: 1 }, "x", "y", "same"),
      decided("o2", "b", { b: 1 }, "y", "x", "same"),
    ];
    expect(absorbedBy(ops)).toEqual({ y: "x" });
    expect(absorbedBy([...ops].reverse())).toEqual({ y: "x" });
  });

  it("folds a chain of pairs into the single smallest id of the whole component", () => {
    const ops = [
      decided("o1", "a", { a: 1 }, "z", "y", "same"),
      decided("o2", "a", { a: 2 }, "y", "x", "same"),
    ];
    expect(absorbedBy(ops)).toEqual({ y: "x", z: "x" });
    expect(absorbedBy([...ops].reverse())).toEqual({ y: "x", z: "x" });
  });

  // One id being a prefix of another puts the pair keys out of component order, so
  // the survivor sits two links away rather than one.
  it("folds a component whose pairs sort out of order onto its smallest id", () => {
    const ops = [
      decided("o1", "a", { a: 1 }, "ab", "b", "same"),
      decided("o2", "a", { a: 2 }, "a", "ab", "same"),
    ];
    expect(absorbedBy(ops)).toEqual({ ab: "a", b: "a" });
    expect(absorbedBy([...ops].reverse())).toEqual({ ab: "a", b: "a" });
  });

  it("leaves two components apart when nothing joins them", () => {
    expect(
      absorbedBy([
        decided("o1", "a", { a: 1 }, "x", "y", "same"),
        decided("o2", "a", { a: 2 }, "p", "q", "same"),
      ]),
    ).toEqual({ y: "x", q: "p" });
  });

  it("releases an absorbed entity once a later decision calls the pair distinct", () => {
    expect(
      absorbedBy([
        decided("o1", "a", { a: 1 }, "x", "y", "same"),
        decided("o2", "a", { a: 2 }, "x", "y", "distinct"),
      ]),
    ).toEqual({});
  });

  it("absorbs nothing while a pair is disputed, so neither entity vanishes on a tiebreak", () => {
    // The tiebreak takes the highest replica id, so `same` stands as the verdict.
    // Absorbing on it would hide `y` because of the id, settling what two people
    // disagree about rather than putting it in front of them.
    const ops = [
      decided("o1", "a", { a: 1 }, "x", "y", "distinct"),
      decided("o2", "b", { b: 1 }, "x", "y", "same"),
    ];
    expect(identityPairs(ops)[0]?.verdict).toBe("same");
    expect(identityPairs(ops)[0]?.disputed).toHaveLength(2);
    expect(absorbedBy(ops)).toEqual({});
  });

  it("absorbs once a decision made knowing both sides settles a dispute as the same", () => {
    const ops = [
      decided("o1", "a", { a: 1 }, "x", "y", "distinct"),
      decided("o2", "b", { b: 1 }, "x", "y", "same"),
      decided("o3", "a", { a: 2, b: 1 }, "x", "y", "same"),
    ];
    expect(identityPairs(ops)[0]?.disputed).toEqual([]);
    expect(absorbedBy(ops)).toEqual({ y: "x" });
  });
});
