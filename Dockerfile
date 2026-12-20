# syntax=docker/dockerfile:1.7

ARG BUN_VERSION=1.5.0

FROM oven/bun:${BUN_VERSION}-slim AS base
WORKDIR /app

FROM base AS pruner

COPY . .
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bunx turbo@2.11.14 prune @ai-chat/server --docker

FROM base AS builder

COPY --from=pruner /app/out/json/ ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production --ignore-scripts --filter '@ai-chat/server'

COPY --from=pruner /app/out/full/ ./
COPY tsconfig.base.json ./
RUN bun run --cwd apps/server build

FROM oven/bun:${BUN_VERSION}-distroless AS runtime
WORKDIR /app

# The image has no git, so the startup banner reads the commit from here.
# Build with: --build-arg GIT_COMMIT_SHA=$(git rev-parse --short=5 HEAD)
ARG GIT_COMMIT_SHA
ENV NODE_ENV=production \
    GIT_COMMIT_SHA=${GIT_COMMIT_SHA}

COPY --from=builder /app/apps/server/.output/ ./

USER 65532:65532

EXPOSE 3001
ENTRYPOINT ["/usr/local/bin/bun"]
CMD ["server.js"]
