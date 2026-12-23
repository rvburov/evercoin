#!/usr/bin/env bash
# Run on the signing Mac against .xcarchive files. Does not upload or install.
set -euo pipefail
: "${EVERCOIN_APPLE_TEAM:?Set your Apple Developer Team ID}"
[[ $EVERCOIN_APPLE_TEAM =~ ^[A-Z0-9]{10}$ && $# == 2 ]] || {
    echo "Usage: verify-archive.sh NEW.xcarchive PREVIOUS.xcarchive|--first" >&2
    exit 1
}
here=$(cd "$(dirname "$0")" && pwd)
python3 "$here/../../shared/mobile.py" --check
inspect() {
    local app="$1/Products/Applications/Evercoin.app"
    local plist="$app/Info.plist"
    [[ -f $plist && $(plutil -extract CFBundleIdentifier raw "$plist") == org.evercoin.mobile ]]
    [[ $(plutil -extract DTPlatformName raw "$plist") == iphoneos ]]
    codesign --verify --deep --strict "$app"
    codesign --display --verbose=4 "$app" 2>&1 | grep -Fx "TeamIdentifier=$EVERCOIN_APPLE_TEAM" > /dev/null
    build=$(plutil -extract CFBundleVersion raw "$plist")
    version=$(plutil -extract CFBundleShortVersionString raw "$plist")
    [[ $build =~ ^[1-9][0-9]{0,9}$ ]]
}
inspect "$1"
[[ $build == "$(sed -n 's/^CURRENT_PROJECT_VERSION = //p' "$here/Version.xcconfig")" ]]
[[ $version == "$(sed -n 's/^MARKETING_VERSION = //p' "$here/Version.xcconfig")" ]]
new=$build
if [[ $2 != --first ]]; then
    inspect "$2"
    (( new > build )) || { echo "Build number must increase" >&2; exit 1; }
fi
echo "Evercoin iOS build $new verified"
