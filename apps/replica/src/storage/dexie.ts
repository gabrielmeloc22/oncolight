import type { Op, OpStore } from "@multi-class-crdt/engine";
import Dexie, { type EntityTable } from "dexie";

type Db = Dexie & { ops: EntityTable<Op, "id"> };

function open(name: string): Db {
  const db = new Dexie(name) as Db;
  // One table — no patients table, no sessions table: state is a projection, not storage.
  db.version(1).stores({ ops: "id, replica, scope" });
  return db;
}

export function dexieStore(name = "oncolight"): OpStore {
  const db = open(name);
  return {
    async all() {
      return db.ops.toArray();
    },
    async append(newOps) {
      // bulkPut is idempotent by primary key: reimporting the same batch neither duplicates nor fails.
      await db.ops.bulkPut([...newOps]);
    },
    async remove(ids) {
      // bulkDelete ignores keys the table doesn't hold, so deleting twice is not an error.
      await db.ops.bulkDelete([...ids]);
    },
  };
}

export async function deleteDatabase(name = "oncolight"): Promise<void> {
  await Dexie.delete(name);
}
