import {
  type ActorId,
  type EntityRef,
  entityKey,
  newOpId,
  type OpId,
  type ReplicaId,
  sameEntity,
} from "./ids.js";
import type { Op, OpDraft } from "./op.js";
import {
  correctionConflicts,
  createStore,
  entitiesOf,
  type Projection,
  resolutionsOf,
  retractedIds,
  type Store,
} from "./projection.js";
import type { Schema } from "./schema.js";
import type { OpStore } from "./store.js";
import { bump, EMPTY_VV, joinVV, type VersionVector } from "./vv.js";

/** Two writes the log holds concurrently, with no automatic winner. */
export type Divergence =
  | {
      readonly kind: "value";
      readonly entity: EntityRef;
      readonly field: string;
      /** Includes the displayed winner, not just the losing writes. */
      readonly ops: readonly OpId[];
    }
  | {
      readonly kind: "correction";
      readonly entity: EntityRef;
      readonly target: OpId;
      /** None of these is privileged. */
      readonly ops: readonly OpId[];
    };

export type ImportResult = {
  readonly applied: number;
  readonly duplicates: number;
  /** replica -> how many positions are missing before the highest known */
  readonly gaps: Readonly<Record<string, number>>;
  /** One entry per conflicting field or correction on an entity this import touched. */
  readonly divergences: readonly Divergence[];
};

export type OpView = Op & { readonly retracted: boolean };

export type Engine = {
  readonly record: {
    commit(drafts: readonly OpDraft[]): Promise<void>;
    select<T>(p: Projection<T>): Store<T>;
    history(ref: EntityRef): Store<readonly OpView[]>;
  };
  readonly replication: {
    /**
     * Every operation the destination's version vector doesn't have, grouped by
     * replica and ascending by that replica's own sequence. A caller that sends
     * this in batches needs each confirmed batch to be a contiguous prefix per
     * replica, or progress-tracking will strand unsent ops.
     */
    export(known: VersionVector): readonly Op[];
    import(ops: readonly Op[]): Promise<ImportResult>;
    vv(): VersionVector;
    /** Recomputed over the whole log on every call; not cached. */
    divergences(): readonly Divergence[];
    /** Fires after every commit and import. */
    subscribe(listener: () => void): () => void;
  };
};

export type EngineDeps = {
  readonly store: OpStore;
  readonly schema: Schema;
  readonly actor: ActorId;
  readonly replica: ReplicaId;
  readonly now?: () => number;
};

/** Total order: replica, then that replica's own sequence. */
function byReplicaSequence(a: Op, b: Op): number {
  if (a.replica !== b.replica) return a.replica < b.replica ? -1 : 1;
  return (a.vv[a.replica] ?? 0) - (b.vv[b.replica] ?? 0);
}

