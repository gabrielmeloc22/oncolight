# mediador

The mediador is the append-only relay replicas publish to and pull from.
It never interprets an operation. `payload` is stored and returned as an
opaque blob, and deduplication runs on `opId` alone, never on the
payload's contents.

Storage is `better-sqlite3` in WAL journal mode, set at boot in `openDb`,
with four tables:

- `log` is the append-only operation log. `mark` is an `AUTOINCREMENT`
  rowid, the mediador's own order of arrival, not a causal order and not
  a clock. `op_id` is the deduplication key.
- `tombstones` is the op ids an administrator has erased, and the reason a
  `log` row deleted by that erasure cannot come back: `insertOp` checks this
  table inside the insert itself, so a re-push of an erased id is refused.
  Nothing is ever deleted from here, so its `mark` — the cursor replicas page
  through — comes from `MAX(mark) + 1` rather than `AUTOINCREMENT`, which
  SQLite grants only to an `INTEGER PRIMARY KEY`, and `op_id` holds that here.
  This keeps an erased operation off a device that has not yet synced and out
  of anything synced afterwards; it is not protection against a device that
  keeps its own copy and lies about having deleted it.
- `replicas` is who has registered, holding only the SHA-256 of each
  bearer token, so a database dump yields no working credential. A
  workspace admits one replica uninvited; every later one has to redeem an
  admission grant. `registerReplica` decides from `replicaCount() > 0`
  rather than a stored flag that could drift out of step with reality.
- `admissions` is the issued grants, by hash. Redemption is one `UPDATE`
  guarded on `used_at IS NULL AND expires_at > ?` and decided by the rows
  it affects, so two devices racing to redeem the same grant cannot both
  win.

## Backup

Take backups with `VACUUM INTO`, never `cp` or any other plain filesystem
copy:

```bash
sqlite3 "$ONCOLIGHT_DB_PATH" "VACUUM INTO '/backup/oncolight-$(date +%Y%m%d).db'"
```

`VACUUM INTO` produces a consistent snapshot while the server keeps
running. Copying the live file can produce a torn, corrupt snapshot even
outside WAL mode, and WAL makes that more likely rather than less, because
live state is spread across the `-wal` and `-shm` files beside the main
one. `VACUUM INTO` is still one command and one resulting file. It is just
not the obvious command, which is why it is written down here.
