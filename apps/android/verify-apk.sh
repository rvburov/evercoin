#!/usr/bin/env bash
# Run with Android Build Tools and JDK available. Read only, no device access.
set -euo pipefail
fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 2 || $# == 3 ]] || fail "Usage: verify-apk.sh debug|release APK [previous-APK]"
cdhere=$(cd "$(dirname "$0")" && pwd)
channel=$1
apk=$2
tools=${ANDROID_BUILD_TOOLS:-${ANDROID_HOME:-}/build-tools/37.0.0}
expected=org.evercoin.mobile
version=$(sed -n 's/^versionName=//p' "$cdhere/version.properties")
code=$(sed -n 's/^versionCode=//p' "$cdhere/version.properties")
[[ $version && $code =~ ^[1-9][0-9]*$ ]] || fail "Missing version"
case "$channel" in
    debug) expected+=.debug; version+=-debug ;;
    release) [[ ${EVERCOIN_CERT_SHA256:-} =~ ^[0-9a-fA-F]{64}$ ]] || fail "Missing trusted Evercoin release certificate fingerprint" ;;
    *) fail "Unknown APK channel" ;;
esac
inspect_apk() {
    local report first
    report=$("$tools/apksigner" verify --print-certs "$1") || fail "Invalid APK signature"
    cert=$(printf '%s\n' "$report" | sed -nE 's/^(V[0-9.]+ Signer:|Signer #[0-9]+) certificate SHA-256 digest: ([a-fA-F0-9]{64})$/\2/p' | tr 'A-F' 'a-f' | sort -u)
    [[ $cert =~ ^[0-9a-f]{64}$ ]] || fail "Expected one signer"
    badge=$("$tools/aapt" dump badging "$1") || fail "Invalid APK"
    first=${badge%%$'\n'*}
    [[ $first == "package: name='$expected' "* ]] || fail "Package mismatch"
    actual_code=$(printf '%s' "$first" | sed -nE "s/.*versionCode='([0-9]+)'.*/\1/p")
    [[ $actual_code =~ ^[1-9][0-9]*$ ]] || fail "Invalid build number"
    if [[ $channel == release ]]; then
        [[ $badge != *application-debuggable* && $report != *"CN=Android Debug"* ]] || fail "Debug APK or certificate"
        [[ $cert == "$(printf '%s' "$EVERCOIN_CERT_SHA256" | tr 'A-F' 'a-f')" ]] || fail "Untrusted release certificate"
    else
        [[ $badge == *application-debuggable* ]] || fail "Expected a debug APK"
    fi
}
inspect_apk "$apk"
if [[ $channel == release ]]; then
    [[ $badge == *"android.permission.REQUEST_INSTALL_PACKAGES"* ]] || fail "Missing site installer"
else
    [[ $badge != *"android.permission.REQUEST_INSTALL_PACKAGES"* ]] || fail "Unexpected installer"
fi
[[ $actual_code == "$code" && $badge == *"versionName='$version'"* ]] || fail "Version mismatch"
[[ $badge == *"sdkVersion:'26'"* && $badge == *"launchable-activity: name='org.evercoin.mobile.MainActivity'"* ]] || fail "Unexpected SDK or activity"
if [[ $# == 3 ]]; then
    new_cert=$cert
    inspect_apk "$3"
    [[ $cert == "$new_cert" ]] || fail "Signing key changed"
    (( actual_code < code )) || fail "Build number must increase"
fi
printf '%s %s (%s) verified\n' "$expected" "$version" "$code"