export async function createEngine(deps: EngineDeps): Promise<Engine> {
  const now = deps.now ?? (() => Date.now());
  const ops: Op[] = [...(await deps.store.all())];
  const knownIds = new Set<string>(ops.map((o) => o.id));
  let vv: VersionVector = ops.reduce<VersionVector>((acc, o) => joinVV(acc, o.vv), EMPTY_VV);

  type Slot<T> = {
    readonly store: Store<T>;
    refresh(): void;
    markStale(): void;
    isStale(): boolean;
    hasListeners(): boolean;
  };

  /** Lazily refreshed: a stale slot recomputes on next read or subscribe. */
  function makeSlot<T>(compute: () => T): Slot<T> {
    const inner = createStore(compute());
    let stale = false;
    function refreshIfStale(): void {
      if (stale) {
        inner.set(compute());
        stale = false;
      }
    }
    const store: Store<T> = {
      get: () => {
        refreshIfStale();
        return inner.store.get();
      },
      subscribe(listener) {
        // React's useSyncExternalStore re-reads right after subscribing, so a
        // stale value must be refreshed before, not after, attaching.
        refreshIfStale();
        return inner.store.subscribe(listener);
      },
    };
    return {
      store,
      refresh() {
        inner.set(compute());
        stale = false;
      },
      markStale() {
        stale = true;
      },
      isStale: () => stale,
      hasListeners: inner.hasListeners,
    };
  }

  const projections = new Map<Projection<never>, Slot<never>>();
  const histories = new Map<string, Slot<readonly OpView[]> & { ref: EntityRef }>();

  /** Sorted by `at` descending (display order, not merge order); ties broken by `id`. */
  function historyOf(ref: EntityRef): readonly OpView[] {
    const retracted = retractedIds(ops);
    return ops
      .filter((o) => sameEntity(o.entity, ref))
      .map((o) => ({ ...o, retracted: retracted.has(o.id) }))
      .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
  }

  function computeGaps(): Record<string, number> {
    const highest = new Map<string, number>();
    const counts = new Map<string, number>();
    for (const o of ops) {
      counts.set(o.replica, (counts.get(o.replica) ?? 0) + 1);
      for (const [r, seq] of Object.entries(o.vv)) {
        highest.set(r, Math.max(highest.get(r) ?? 0, seq));
      }
    }
    const result: Record<string, number> = {};
    for (const [r, m] of highest) {
      const missing = m - (counts.get(r) ?? 0);
      if (missing > 0) result[r] = missing;
    }
    return result;
  }

  function entitiesTouchedBy(touching: readonly Op[]): EntityRef[] {
    const kinds = new Set(touching.map((o) => o.entity.kind));
    const out: EntityRef[] = [];
    for (const kind of kinds) out.push(...entitiesOf(touching, kind));
    return out;
  }

  /** Resolves fields against the full log, restricted to the touched entities. */
  function computeDivergences(touched: readonly EntityRef[]): Divergence[] {
    const divergences: Divergence[] = [];
    for (const entity of touched) {
      for (const [field, r] of resolutionsOf(ops, entity, deps.schema)) {
        if ("unresolved" in r || r.concurrent.length === 0) continue;
        divergences.push({ kind: "value", entity, field, ops: [r.winner, ...r.concurrent] });
      }
    }
    for (const c of correctionConflicts(ops)) {
      if (!touched.some((e) => sameEntity(e, c.entity))) continue;
      divergences.push({ kind: "correction", entity: c.entity, target: c.target, ops: c.ops });
    }
    return divergences;
  }

  const changeListeners = new Set<() => void>();

  function recompute(): void {
    for (const slot of projections.values()) {
      if (slot.hasListeners()) slot.refresh();
      else slot.markStale();
    }
    for (const h of histories.values()) {
      if (h.hasListeners()) h.refresh();
      else h.markStale();
    }
    for (const listener of changeListeners) listener();
  }

  return {
    record: {
      async commit(drafts) {
        if (drafts.length === 0) return;
        let next = vv;
        const newOps: Op[] = [];
        for (const d of drafts) {
          next = bump(next, deps.replica);
          newOps.push({
            ...d,
            id: newOpId(),
            actor: deps.actor,
            replica: deps.replica,
            vv: next,
            at: now(),
          } as Op);
        }
        await deps.store.append(newOps);
        vv = next;
        for (const o of newOps) {
          ops.push(o);
          knownIds.add(o.id);
        }
        recompute();
      },

      select<T>(p: Projection<T>): Store<T> {
        const key = p as unknown as Projection<never>;
        const existing = projections.get(key);
        if (existing) {
          if (existing.isStale()) existing.refresh();
          return existing.store as unknown as Store<T>;
        }
        const slot = makeSlot(() => p.fold(ops, deps.schema) as never);
        projections.set(key, slot);
        return slot.store as unknown as Store<T>;
      },

      history(ref) {
        const key = entityKey(ref);
        const existing = histories.get(key);
        if (existing) {
          if (existing.isStale()) existing.refresh();
          return existing.store;
        }
        const slot = makeSlot(() => historyOf(ref));
        histories.set(key, { ...slot, ref });
        return slot.store;
      },
    },

    replication: {
      export(known) {
        return ops
          .filter((o) => (known[o.replica] ?? 0) < (o.vv[o.replica] ?? 0))
          .sort(byReplicaSequence);
      },

      async import(incoming) {
        // Grows as the filter runs, so a duplicate WITHIN `incoming` is caught
        // too, not just one already in `knownIds`.
        const seen = new Set(knownIds);
        const newOps = incoming.filter((o) => {
          if (seen.has(o.id)) return false;
          seen.add(o.id);
          return true;
        });
        let divergences: Divergence[] = [];
        if (newOps.length > 0) {
          await deps.store.append(newOps);
          for (const o of newOps) {
            ops.push(o);
            knownIds.add(o.id);
            vv = joinVV(vv, o.vv);
          }
          recompute();
          divergences = computeDivergences(entitiesTouchedBy(newOps));
        }
        return {
          applied: newOps.length,
          duplicates: incoming.length - newOps.length,
          gaps: computeGaps(),
          divergences,
        };
      },

      vv: () => vv,

      divergences: () => computeDivergences(entitiesTouchedBy(ops)),

      subscribe(listener) {
        changeListeners.add(listener);
        return () => {
          changeListeners.delete(listener);
        };
      },
    },
  };
}
