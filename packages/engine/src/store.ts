import type { OpId } from "./ids.js";
import type { Op } from "./op.js";

/** The storage port. An operation is written once and only ever deleted: never updated in place. */
export type OpStore = {
  /** The whole log, in no promised order. Callers needing an order impose it themselves. */
  all(): Promise<readonly Op[]>;
  append(ops: readonly Op[]): Promise<void>;
  /** Deletes by id. Ids the store doesn't hold are ignored, so this is idempotent. */
  remove(ids: readonly OpId[]): Promise<void>;
};

/** In-memory implementation. */
export function memoryStore(initial: readonly Op[] = []): OpStore {
  const ops: Op[] = [...initial];
  return {
    async all() {
      return [...ops];
    },
    async append(newOps) {
      ops.push(...newOps);
    },
    async remove(ids) {
      const dropping = new Set<string>(ids);
      ops.splice(0, ops.length, ...ops.filter((o) => !dropping.has(o.id)));
    },
  };
}
