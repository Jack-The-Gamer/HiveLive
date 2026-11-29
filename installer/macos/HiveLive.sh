#!/bin/sh
# HiveLive.app's executable (installer/macos/HiveLive.sh, built by scripts/installers.mjs).
# Opening the app makes sure HiveLive runs in the background, now and at every login (a LaunchAgent for this
# user), then opens it in the browser. The LaunchAgent follows the app: moving it re-points it on next open.
# To remove HiveLive: run "HiveLive.app/Contents/Resources/hivelive/hivelive --stop", delete
# ~/Library/LaunchAgents/@BUNDLE_ID@.plist, then the app. Your data stays in ~/Library/Application Support/HiveLive.
set -eu
HOME_DIR="$(cd "$(dirname "$0")/../Resources/hivelive" && pwd)"
LABEL="@BUNDLE_ID@"
AGENT="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGS="$HOME/Library/Application Support/HiveLive/logs"
mkdir -p "$HOME/Library/LaunchAgents" "$LOGS"

WANT="$(cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$HOME_DIR/node</string><string>$HOME_DIR/app/src/main.js</string></array>
  <key>WorkingDirectory</key><string>$HOME_DIR/app</string>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$LOGS/hivelive.log</string>
  <key>StandardErrorPath</key><string>$LOGS/hivelive.log</string>
</dict>
</plist>
EOF
)"

if [ ! -f "$AGENT" ] || [ "$(cat "$AGENT")" != "$WANT" ]; then
  # First open, or the app moved: (re)register it.
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  printf '%s\n' "$WANT" > "$AGENT"
  launchctl bootstrap "gui/$(id -u)" "$AGENT"
else
  # Registered: start it if it isn't running (e.g. after "Stop").
  launchctl kickstart "gui/$(id -u)/$LABEL" 2>/dev/null || true
fi

# Open it in the browser once it answers (it may still be starting).
cd "$HOME_DIR/app"
exec "$HOME_DIR/node" src/main.js --wait --open
