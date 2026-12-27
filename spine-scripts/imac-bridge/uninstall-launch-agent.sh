#!/bin/bash
set -euo pipefail
LABEL="com.symbiotyc.sa-imac-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NOW="$(id -u)"
launchctl bootout "gui/$UID_NOW" "$PLIST" >/dev/null 2>&1 || true
rm -f "$PLIST"
