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

- **A second device cannot register yet.** The mediador locks a
  workspace down after its first replica; admitting a second device is
  Fase 4's work, not this phase's.
- **`ONCOLIGHT_INSECURE_DEV=1` exists because there is no cryptographic
  envelope yet.** Every operation this build stores and transmits is
  UNSEALED — Fase 4 adds the seal. Do not use this build with real
  patient data.
