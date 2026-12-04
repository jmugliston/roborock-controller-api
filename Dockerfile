# Node Active LTS; runs the TypeScript sources directly (native type stripping).
# Pinned by digest for reproducible builds — Dependabot keeps it up to date.
FROM node:26-alpine@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f

WORKDIR /app
ENV NODE_ENV=production

COPY package.json pnpm-lock.yaml ./
# Install the exact pnpm version from package.json's "packageManager" field.
RUN npm install -g "$(node -p "require('./package.json').packageManager")" \
    && pnpm install --prod --frozen-lockfile \
    && pnpm store prune \
    && npm uninstall -g pnpm \
    && npm cache clean --force

COPY src ./src

USER node
EXPOSE 3000

# Liveness only (does not contact the vacuum). busybox wget ships with alpine.
HEALTHCHECK --interval=60s --timeout=10s --start-period=5s \
    CMD wget -qO /dev/null http://127.0.0.1:3000/healthcheck || exit 1

# Node handles SIGTERM/SIGINT itself (graceful shutdown in src/server.ts).
CMD ["node", "src/server.ts"]
