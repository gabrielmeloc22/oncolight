import { type EntityRef, entityKey, type OpId, type Scope, sameEntity } from "./ids.js";
import {
  breakTie,
  maximal,
  type Resolution,
  resolveAttribute,
  resolveState,
  type Unresolved,
} from "./merge.js";
import { type AmendmentOp, type AttributeOp, type EventOp, isRetraction, type Op } from "./op.js";
import { fieldClassOf, type Schema } from "./schema.js";

export type Store<T> = {
  get(): T;
  subscribe(listener: (value: T) => void): () => void;
};

/** A pure fold over the set of operations. */
export type Projection<T> = {
  readonly name: string;
  /**
   * Declares that every operation this projection reads carries this scope, so
   * folding over that bucket must equal folding over the whole log. Absent means
   * the projection concerns the whole log and is handed all of it.
   */
  readonly scope?: Scope;
  fold(ops: readonly Op[], schema: Schema): T;
};

/** A derived index: rebuilding it from `ops` costs one pass, discarding it costs only speed. */
export function groupByScope(ops: readonly Op[]): Map<Scope, Op[]> {
  const byScope = new Map<Scope, Op[]>();
  for (const op of ops) {
    const bucket = byScope.get(op.scope);
    if (bucket) bucket.push(op);
    else byScope.set(op.scope, [op]);
  }
  return byScope;
}

export function createStore<T>(initial: T): {
  store: Store<T>;
  set(value: T): void;
  hasListeners(): boolean;
} {
  let current = initial;
  const listeners = new Set<(value: T) => void>();
  return {
    store: {
      get: () => current,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    set(value) {
      current = value;
      for (const listener of [...listeners]) listener(value);
    },
    hasListeners: () => listeners.size > 0,
  };
}

function amendmentsByTarget(ops: readonly Op[]): Map<string, AmendmentOp[]> {
  const byTarget = new Map<string, AmendmentOp[]>();
  for (const op of ops) {
    if (op.type !== "amendment") continue;
    const list = byTarget.get(op.target);
    if (list) list.push(op);
    else byTarget.set(op.target, [op]);
  }
  return byTarget;
}

/** Ids of operations retracted by an amendment. */
export function retractedIds(ops: readonly Op[]): ReadonlySet<OpId> {
  const out = new Set<OpId>();
  for (const op of ops) if (op.type === "amendment" && isRetraction(op)) out.add(op.target);
  return out;
}

/**
 * Substitutes a `replaces` amendment's value before resolution, so the field
 * class governs it like an original value — applying it only to the winner,
 * after resolution, would let an amendment bypass the absorbing-state
 * lattice. Amendable one level deep only; the operation itself is never mutated.
 */
function withReplacement(
  op: AttributeOp,
  byTarget: Map<string, AmendmentOp[]>,
  retracted: ReadonlySet<OpId>,
): AttributeOp {
  const replacements = (byTarget.get(op.id) ?? []).filter(
    (a) => !isRetraction(a) && !retracted.has(a.id),
  );
  if (replacements.length === 0) return op;
  const winner = breakTie(maximal(replacements));
  const value = (winner.payload as { replaces: Record<string, unknown> }).replaces.value;
  // `vv` becomes the amendment's; `id`/`replica` stay the corrected op's.
  return { ...op, value, vv: winner.vv };
}

/** Two or more corrections of one operation, none causally dominant. */
export type CorrectionConflict = {
  readonly target: OpId;
  readonly entity: EntityRef;
  /** Sorted; none of these is privileged. */
  readonly ops: readonly OpId[];
};

/**
 * Every operation more than one surviving (non-retracted) correction competes
 * over. Concurrent retractions of the same target are not a conflict — both
 * discard nothing — but a `replaces` among them is, since the one not chosen
 * is displayed nowhere. Deterministic: ids and result are both sorted.
 */
export function correctionConflicts(ops: readonly Op[]): readonly CorrectionConflict[] {
  const retracted = retractedIds(ops);
  const byTarget = new Map<OpId, AmendmentOp[]>();
  for (const op of ops) {
    if (op.type !== "amendment") continue;
    if (retracted.has(op.id)) continue;
    const list = byTarget.get(op.target);
    if (list) list.push(op);
    else byTarget.set(op.target, [op]);
  }
  if (byTarget.size === 0) return [];

  const byId = new Map<OpId, Op>();
  for (const op of ops) byId.set(op.id, op);

  const out: CorrectionConflict[] = [];
  for (const [target, competing] of byTarget) {
    const top = maximal(competing);
    if (top.length < 2) continue;
    if (top.every((a) => isRetraction(a))) continue;
    const corrected = byId.get(target);
    // Target hasn't arrived yet; no entity to attribute the conflict to.
    if (!corrected) continue;
    out.push({ target, entity: corrected.entity, ops: top.map((a) => a.id).sort() });
  }
  return out.sort((a, b) => (a.target < b.target ? -1 : 1));
}

/** Sentinel for a field with operations but no schema-declared candidate. */
export const UNRESOLVED = Symbol("unresolved");

/** Resolves an entity's attribute fields, keeping the full Resolution/Unresolved rather than just the winning value. */
export function resolutionsOf(
  ops: readonly Op[],
  entity: EntityRef,
  schema: Schema,
): ReadonlyMap<string, Resolution<unknown> | Unresolved> {
  const amendments = amendmentsByTarget(ops);
  const retracted = retractedIds(ops);

  const byField = new Map<string, AttributeOp[]>();
  for (const op of ops) {
    if (op.type !== "attribute") continue;
    if (!sameEntity(op.entity, entity)) continue;
    if (retracted.has(op.id)) continue;
    const amended = withReplacement(op, amendments, retracted);
    const list = byField.get(op.field);
    if (list) list.push(amended);
    else byField.set(op.field, [amended]);
  }

  const result = new Map<string, Resolution<unknown> | Unresolved>();
  for (const [field, list] of byField) {
    const fieldClass = fieldClassOf(schema, entity.kind, field);
    const r =
      fieldClass?.kind === "state" ? resolveState(list, fieldClass) : resolveAttribute(list);
    if (r === undefined) continue;
    result.set(field, r);
  }
  return result;
}

/** The fold nearly every projection uses. */
export function attributesOf(
  ops: readonly Op[],
  entity: EntityRef,
  schema: Schema,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [field, r] of resolutionsOf(ops, entity, schema)) {
    result[field] = "unresolved" in r ? UNRESOLVED : r.value;
  }
  return result;
}

