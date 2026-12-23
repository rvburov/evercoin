#!/usr/bin/env bash
# The APK and manifest have independent signing keys. Nothing is uploaded.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
: "${EVERCOIN_KEYSTORE_FILE:?Missing release keystore path}"
: "${EVERCOIN_KEYSTORE_PASSWORD:?Missing release keystore password}"
: "${EVERCOIN_KEY_ALIAS:?Missing release alias}"
: "${EVERCOIN_KEY_PASSWORD:?Missing release key password}"
: "${EVERCOIN_CERT_SHA256:?Missing release certificate fingerprint}"
: "${EVERCOIN_UPDATE_KEY:?Missing update signing key}"
: "${EVERCOIN_UPDATE_PUBLIC:?Missing trusted public key}"
: "${EVERCOIN_REVISION:?Missing rollout revision}"
[[ $EVERCOIN_UPDATE_PUBLIC == /* && -f $EVERCOIN_UPDATE_PUBLIC ]] || exit 1
[[ $EVERCOIN_REVISION == 1 ]] || { echo "Use rollout.py for a policy change" >&2; exit 1; }
share=${EVERCOIN_ROLLOUT:-100}
[[ $share =~ ^(100|[1-9]?[0-9])$ ]] || exit 1
for key in "$EVERCOIN_KEYSTORE_FILE" "$EVERCOIN_UPDATE_KEY"; do
    [[ $key == /* && -f $key && $(realpath "$key") != "$root/"* ]] || { echo "Keep signing keys outside this checkout" >&2; exit 1; }
done
if [[ $# != 1 || ( $1 != --first && ! -f $1 ) ]]; then
    echo "Supply the previous signed APK path or --first for the very first release" >&2
    exit 1
fi
python3 shared/mobile.py --check
(cd apps/android && ./gradlew --no-daemon --max-workers=1 :app:testDebugUnitTest :app:assembleRelease :app:processPlayMainManifest)
python3 apps/android/check-channels.py
bash apps/android/seal-release.sh apps/android/app/build/outputs/apk/release/app-release.apk "$1"
