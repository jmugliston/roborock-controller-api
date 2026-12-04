# syntax=docker/dockerfile:1

# Node Active LTS; runs the TypeScript sources directly (native type stripping).
# Both stages are pinned by digest for reproducible builds; Dependabot updates them.

# ---- deps: install production dependencies only ----------------------------
FROM node:26-alpine@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
# Exact pnpm version from package.json's "packageManager" field. --ignore-scripts
# stops dependency install scripts running during the build (none are needed).
RUN npm install -g "$(node -p "require('./package.json').packageManager")" \
    && pnpm install --prod --frozen-lockfile --ignore-scripts

# ---- runtime -----------------------------------------------------------------
FROM node:26-alpine@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f

ENV NODE_ENV=production
WORKDIR /app

# Package managers aren't needed at runtime and are a common source of CVEs.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Files stay owned by root, so the app user can't modify its own code.
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src

# Numeric UID/GID (the image's "node" user) so runAsNonRoot checks can verify it.
USER 1000:1000
EXPOSE 3000

# Liveness only (does not contact the vacuum). busybox wget ships with alpine.
# During start-up it checks every 2s so the container reports healthy quickly.
HEALTHCHECK --interval=60s --timeout=10s --start-period=15s --start-interval=2s \
    CMD wget -qO /dev/null http://127.0.0.1:3000/healthcheck || exit 1

# Node runs as PID 1 and handles SIGTERM/SIGINT itself (graceful shutdown in
# src/server.ts); it spawns no child processes, so no init process is needed.
CMD ["node", "src/server.ts"]