/** Events of a kind within a scope, with amendments applied: retracted events omitted, `replaces` payloads merged in. */
export function eventsOf(ops: readonly Op[], kind: string, scope: Scope): readonly EventOp[] {
  const retracted = retractedIds(ops);
  const byTarget = new Map<OpId, AmendmentOp[]>();
  for (const op of ops) {
    if (op.type !== "amendment") continue;
    if (retracted.has(op.id)) continue;
    if (!("replaces" in op.payload)) continue;
    const list = byTarget.get(op.target);
    if (list) list.push(op);
    else byTarget.set(op.target, [op]);
  }

  const out: EventOp[] = [];
  for (const op of ops) {
    if (op.type !== "event" || op.entity.kind !== kind || op.scope !== scope) continue;
    if (retracted.has(op.id)) continue;
    const amendments = byTarget.get(op.id);
    if (!amendments) {
      out.push(op);
      continue;
    }
    const winner = breakTie(maximal(amendments));
    const replacement = (winner.payload as { replaces: Record<string, unknown> }).replaces;
    out.push({ ...op, payload: { ...op.payload, ...replacement } });
  }
  return out;
}

/** An entity exists if and only if some operation references it. */
export function entitiesOf(ops: readonly Op[], kind: string): EntityRef[] {
  const seen = new Map<string, EntityRef>();
  for (const op of ops) {
    if (op.entity.kind === kind) seen.set(entityKey(op.entity), op.entity);
  }
  return [...seen.values()];
}
