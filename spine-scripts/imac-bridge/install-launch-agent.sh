#!/bin/bash
set -euo pipefail
ROOT="/Users/imac/Developer/SpineAnimator.github.io/spine-scripts"
NODE="$(command -v node)"
LABEL="com.symbiotyc.sa-imac-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGDIR="$HOME/Library/Logs/SA2Spine"
mkdir -p "$HOME/Library/LaunchAgents" "$LOGDIR"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$NODE</string><string>$ROOT/imac-bridge/server.mjs</string></array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>EnvironmentVariables</key>
  <dict><key>SA_IMAC_BRIDGE_PORT</key><string>8765</string></dict>
  <key>StandardOutPath</key><string>$LOGDIR/bridge.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/bridge-error.log</string>
</dict>
</plist>
PLIST
chmod 600 "$PLIST"
UID_NOW="$(id -u)"
launchctl bootout "gui/$UID_NOW" "$PLIST" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$UID_NOW" "$PLIST"
launchctl kickstart -k "gui/$UID_NOW/$LABEL"
sleep 2
curl -fsS -H 'Origin: https://spineanimator.github.io' http://127.0.0.1:8765/v1/health
echo
launchctl print "gui/$UID_NOW/$LABEL" | sed -n '1,35p'
