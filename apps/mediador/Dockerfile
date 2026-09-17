FROM node:22-slim AS build
WORKDIR /repo

# better-sqlite3 is native; prebuilt binaries don't cover every
# platform/ABI, so this toolchain compiles it here for the runtime stage.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

RUN corepack enable

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps/mediador/package.json apps/mediador/
COPY packages/engine/package.json packages/engine/
COPY packages/exchange/package.json packages/exchange/
COPY packages/schema-oncolight/package.json packages/schema-oncolight/

# tsc doesn't load the native binding, so the compile step doesn't need it.
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@multi-class-crdt/mediador..."

COPY packages packages
COPY apps/mediador apps/mediador
RUN pnpm --filter @multi-class-crdt/mediador build

WORKDIR /prod
RUN cp /repo/apps/mediador/package.json ./package.json \
 && npm pkg delete devDependencies scripts \
 && npm install --omit=dev --no-audit --no-fund

FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /prod/package.json ./package.json
COPY --from=build /prod/node_modules ./node_modules
COPY --from=build /repo/apps/mediador/dist ./dist

# server.ts defaults to this path.
VOLUME ["/data"]
ENV ONCOLIGHT_DB_PATH=/data/oncolight.db
ENV ONCOLIGHT_PORT=8080
EXPOSE 8080

CMD ["node", "dist/server.js"]
