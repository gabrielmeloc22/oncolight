FROM node:22-slim AS build
WORKDIR /repo

RUN corepack enable

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps/replica/package.json apps/replica/
COPY packages/engine/package.json packages/engine/
COPY packages/envelope/package.json packages/envelope/
COPY packages/exchange/package.json packages/exchange/
COPY packages/schema-oncolight/package.json packages/schema-oncolight/

RUN pnpm install --frozen-lockfile --filter "@multi-class-crdt/replica..."

COPY packages packages
COPY apps/replica apps/replica

# VITE_MEDIADOR_URL is left unset on purpose: mediador-url.ts then falls back to
# the page's own origin, which the proxy in the runtime stage already serves.
RUN pnpm --filter @multi-class-crdt/replica build

FROM caddy:2-alpine AS runtime

COPY --from=build /repo/apps/replica/dist /srv
COPY apps/replica/Caddyfile /etc/caddy/Caddyfile

EXPOSE 8080
