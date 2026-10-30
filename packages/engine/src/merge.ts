import type { OpId, ReplicaId } from "./ids.js";
import type { AttributeOp } from "./op.js";
import type { StateClass } from "./schema.js";
import { compareVV, type VersionVector } from "./vv.js";

/** All resolution reads of an operation: who wrote it, where it sits causally, and what it decided. */
export type Decision<T> = {
  readonly id: OpId;
  readonly replica: ReplicaId;
  readonly vv: VersionVector;
  readonly value: T;
};

export type Resolution<T> = {
  readonly value: T;
  readonly winner: OpId;
  /** The winner causally dominates these — ordinary edit history, not a conflict. */
  readonly superseded: readonly OpId[];
  /** Neither dominates the other — a genuine conflict. */
  readonly concurrent: readonly OpId[];
  /** Dominates the winner and lost anyway — a deliberate policy override, not a race. */
  readonly overridden: readonly OpId[];
};

/** Operations exist but none carries a value the schema declares as absorbing or reversible. */
export type Unresolved = {
  readonly unresolved: true;
  readonly candidates: readonly OpId[];
};

/** Operations no other causally dominates — always at least one. */
export function maximal<T extends { readonly id: OpId; readonly vv: VersionVector }>(
  ops: readonly T[],
): T[] {
  return ops.filter((op) => !ops.some((o) => o.id !== op.id && compareVV(o.vv, op.vv) === "after"));
}

/**
 * Tie-break among concurrents: highest replica id, then highest op id. Picks
 * what's displayed, never what's retained. The separator must sort below
 * every character the id alphabet uses (space 0x20 < hex digits) or two ops
 * from the same replica could compare in the wrong order.
 */
export function breakTie<T extends { readonly id: OpId; readonly replica: ReplicaId }>(
  ops: readonly T[],
): T {
  let best = ops[0]!;
  for (const o of ops) {
    if (`${o.replica} ${o.id}` > `${best.replica} ${best.id}`) best = o;
  }
  return best;
}

function withLosers<T>(
  all: readonly Decision<unknown>[],
  winner: Decision<unknown>,
  value: T,
): Resolution<T> {
  const rest = all.filter((o) => o.id !== winner.id);
  const superseded: OpId[] = [];
  const concurrent: OpId[] = [];
  const overridden: OpId[] = [];
  // Classified relative to the actual winner, not a global causal frontier.
  for (const o of rest) {
    switch (compareVV(o.vv, winner.vv)) {
      case "before":
        superseded.push(o.id);
        break;
      case "after":
        // Dominates the winner and still lost — an override, not a race.
        overridden.push(o.id);
        break;
      case "equal":
      case "concurrent":
        concurrent.push(o.id);
        break;
    }
  }
  return { value, winner: winner.id, superseded, concurrent, overridden };
}

export function resolveAttribute<T>(ops: readonly Decision<T>[]): Resolution<T> | undefined {
  if (ops.length === 0) return undefined;
  const winner = breakTie(maximal(ops));
  return withLosers(ops, winner, winner.value);
}

/**
 * Resolves as the product of two lattices — a monotonic absorbing-state flag
 * and an LWW register over reversible states — not a single lattice over the
 * full state set.
 */
export function resolveState(
  ops: readonly AttributeOp[],
  fc: StateClass,
): Resolution<string> | Unresolved | undefined {
  if (ops.length === 0) return undefined;

  const precedence = (o: AttributeOp) => fc.absorbing.indexOf(o.value as string);
  const absorbingOps = ops.filter((o) => precedence(o) >= 0);

  if (absorbingOps.length > 0) {
    const strongest = Math.min(...absorbingOps.map(precedence));
    const winner = breakTie(absorbingOps.filter((o) => precedence(o) === strongest));
    return withLosers(ops, winner, winner.value as string);
  }

  const reversibleOps = ops.filter(
    (o) => typeof o.value === "string" && fc.reversible.includes(o.value),
  );
  // Distinct from "nothing was ever written": operations exist, none carries
  // a value this class declares.
  if (reversibleOps.length === 0) return { unresolved: true, candidates: ops.map((o) => o.id) };
  const winner = breakTie(maximal(reversibleOps));
  return withLosers(ops, winner, winner.value as string);
}
