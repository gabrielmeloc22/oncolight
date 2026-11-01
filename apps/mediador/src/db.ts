import Database from "better-sqlite3";

/**
 * `payload` is stored and returned opaque; dedup keys on `op_id` alone.
 * `mark` is an AUTOINCREMENT rowid: arrival order, not a clock.
 * An erased op id outlives its log row in `tombstones`, which is what keeps a
 * later push from putting it back.
 */
export type Db = {
  append(opId: string, payload: string): { inserted: boolean };
  since(mark: number, limit: number): { mark: number; payload: string }[];
  erase(opIds: readonly string[]): { erased: number };
  erasedSince(mark: number, limit: number): { mark: number; opId: string }[];
  registerReplica(replicaId: string, tokenHash: string, admittedByGrant?: boolean): { ok: boolean };
  replicaCount(): number;
  replicaForToken(tokenHash: string): string | undefined;
  createGrant(grantHash: string, expiresAt: number): void;
  redeemGrant(grantHash: string, now: number): { ok: boolean };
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
    CREATE TABLE IF NOT EXISTS tombstones(
      op_id TEXT PRIMARY KEY,
      mark INTEGER NOT NULL UNIQUE,
      erased_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS replicas(
      replica_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admissions(
      grant_hash TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    );
  `);

  // Erasing deletes the log row, so ON CONFLICT(op_id) alone would let a
  // re-push resurrect it. The tombstone check rides inside the one statement
  // rather than preceding it, so there is no window between the two.
  const insertOp = db.prepare(`
    INSERT INTO log (op_id, payload, received_at)
    SELECT :opId, :payload, :receivedAt
    WHERE NOT EXISTS (SELECT 1 FROM tombstones WHERE op_id = :opId)
    ON CONFLICT(op_id) DO NOTHING
  `);
  const selectSince = db.prepare(
    "SELECT mark, payload FROM log WHERE mark > ? ORDER BY mark ASC LIMIT ?",
  );
  const deleteOp = db.prepare("DELETE FROM log WHERE op_id = ?");
  // SQLite grants true AUTOINCREMENT only to an INTEGER PRIMARY KEY, which
  // op_id holds here, so the mark comes from MAX + 1 instead. Nothing is ever
  // deleted from this table, so that can't reissue a mark a replica already
  // paged past; UNIQUE turns it into an error rather than a silent repeat if
  // that ever stops holding.
  const insertTombstone = db.prepare(`
    INSERT INTO tombstones (op_id, mark, erased_at)
    VALUES (?, (SELECT IFNULL(MAX(mark), 0) + 1 FROM tombstones), ?)
    ON CONFLICT(op_id) DO NOTHING
  `);
  const selectErasedSince = db.prepare(
    "SELECT mark, op_id AS opId FROM tombstones WHERE mark > ? ORDER BY mark ASC LIMIT ?",
  );
  const insertReplica = db.prepare(
    "INSERT INTO replicas (replica_id, token_hash, created_at) VALUES (?, ?, ?)",
  );
  const selectReplicaCount = db.prepare("SELECT COUNT(*) AS count FROM replicas");
  const selectReplicaByToken = db.prepare("SELECT replica_id FROM replicas WHERE token_hash = ?");
  const insertGrant = db.prepare(
    "INSERT INTO admissions (grant_hash, created_at, expires_at) VALUES (?, ?, ?)",
  );
  const redeemGrantStmt = db.prepare(
    "UPDATE admissions SET used_at = ? WHERE grant_hash = ? AND used_at IS NULL AND expires_at > ?",
  );

  const eraseOps = db.transaction((opIds: readonly string[], erasedAt: number): number => {
    let erased = 0;
    for (const opId of opIds) {
      deleteOp.run(opId);
      if (insertTombstone.run(opId, erasedAt).changes > 0) erased++;
    }
    return erased;
  });

  function replicaCount(): number {
    const row = selectReplicaCount.get() as { count: number };
    return row.count;
  }

  return {
    append(opId, payload) {
      const result = insertOp.run({ opId, payload, receivedAt: Date.now() });
      return { inserted: result.changes > 0 };
    },

    since(mark, limit) {
      return selectSince.all(mark, limit) as { mark: number; payload: string }[];
    },

    // Already-erased ids record no second tombstone, so erasing twice leaves
    // the marks replicas page through untouched.
    erase(opIds) {
      return { erased: eraseOps(opIds, Date.now()) };
    },

    erasedSince(mark, limit) {
      return selectErasedSince.all(mark, limit) as { mark: number; opId: string }[];
    },

    registerReplica(replicaId, tokenHash, admittedByGrant = false) {
      // A workspace admits one free replica; every one after that needs a
      // grant redeemed by the caller. allowReopen lifts the limit entirely.
      // better-sqlite3 is synchronous, so this check and the insert below
      // can't race.
      if (!allowReopen && !admittedByGrant && replicaCount() > 0) return { ok: false };
      insertReplica.run(replicaId, tokenHash, Date.now());
      return { ok: true };
    },

    replicaCount,

    replicaForToken(tokenHash) {
      const row = selectReplicaByToken.get(tokenHash) as { replica_id: string } | undefined;
      return row?.replica_id;
    },

    createGrant(grantHash, expiresAt) {
      insertGrant.run(grantHash, Date.now(), expiresAt);
    },

    // One statement, decided by rows affected, so a concurrent redemption
    // of the same grant can't both see it as unused.
    redeemGrant(grantHash, now) {
      const result = redeemGrantStmt.run(now, grantHash, now);
      return { ok: result.changes > 0 };
    },
  };
}
