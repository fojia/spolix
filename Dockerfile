# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/editor-core/package.json packages/editor-core/
COPY packages/i18n/package.json packages/i18n/
COPY e2e/package.json e2e/
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter '!@app/e2e'
COPY . .
RUN pnpm --filter @app/server --filter @app/web build
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm --filter @app/server deploy --legacy --prod /out

FROM node:22-alpine AS runtime
# Release version reported by /api/v1/health; the release workflow passes the tag.
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    PORT=8080 \
    WEB_DIST=/app/web \
    APP_VERSION=$APP_VERSION
WORKDIR /app
# Volume mountpoints owned by node: fresh named volumes inherit these permissions,
# otherwise Docker creates them root-owned and the node user cannot write.
RUN mkdir -p /data/uploads /backups && chown -R node:node /data /backups
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /repo/apps/server/dist ./dist
COPY --from=build --chown=node:node /repo/apps/server/drizzle ./drizzle
COPY --from=build --chown=node:node /repo/apps/web/dist ./web
USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/v1/health" || exit 1
CMD ["node", "dist/index.js"]
