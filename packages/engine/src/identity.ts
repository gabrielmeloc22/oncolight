import { type EntityRef, entityKey, type OpId } from "./ids.js";
import { maximal, resolveAttribute } from "./merge.js";
import type { IdentityOp, IdentityVerdict, Op } from "./op.js";

/** Canonical order, so a pair reads the same however the two entities were named. */
function ordered(a: EntityRef, b: EntityRef): readonly [EntityRef, EntityRef] {
  return entityKey(a) <= entityKey(b) ? [a, b] : [b, a];
}

/** The same key whichever way round the two entities are given. */
export function pairKey(a: EntityRef, b: EntityRef): string {
  const [first, second] = ordered(a, b);
  return `${entityKey(first)}|${entityKey(second)}`;
}

export type IdentityPair = {
  readonly key: string;
  readonly entities: readonly [EntityRef, EntityRef];
  readonly verdict: IdentityVerdict;
  /**
   * Every operation deciding this pair, when two no other dominates decided it
   * differently; empty when the log settles it. Two people who both judged the
   * entities the same while naming different survivors agreed, since which one
   * survives is derived from the pair rather than written by either of them.
   */
  readonly disputed: readonly OpId[];
};

type Group = { readonly entities: readonly [EntityRef, EntityRef]; readonly ops: IdentityOp[] };

/** One entry per pair any identity operation decides, ordered by pair key. */
export function identityPairs(ops: readonly Op[]): readonly IdentityPair[] {
  const groups = new Map<string, Group>();
  for (const op of ops) {
    if (op.type !== "identity") continue;
    const key = pairKey(op.entity, op.absorbs);
    const group = groups.get(key);
    if (group) group.ops.push(op);
    else groups.set(key, { entities: ordered(op.entity, op.absorbs), ops: [op] });
  }

  const pairs: IdentityPair[] = [];
  for (const [key, group] of groups) {
    // A pair's verdict merges exactly as an attribute does; a group is never empty.
    const r = resolveAttribute(group.ops.map((op) => ({ ...op, value: op.verdict })))!;
    const dissent = maximal(group.ops).some((op) => op.verdict !== r.value);
    pairs.push({
      key,
      entities: group.entities,
      verdict: r.value,
      disputed: dissent ? [r.winner, ...r.concurrent] : [],
    });
  }
  return pairs.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export type Absorption = {
  readonly absorbed: EntityRef;
  /** Stands for the whole connected component, not merely the other side of one pair. */
  readonly survivor: EntityRef;
};

/**
 * One entry per entity another absorbs, ordered by the absorbed entity's key.
 * Pairs judged the same join one component whose smallest key survives, so two
 * replicas that named different survivors still converge on the same one.
 *
 * A disputed pair absorbs nothing. Absorbing one would hide an entity because a
 * tiebreak went one way, which decides the disagreement instead of escalating
 * it; both sides stay visible until a decision dominates.
 */
export function absorptionsOf(pairs: readonly IdentityPair[]): readonly Absorption[] {
  const refs = new Map<string, EntityRef>();
  const parent = new Map<string, string>();
  const same = pairs.filter((pair) => pair.verdict === "same" && pair.disputed.length === 0);
  for (const pair of same) {
    for (const entity of pair.entities) {
      const key = entityKey(entity);
      refs.set(key, entity);
      if (!parent.has(key)) parent.set(key, key);
    }
  }

  function root(key: string): string {
    let at = key;
    let next = parent.get(at);
    while (next !== undefined && next !== at) {
      at = next;
      next = parent.get(at);
    }
    return at;
  }

  for (const [a, b] of same.map((pair) => pair.entities)) {
    const rootA = root(entityKey(a));
    const rootB = root(entityKey(b));
    if (rootA === rootB) continue;
    if (rootA < rootB) parent.set(rootB, rootA);
    else parent.set(rootA, rootB);
  }

  const absorptions: Absorption[] = [];
  for (const key of [...parent.keys()].sort()) {
    const survivorKey = root(key);
    if (survivorKey === key) continue;
    const absorbed = refs.get(key);
    const survivor = refs.get(survivorKey);
    if (absorbed && survivor) absorptions.push({ absorbed, survivor });
  }
  return absorptions;
}
