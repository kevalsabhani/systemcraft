# One image: the orchestrator serves the built web app.
FROM node:24-bookworm-slim AS build
# the health-check script, which the tests run, uses curl
RUN apt-get update -qq && apt-get install -yqq --no-install-recommends curl ca-certificates >/dev/null && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/knowledge/package.json packages/knowledge/
COPY packages/engine/package.json packages/engine/
COPY packages/integrations/package.json packages/integrations/
COPY packages/orchestrator/package.json packages/orchestrator/
COPY apps/web/package.json apps/web/
# a dropped connection to the registry ends npm, whatever its own retries: it is run again, and goes on from what it
# has downloaded, which also stays for the next build
RUN --mount=type=cache,target=/root/.npm for i in 1 2 3 4 5; do npm ci --maxsockets=8 && exit 0; sleep 3; done; exit 1
COPY . .
# Tests run inside the build with two workers, so they don't compete with the build itself for CPU; the eval exits
# non-zero if any measured threshold fails, which fails the image build. IMAGE_TESTS=off leaves both out, for a service
# that builds only what CI has already passed (render.yaml); the image then holds the report from the repository.
ARG IMAGE_TESTS=on
RUN [ "$IMAGE_TESTS" = off ] || npm test -- --maxWorkers=2
RUN npm run build && { [ "$IMAGE_TESTS" = off ] || npm run eval; }

FROM node:24-bookworm-slim
LABEL org.opencontainers.image.title="SystemCraft" org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 DATA_DIR=/data STATIC_DIR=/app/apps/web/dist TRUST_PROXY=loopback
WORKDIR /app
COPY package.json package-lock.json LICENSE ./
COPY packages/shared/package.json packages/shared/
COPY packages/knowledge/package.json packages/knowledge/
COPY packages/engine/package.json packages/engine/
COPY packages/integrations/package.json packages/integrations/
COPY packages/orchestrator/package.json packages/orchestrator/
COPY apps/web/package.json apps/web/
# npm goes once it has done its work: the server doesn't use it, and most known flaws in the base image are in it
RUN --mount=type=cache,target=/root/.npm ok=; for i in 1 2 3 4 5; do npm ci --omit=dev --maxsockets=8 && ok=1 && break; sleep 3; done; [ -n "$ok" ] && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-*
COPY --from=build /app/dist ./dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/eval/REPORT.json /app/eval/REPORT.md ./eval/
RUN mkdir -p /data && chown node:node /data
# Fargate gives a mounted folder this owner only when the image declares it a volume
VOLUME ["/data"]
USER node
EXPOSE 8080
CMD ["node", "dist/server.js"]
