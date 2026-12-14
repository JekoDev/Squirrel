FROM docker.io/library/node:24-alpine

WORKDIR /app

ENV COREPACK_HOME=/opt/corepack CI=true
RUN corepack enable
COPY . .
RUN corepack pnpm install --frozen-lockfile \
    && corepack pnpm build \
    && corepack pnpm install --prod --frozen-lockfile \
    && mkdir -p /data \
    && chown node:node /data

ENV NODE_ENV=production \
    SQUIRREL_PORT=3001 \
    SQUIRREL_DB_PATH=/data/squirrel.sqlite

USER node
EXPOSE 3001
CMD ["corepack", "pnpm", "start"]
