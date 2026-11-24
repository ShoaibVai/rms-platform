# syntax=docker/dockerfile:1
# Build from the repository root:
#   docker build -f services/voice-gateway/Dockerfile -t rms-voice-gateway .
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/ai/package.json packages/ai/package.json
COPY services/voice-gateway/package.json services/voice-gateway/package.json

RUN pnpm install --frozen-lockfile

COPY tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY services/voice-gateway ./services/voice-gateway

RUN pnpm --filter @rms/shared-types build \
 && pnpm --filter @rms/ai build \
 && pnpm --filter @rms/voice-gateway build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/packages ./packages
COPY --from=build /repo/services/voice-gateway/node_modules ./services/voice-gateway/node_modules
COPY --from=build /repo/services/voice-gateway/dist ./services/voice-gateway/dist
COPY --from=build /repo/services/voice-gateway/package.json ./services/voice-gateway/package.json

WORKDIR /app/services/voice-gateway
EXPOSE 3100 3102
USER node
CMD ["node", "dist/main.js"]
