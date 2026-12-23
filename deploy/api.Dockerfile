# syntax=docker/dockerfile:1
# Сервер API Evercoin (apps/api): сборка TypeScript и образ только с нужными пакетами.
# Контекст сборки — корень репозитория (compose: context ..).
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 TURBO_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /w
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/domain/package.json packages/domain/
RUN pnpm install --frozen-lockfile --filter "@evercoin/api..."
# Расчеты, общие с сайтом, — до сборки сервера
COPY packages/domain packages/domain
RUN pnpm --filter @evercoin/domain build
COPY apps/api apps/api
# dist, миграции drizzle и пакеты без dev — в /out
RUN pnpm --filter @evercoin/api build \
 && pnpm --filter @evercoin/api deploy --prod --legacy /out

FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out /app
# Хеш коммита задает deploy.sh; /api/health отвечает им
ARG EVERCOIN_VERSION=dev
ENV EVERCOIN_VERSION=${EVERCOIN_VERSION}
# Пустой том наследует владельца каталога. Ключ подписи сюда не попадает.
COPY deploy/android /app/trust
RUN mkdir /app/releases && chown node:node /app/releases
COPY --chown=node:node deploy/android/public.pem /app/releases/public.pem
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
