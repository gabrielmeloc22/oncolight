import type { Op } from "./op.js";

/** The storage port. Append-only: there is no update or remove. */
export type OpStore = {
  /** The whole log, in no promised order. Callers needing an order impose it themselves. */
  all(): Promise<readonly Op[]>;
  append(ops: readonly Op[]): Promise<void>;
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
  };
}
