import { type Op, type OpStore, type RemovedOp, residueOf } from "@multi-class-crdt/engine";
import Dexie, { type EntityTable } from "dexie";

type Db = Dexie & { ops: EntityTable<Op, "id">; removed: EntityTable<RemovedOp, "id"> };

function open(name: string): Db {
  const db = new Dexie(name) as Db;
  // No patients table, no sessions table: state is a projection, not storage.
  // `removed` holds erased operations' residue, which has to outlive the rows.
  db.version(1).stores({ ops: "id, replica, scope" });
  db.version(2).stores({ ops: "id, replica, scope", removed: "id" });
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
      // One transaction: a row deleted without its residue landing would read
      // as a position never received the next time the database is opened.
      await db.transaction("rw", db.ops, db.removed, async () => {
        const held = await db.ops.bulkGet([...ids]);
        const residue = held.filter((op): op is Op => op !== undefined).map(residueOf);
        if (residue.length > 0) await db.removed.bulkPut(residue);
        // bulkDelete ignores keys the table doesn't hold, so deleting twice is not an error.
        await db.ops.bulkDelete([...ids]);
      });
    },
    async removed() {
      return db.removed.toArray();
    },
  };
}

export async function deleteDatabase(name = "oncolight"): Promise<void> {
  await Dexie.delete(name);
}
