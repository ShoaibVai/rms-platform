# syntax=docker/dockerfile:1
# Build from the repository root:
#   docker build -f services/worker/Dockerfile -t rms-worker .
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY packages/db/package.json packages/db/package.json
COPY services/worker/package.json services/worker/package.json

RUN pnpm install --frozen-lockfile

COPY tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY services/worker ./services/worker

RUN pnpm --filter @rms/shared-types build \
 && pnpm --filter @rms/db build \
 && pnpm --filter @rms/worker build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/packages ./packages
COPY --from=build /repo/services/worker/node_modules ./services/worker/node_modules
COPY --from=build /repo/services/worker/dist ./services/worker/dist
COPY --from=build /repo/services/worker/package.json ./services/worker/package.json

WORKDIR /app/services/worker
EXPOSE 3101
USER node
CMD ["node", "dist/main.js"]
