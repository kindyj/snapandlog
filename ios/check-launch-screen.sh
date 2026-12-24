#!/usr/bin/env bash
# Stops unless the built app's launch screen is dark: its Info.plist names the colour LaunchBackground, and
# its Assets.car holds a colour of that name. With no colour the launch screen follows the phone, and flashes
# white on one set to light. ios.yml runs this on the Debug build and testflight.yml on the archived app.
#
#   bash ios/check-launch-screen.sh path/to/SnapAndLog.app
set -euo pipefail
app=$1
colour=$(/usr/libexec/PlistBuddy -c "Print :UILaunchScreen:UIColorName" "$app/Info.plist" 2>/dev/null || true)
echo "launch screen colour=$colour"
[ "$colour" = LaunchBackground ] || { echo "::error::The built app's launch screen colour is '$colour', not LaunchBackground."; exit 1; }
names=$(xcrun assetutil --info "$app/Assets.car" | { grep '"Name"' || true; } | sort -u)
echo "$names"
case "$names" in *'"LaunchBackground"'*) ;; *) echo "::error::The built app has no colour named LaunchBackground."; exit 1 ;; esac
