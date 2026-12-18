FROM golang:1.26-alpine@sha256:30b1e546a9c7fa3b747c2bdba3a0c7bdf3a02ebb4c5b8405d2f948d7e8aac4ec AS age
RUN CGO_ENABLED=0 GOBIN=/out go install -trimpath -ldflags="-s -w" filippo.io/age/cmd/age@v1.3.2 filippo.io/age/cmd/age-keygen@v1.3.2

FROM rclone/rclone:1.75@sha256:2687085f718d3c628f7fdfb77c52a1d344332aed543110bb88088f2c70d43eb5 AS rclone
FROM postgres:18-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71 AS base
COPY --from=age /out/age /usr/local/bin/
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone
COPY deploy/backup-offsite.sh /usr/local/bin/evercoin-offsite
RUN age --version && rclone version > /dev/null
ENTRYPOINT ["sh", "/usr/local/bin/evercoin-offsite"]

FROM base AS test
COPY --from=age /out/age-keygen /usr/local/bin/
COPY deploy/test-offsite.sh /test.sh
ENTRYPOINT ["sh", "/test.sh"]

FROM base AS offsite
