#!/usr/bin/env bash
# This job never runs Gradle. Use ephemeral files outside the checkout.
set -euo pipefail
umask 077
: "${RUNNER_TEMP:?}" "${EVERCOIN_KEYSTORE_B64:?}" "${EVERCOIN_UPDATE_KEY_B64:?}"
: "${EVERCOIN_KEY_ALIAS:?}" "${EVERCOIN_KEYSTORE_PASSWORD:?}" "${EVERCOIN_KEY_PASSWORD:?}"
: "${EVERCOIN_UPDATE_PUBLIC:?}" "${EVERCOIN_CERT_SHA256:?}"
[[ $# == 2 && -f $1 && ( $2 == --first || -f $2 ) ]] || exit 1
tools=${ANDROID_BUILD_TOOLS:-$ANDROID_HOME/build-tools/37.0.0}
scratch=$(mktemp -d "$RUNNER_TEMP/evercoin-sign.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
export EVERCOIN_UPDATE_KEY="$scratch/manifest.pem" EVERCOIN_REVISION=1 EVERCOIN_ROLLOUT=100
printf '%s' "$EVERCOIN_KEYSTORE_B64" | base64 --decode > "$scratch/android.jks"
printf '%s' "$EVERCOIN_UPDATE_KEY_B64" | base64 --decode > "$EVERCOIN_UPDATE_KEY"
unset EVERCOIN_KEYSTORE_B64 EVERCOIN_UPDATE_KEY_B64
openssl pkey -in "$EVERCOIN_UPDATE_KEY" -passin pass: -pubout -out "$scratch/public.pem"
openssl pkey -pubin -in "$EVERCOIN_UPDATE_PUBLIC" -pubout -out "$scratch/trusted.pem"
cmp -s "$scratch/public.pem" "$scratch/trusted.pem" || { echo "Wrong update key" >&2; exit 1; }
if [[ $2 != --first ]]; then
    prior=$(dirname "$2")
    openssl dgst -sha256 -verify "$EVERCOIN_UPDATE_PUBLIC" -signature "$prior/update.json.sig" "$prior/update.json"
fi
"$tools/zipalign" -c -P 16 4 "$1"
"$tools/apksigner" sign --ks "$scratch/android.jks" --ks-key-alias "$EVERCOIN_KEY_ALIAS" \
    --ks-pass env:EVERCOIN_KEYSTORE_PASSWORD --key-pass env:EVERCOIN_KEY_PASSWORD \
    --out "$scratch/release.apk" "$1"
unset EVERCOIN_KEYSTORE_PASSWORD EVERCOIN_KEY_PASSWORD
bash apps/android/seal-release.sh "$scratch/release.apk" "$2"
