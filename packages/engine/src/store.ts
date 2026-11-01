import type { OpId, ReplicaId } from "./ids.js";
import type { Op } from "./op.js";

/**
 * What an erased operation leaves behind once its content is gone: that it
 * existed, whose it was, and which position it filled. Kept because deleting an
 * operation is not the same as never having received it — without this, a
 * restart reports an erased position as one still missing, and applies the
 * operation afresh if a peer ever hands it back.
 */
export type RemovedOp = {
  readonly id: OpId;
  readonly replica: ReplicaId;
  /** The operation's own sequence, `op.vv[op.replica]`. */
  readonly seq: number;
};

/** The storage port. An operation is written once and only ever deleted: never updated in place. */
export type OpStore = {
  /** The whole log, in no promised order. Callers needing an order impose it themselves. */
  all(): Promise<readonly Op[]>;
  append(ops: readonly Op[]): Promise<void>;
  /**
   * Deletes by id, recording each deleted operation's residue. Ids the store
   * doesn't hold are ignored, so this is idempotent: the residue is taken from
   * what was actually there, never from what the caller asked for.
   */
  remove(ids: readonly OpId[]): Promise<void>;
  /** The residue of every operation removed so far, in no promised order. Survives a reopen. */
  removed(): Promise<readonly RemovedOp[]>;
};

/** Reduces an operation to what outlives its deletion. */
export function residueOf(op: Op): RemovedOp {
  return { id: op.id, replica: op.replica, seq: op.vv[op.replica] ?? 0 };
}

/** In-memory implementation. */
export function memoryStore(initial: readonly Op[] = []): OpStore {
  const ops: Op[] = [...initial];
  // Keyed by id, so recording the same removal twice leaves one entry.
  const removed = new Map<string, RemovedOp>();
  return {
    async all() {
      return [...ops];
    },
    async append(newOps) {
      ops.push(...newOps);
    },
    async remove(ids) {
      const dropping = new Set<string>(ids);
      for (const o of ops) if (dropping.has(o.id)) removed.set(o.id, residueOf(o));
      ops.splice(0, ops.length, ...ops.filter((o) => !dropping.has(o.id)));
    },
    async removed() {
      return [...removed.values()];
    },
  };
}
