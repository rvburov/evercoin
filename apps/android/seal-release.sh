#!/usr/bin/env bash
# Verify the signed APK and seal its metadata. Both the local and CI builds use this.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
[[ $# == 2 && -f $1 && ( $2 == --first || -f $2 ) ]] || exit 1
: "${EVERCOIN_UPDATE_KEY:?Missing update signing key}"
: "${EVERCOIN_UPDATE_PUBLIC:?Missing trusted public key}"
[[ $EVERCOIN_UPDATE_KEY == /* && $(realpath "$EVERCOIN_UPDATE_KEY") != "$root/"* ]] || exit 1
[[ $EVERCOIN_UPDATE_PUBLIC == /* && -f $EVERCOIN_UPDATE_PUBLIC && $EVERCOIN_REVISION == 1 ]] || exit 1
share=${EVERCOIN_ROLLOUT:-100}
[[ $share =~ ^(100|[1-9]?[0-9])$ ]] || exit 1
version=$(cat shared/mobile-version.txt)
code=$(sed -n 's/^versionCode=//p' apps/android/version.properties)
channel=stable
if [[ $version == *-beta.* ]]; then channel=beta; fi
out=".mobile-local/releases/$version-r$EVERCOIN_REVISION"
[[ ! -e $out ]] || { echo "This release already exists" >&2; exit 1; }
mkdir -p .mobile-local/releases
temp=$(mktemp -d .mobile-local/releases/stage.XXXXXXXX)
name="Evercoin-$version-android.apk"
cp "$1" "$temp/$name"
previous=()
if [[ $2 != --first ]]; then previous+=("$2"); fi
bash apps/android/verify-apk.sh release "$temp/$name" "${previous[@]}"
(
    cd "$temp"
    if command -v sha256sum >/dev/null; then sha=(sha256sum); else sha=(shasum -a 256); fi
    "${sha[@]}" "$name" > SHA256SUMS
    hash=$(cut -d' ' -f1 SHA256SUMS)
    size=$(wc -c < "$name" | tr -d ' ')
    (( size > 0 && size <= 268435456 )) || exit 1
    printf '{"platform":"android","package":"org.evercoin.mobile","version":"%s","code":%s,"channel":"%s","revision":%s,"rollout":%s,"file":"%s","size":%s,"sha256":"%s"}\n' \
        "$version" "$code" "$channel" "$EVERCOIN_REVISION" "$share" "$name" "$size" "$hash" > update.json
    openssl dgst -sha256 -sign "$EVERCOIN_UPDATE_KEY" -out update.json.sig update.json
    openssl dgst -sha256 -verify "$EVERCOIN_UPDATE_PUBLIC" -signature update.json.sig update.json
    "${sha[@]}" -c SHA256SUMS
)
mv "$temp" "$out"
printf '%s\n' "$out/$name"
