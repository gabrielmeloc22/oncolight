# OncoLight — multi-class-crdt

Offline-first PWA for recording photobiomodulation therapy sessions for
pediatric oral mucositis patients. `apps/replica` is the app itself (a
browser client served by Vite); `apps/mediador` is the relay server
devices publish operations to and pull from. See `arquitetura.md` for the
full replication protocol.

## Running it locally

One `.env` at the repo root configures both processes. Two terminals, run
from the repo root.

**Once, before either terminal:**

```bash
pnpm install
cp .env.example .env
```

`.env` (not `apps/replica/.env`) is where both processes read from —
`apps/replica/vite.config.ts` sets Vite's `envDir` to the repo root for
exactly this reason. Vite loads it automatically; the mediador does not
(it is a plain `node:http` process with no dotenv step of its own), so
load it into the shell before starting the mediador.

**Terminal 1 — mediador** (the relay server):

```bash
set -a; source .env; set +a
mkdir -p apps/mediador/.data
pnpm --filter @multi-class-crdt/mediador build
node apps/mediador/dist/server.js
```

(`better-sqlite3` opens a file, not a path — it does not create a missing
parent directory itself, so `.data/` has to exist before the first run.)

Opens a SQLite database at `ONCOLIGHT_DB_PATH`
(`./apps/mediador/.data/oncolight.db` by default — gitignored, safe to
delete) and listens on port 3000.

**Terminal 2 — replica** (the app):

```bash
pnpm --filter @multi-class-crdt/replica dev
```

Open the printed `http://localhost:5173`. First access has no device
enrolled yet: the screen shown is enrolment, not login — it creates a
password, generates the workspace's key, and registers this device with
the mediador above before anything is saved.

**Two things to keep in mind:**

- **A second device registers by invitation.** The mediador locks a
  workspace down after its first replica. To add another, the enrolled
  device shows a single-use QR code, and the joining device scans it and
  then enters a phrase spoken aloud by the person holding the first
  device. Both are needed. The QR code carries the workspace key wrapped
  under the phrase, so the phrase never travels over the network and a
  leaked code alone admits nothing.
- **Operations are sealed before they leave a device.** The mediador
  stores and relays ciphertext it cannot read, and the key that opens it
  never reaches the server. That key lives only in the sealed vault on
  each enrolled device, so if every enrolled device is lost the records
  cannot be recovered from the server alone. Keep a second device
  enrolled. The sample data in this repo is synthetic; do not point this
  at real patient data without a review of its own.
