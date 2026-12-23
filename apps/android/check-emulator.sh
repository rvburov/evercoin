#!/usr/bin/env bash
# This check never targets a physical phone, uninstalls an app or clears storage.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
[[ $# == 3 && $1 =~ ^emulator-[0-9]+$ ]] || { echo "Usage: check-emulator.sh emulator-PORT PREVIOUS.apk NEW.apk"; exit 1; }
serial=$1
package=org.evercoin.mobile.debug
bash "$here/verify-apk.sh" debug "$3" "$2"
device() { adb -s "$serial" "$@"; }
[[ $(device shell getprop ro.kernel.qemu | tr -d '\r') == 1 ]]
[[ -z $(device shell pm path "$package") ]] || { echo "Use a clean emulator" >&2; exit 1; }
device install "$2"
device shell am start -W -n "$package/org.evercoin.mobile.MainActivity"
marker="upgrade-$(date +%s)"
device shell run-as "$package" touch "$marker"
device install -r "$3"
device shell am start -W -n "$package/org.evercoin.mobile.MainActivity"
device shell run-as "$package" test -f "$marker"
device shell run-as "$package" unlink "$marker"
code=$(sed -n 's/^versionCode=//p' "$here/version.properties")
device shell dumpsys package "$package" | grep -F "versionCode=$code "
