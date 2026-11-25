# syntax=docker/dockerfile:1
# Build from the repository root:
#   docker build -f services/api/Dockerfile -t rms-api .
# The workspace packages (@rms/shared-types, @rms/db) are compiled first, then the
# Hono api. The runtime image carries only the built artefacts and node_modules.

FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY packages/db/package.json packages/db/package.json
COPY services/api/package.json services/api/package.json

RUN pnpm install --frozen-lockfile

COPY tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY services/api ./services/api

RUN pnpm --filter @rms/shared-types build \
 && pnpm --filter @rms/db build \
 && pnpm --filter @rms/api build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/packages ./packages
COPY --from=build /repo/services/api/node_modules ./services/api/node_modules
COPY --from=build /repo/services/api/dist ./services/api/dist
COPY --from=build /repo/services/api/package.json ./services/api/package.json

WORKDIR /app/services/api
EXPOSE 3000
USER node
CMD ["node", "dist/hono/main.js"]
