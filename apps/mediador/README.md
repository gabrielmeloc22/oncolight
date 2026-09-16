# mediador

The mediador is the append-only relay replicas publish to and pull from.
It never interprets an operation: `payload` is stored and returned as an
opaque blob, and deduplication runs on `opId` alone, never on the
payload's contents.

Storage is `better-sqlite3`, in WAL journal mode (set at boot in
`openDb`), with two tables:

- `log` — the append-only operation log. `mark` is an `AUTOINCREMENT`
  rowid: the mediador's own total order of arrival, not a causal order
  and not a clock. `op_id` is the deduplication key.
- `replicas` — who has registered. The workspace is locked down after
  its first replica, derived from `replicaCount() > 0` — there is no
  stored flag to get out of sync with reality.

## Backup

Take backups with `VACUUM INTO`, never `cp` (and never a plain
filesystem copy of any kind):

```bash
sqlite3 "$ONCOLIGHT_DB_PATH" "VACUUM INTO '/backup/oncolight-$(date +%Y%m%d).db'"
```

`VACUUM INTO` produces a consistent snapshot while the server keeps
running. Copying the live file instead can produce a torn, corrupt
snapshot even outside WAL mode — and WAL makes that *more* likely, not
less, because live state is spread across auxiliary `-wal`/`-shm` files
alongside the main one. `VACUUM INTO` is still one command and one
resulting file; it is just not the obvious command, which is why it is
written down here.
