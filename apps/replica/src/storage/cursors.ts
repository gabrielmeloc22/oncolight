import { EMPTY_VV, type VersionVector } from "@multi-class-crdt/engine";
import type { CursorStore } from "@multi-class-crdt/exchange";
import Dexie, { type EntityTable } from "dexie";

type CursorRow = {
  readonly id: "cursor";
  readonly lastPublishedVV: VersionVector;
  readonly lastMark: number;
  /** Absent on a row written before erasures existed, hence the read's fallback. */
  readonly lastTombstoneMark?: number;
};

// One fixed row — one cursor per replica, since this only syncs with a single mediador.
const ROW_ID = "cursor" as const;

type Db = Dexie & { meta: EntityTable<CursorRow, "id"> };

function open(name: string): Db {
  const db = new Dexie(name) as Db;
  db.version(1).stores({ meta: "id" });
  return db;
}

/** Separate database from dexie.ts's operation log: the cursor is exchange bookkeeping, not a clinical record. */
export function dexieCursorStore(name = "oncolight-sync"): CursorStore {
  const db = open(name);
  return {
    async read() {
      const row = await db.meta.get(ROW_ID);
      // Starting a known cursor's tombstone mark at 0 re-drains the whole erasure
      // list once, which is idempotent: removing an operation already gone is a no-op.
      return row
        ? {
            lastPublishedVV: row.lastPublishedVV,
            lastMark: row.lastMark,
            lastTombstoneMark: row.lastTombstoneMark ?? 0,
          }
        : { lastPublishedVV: EMPTY_VV, lastMark: 0, lastTombstoneMark: 0 };
    },
    async write(next) {
      await db.meta.put({ id: ROW_ID, ...next });
    },
  };
}

export async function deleteCursorDatabase(name = "oncolight-sync"): Promise<void> {
  await Dexie.delete(name);
}
