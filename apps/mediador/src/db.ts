import Database from "better-sqlite3";

/**
 * `payload` is stored and returned opaque; dedup keys on `op_id` alone.
 * `mark` is an AUTOINCREMENT rowid: arrival order, not a clock.
 */
export type Db = {
  append(opId: string, payload: string): { inserted: boolean };
  since(mark: number, limit: number): { mark: number; payload: string }[];
  registerReplica(replicaId: string, tokenHash: string): { ok: boolean };
  replicaCount(): number;
  replicaForToken(tokenHash: string): string | undefined;
};

export type OpenDbOptions = {
  /** Lifts the one-replica limit entirely: any number may register while set. */
  readonly allowReopen?: boolean;
};

export function openDb(path: string, options: OpenDbOptions = {}): Db {
  const allowReopen = options.allowReopen ?? false;
  const db = new Database(path);

  // WAL avoids the default rollback-journal mode, which blocks readers
  // during a write.
  db.pragma("journal_mode = WAL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS log(
      mark INTEGER PRIMARY KEY AUTOINCREMENT,
      op_id TEXT UNIQUE NOT NULL,
      payload BLOB NOT NULL,
      received_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS replicas(
      replica_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);

  const insertOp = db.prepare(
    "INSERT INTO log (op_id, payload, received_at) VALUES (?, ?, ?) ON CONFLICT(op_id) DO NOTHING",
  );
  const selectSince = db.prepare(
    "SELECT mark, payload FROM log WHERE mark > ? ORDER BY mark ASC LIMIT ?",
  );
  const insertReplica = db.prepare(
    "INSERT INTO replicas (replica_id, token_hash, created_at) VALUES (?, ?, ?)",
  );
  const selectReplicaCount = db.prepare("SELECT COUNT(*) AS count FROM replicas");
  const selectReplicaByToken = db.prepare("SELECT replica_id FROM replicas WHERE token_hash = ?");

  function replicaCount(): number {
    const row = selectReplicaCount.get() as { count: number };
    return row.count;
  }

  return {
    append(opId, payload) {
      const result = insertOp.run(opId, payload, Date.now());
      return { inserted: result.changes > 0 };
    },

    since(mark, limit) {
      return selectSince.all(mark, limit) as { mark: number; payload: string }[];
    },

    registerReplica(replicaId, tokenHash) {
      // A workspace admits one replica; allowReopen lifts the limit
      // entirely for as long as this database is open. better-sqlite3 is
      // synchronous, so this check and the insert below can't race.
      if (!allowReopen && replicaCount() > 0) return { ok: false };
      insertReplica.run(replicaId, tokenHash, Date.now());
      return { ok: true };
    },

    replicaCount,

    replicaForToken(tokenHash) {
      const row = selectReplicaByToken.get(tokenHash) as { replica_id: string } | undefined;
      return row?.replica_id;
    },
  };
}
