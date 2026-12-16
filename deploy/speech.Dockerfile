# syntax=docker/dockerfile:1
# Распознавание голоса Evercoin (apps/speech): две модели GigaAM, ffmpeg только
# с чтением звука и сервис на Node.js. Модели и ffmpeg скачиваются один раз
# (контрольные суммы ниже) и остаются в кэше сборки: обновление сайта их не трогает.
# Контекст сборки — корень репозитория (compose: context ..).
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS tools
RUN apt-get update && apt-get install -y --no-install-recommends bzip2 gcc libc6-dev make xz-utils && rm -rf /var/lib/apt/lists/*

# main — GigaAM-v4: русский и английский, цифры и знаки. numbers — GigaAM-v3:
# числа словами, для сверки сумм. Обе — Сбер, лицензия MIT
FROM tools AS models
ADD --checksum=sha256:e4221f872c942dd8b552df3c855eb7a7a01ab11893a0aceae7578bef2b5b2b23 \
  https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28.tar.bz2 /dl/main.tar.bz2
ADD --checksum=sha256:20a439491904b839f35eb8efaa3d99cbfaaad0c6dcba22d06ff218bb0056772d \
  https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-transducer-giga-am-v3-russian-2025-12-16.tar.bz2 /dl/numbers.tar.bz2
RUN for name in main numbers; do \
      mkdir -p "/models/$name" "/tmp/$name" \
      && tar -xjf "/dl/$name.tar.bz2" -C "/tmp/$name" --strip-components=1 --no-same-owner \
      && for file in encoder.int8.onnx decoder.onnx joiner.onnx tokens.txt LICENSE; do mv "/tmp/$name/$file" "/models/$name/" || exit 1; done \
      && rm -rf "/tmp/$name" || exit 1; \
    done && chmod -R a+rX /models

# Записи приходят снаружи, поэтому в ffmpeg нет ничего, кроме чтения звука:
# ни сети, ни видео, ни других форматов
FROM tools AS ffmpeg
ADD --checksum=sha256:8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac \
  https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz /dl/ffmpeg.tar.xz
RUN mkdir /src && tar -xJf /dl/ffmpeg.tar.xz -C /src --strip-components=1 && cd /src \
 && ./configure --disable-everything --disable-autodetect --disable-network --disable-doc --disable-debug \
      --disable-x86asm --disable-ffprobe --disable-ffplay \
      --enable-protocol=file,pipe --enable-demuxer=mov,matroska,ogg,wav,aac \
      --enable-decoder=aac,alac,opus,pcm_s16le,pcm_s24le,pcm_f32le --enable-parser=aac,opus \
      --enable-encoder=pcm_f32le --enable-muxer=pcm_f32le \
      --enable-filter=abuffer,abuffersink,aformat,anull,aresample,atrim \
 && make -j2 ffmpeg && strip ffmpeg

FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 TURBO_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /w
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/speech/package.json apps/speech/
RUN pnpm install --frozen-lockfile --filter @evercoin/speech
COPY apps/speech apps/speech
RUN pnpm --filter @evercoin/speech build \
 && pnpm --filter @evercoin/speech deploy --prod --legacy /out

FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
ENV NODE_ENV=production MODELS_DIR=/models
WORKDIR /app
COPY --from=models /models /models
COPY --from=ffmpeg /src/ffmpeg /usr/local/bin/ffmpeg
COPY --from=build /out /app
# Версии сайта в образе нет: код сервиса не менялся — контейнер не перезапускается
USER node
EXPOSE 3100
CMD ["node", "dist/main.js"]
