# syntax=docker/dockerfile:1
# Сайт Evercoin: сборка apps/web и Caddy со статикой в одном образе, как у Private Gateway.
# Контекст сборки — корень репозитория (compose: context ..).
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 TURBO_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /w
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/domain/package.json packages/domain/
RUN pnpm install --frozen-lockfile --filter "@evercoin/web..."
# Расчеты, общие с сервером, — до сборки сайта
COPY packages/domain packages/domain
RUN pnpm --filter @evercoin/domain build
COPY apps/web apps/web
COPY shared/strings shared/strings
RUN pnpm --filter @evercoin/web build

FROM caddy:2.11-alpine@sha256:78bd35025c7ba85961dd149ae670315129954e77abe2383ac47c89106b35ade9
# Хеш коммита задает deploy.sh; /api/health отвечает им
ARG EVERCOIN_VERSION=dev
ENV EVERCOIN_VERSION=${EVERCOIN_VERSION}
COPY deploy/Caddyfile /etc/caddy/Caddyfile
# Ошибка в Caddyfile ломает сборку образа, а не запуск на сервере
RUN caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile \
 && rm -rf /data/caddy /config/caddy
COPY --from=build /w/apps/web/dist /srv
EXPOSE 8080
