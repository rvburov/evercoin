#!/usr/bin/env bash
# Use only with a disposable iPhone simulator. No device or account is touched.
set -euo pipefail
cd "$(dirname "$0")"
: "${EVERCOIN_SIMULATOR:?Set EVERCOIN_SIMULATOR to the UDID of a running test simulator}"
[[ $EVERCOIN_SIMULATOR =~ ^[A-Fa-f0-9-]{36}$ ]] || exit 1
python3 ../../shared/mobile.py --check
swift test
xcodebuild -project Evercoin.xcodeproj -scheme Evercoin -configuration Debug \
    -destination "platform=iOS Simulator,id=$EVERCOIN_SIMULATOR" -derivedDataPath DerivedData build
app=DerivedData/Build/Products/Debug-iphonesimulator/Evercoin.app
bundle=org.evercoin.mobile.demo
plist="$app/Info.plist"
[[ $(plutil -extract CFBundleIdentifier raw "$plist") == "$bundle" ]]
build=$(plutil -extract CFBundleVersion raw "$plist")
[[ $build == "$(sed -n 's/^CURRENT_PROJECT_VERSION = //p' Version.xcconfig)" ]]
sim() { xcrun simctl "$1" "$EVERCOIN_SIMULATOR" "${@:2}"; }
if previous=$(sim get_app_container "$bundle" app 2>/dev/null); then
    old=$(plutil -extract CFBundleVersion raw "$previous/Info.plist")
    (( build >= old )) || { echo "Refusing downgrade" >&2; exit 1; }
    data=$(sim get_app_container "$bundle" data)
    marker=$(mktemp "$data/Documents/evercoin-check.XXXXXXXX")
    printf '%s' "$build" > "$marker"
fi
sim install "$app"
if [[ -n ${marker:-} ]]; then
    data=$(sim get_app_container "$bundle" data)
    marker="$data/Documents/${marker##*/}"
    [[ $(cat "$marker") == "$build" ]]
    unlink "$marker"
fi
sim launch "$bundle"
