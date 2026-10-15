# OncoLight (multi-class-crdt)

Offline-first PWA for recording photobiomodulation therapy sessions for
pediatric oral mucositis patients. `apps/replica` is the app itself, a
browser client served by Vite. `apps/mediador` is the relay server devices
publish operations to and pull from. See `arquitetura.md` for the full
replication protocol.

## Running it locally

One `.env` at the repo root configures both processes. Run both terminals
from the repo root.

Once, before either terminal:

```bash
pnpm install
cp .env.example .env
```

Both processes read that `.env`, not `apps/replica/.env`.
`apps/replica/vite.config.ts` sets Vite's `envDir` to the repo root for
exactly this reason. Vite loads the file automatically. The mediador does
not, because it is a plain `node:http` process with no dotenv step of its
own, so load it into the shell first.

Terminal 1, the mediador:

```bash
set -a; source .env; set +a
mkdir -p apps/mediador/.data
pnpm --filter @multi-class-crdt/mediador build
node apps/mediador/dist/server.js
```

`better-sqlite3` opens a file and will not create a missing parent
directory, so `.data/` has to exist before the first run.

The server opens a SQLite database at `ONCOLIGHT_DB_PATH` and listens on
`ONCOLIGHT_PORT`. With the values copied from `.env.example` that is
`./apps/mediador/.data/oncolight.db`, gitignored and safe to delete, on
port 3000. Left unset, the code falls back to `/data/oncolight.db`, the
volume path `apps/mediador/Dockerfile` mounts.

Terminal 2, the replica:

```bash
pnpm --filter @multi-class-crdt/replica dev
```

Open the printed `http://localhost:5173`. With no device enrolled yet the
first screen is enrolment rather than login. It takes a name and a
password, generates the workspace key, and registers this device with the
mediador above before anything is saved. That screen also offers "Entrar
com código", the path a device takes to join a workspace that already
exists.

## Device admission and encryption

**A second device is admitted by invitation.** Beyond the first,
registration requires redeeming an admission grant, so the mediador
answers 409 to an uninvited device. The enrolled device asks the mediador
for a grant and shows it in a QR code. The joining device scans the code
and types a phrase the holder of the first device speaks aloud. Both the
workspace key and the grant inside the code are sealed under a key derived
from that phrase, so the phrase never crosses the network and a
photographed code admits nothing on its own. A grant is single use and
expires ten minutes after it is issued.

**Operations are sealed before they leave a device.** The mediador stores
and relays ciphertext, and the key that opens it never reaches the server.
Only `opId` travels in the clear, and the seal authenticates it, so
relabelling a stored row invalidates that row. The key lives only in the
password-sealed vault on each enrolled device, so if every enrolled device
is lost the records cannot be recovered from the server alone. Keep a
second device enrolled. The sample data in this repo is synthetic. Do not
point this at real patient data without a review of its own.
