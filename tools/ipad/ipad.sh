#!/bin/sh
# iPad test kit for Pocket Agent (Mac + iPad on a cable). Never reads other apps: only Pocket Agent pages.
#   ipad.sh setup          install pymobiledevice3 into .venv
#   ipad.sh inspector      start the Safari web-inspector bridge on localhost:9333 (background)
#   ipad.sh pages          list inspectable web pages
#   ipad.sh popup          run the ⌘⇧Space Shortcut ("Pocket Agent") — screenshots the FRONT app: open Pocket Agent first
#   ipad.sh open URL       open a URL in Safari
#   ipad.sh shot FILE.png  screenshot of the iPad
#   ipad.sh ev pop|tab|ID 'js'   evaluate JS in a Pocket Agent page
#   ax.py list / ax.py press "label"   read the front screen's labels (presses only work in debuggable apps, not Settings)
#   drive.py URL 'js' Left,Right 'js'   real key presses in Safari via Remote Automation (Settings → Safari → Advanced)
#   ipad.sh diag [pop|tab] [N]   last N diagnostics events (timings/errors only, no screen text)
ROOT=$(cd "$(dirname "$0")/../.." && pwd); V="$ROOT/.venv/bin"; D=${IPAD_UDID:-00008101-001D491A3EE9A01E}
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
case "$1" in
  setup) /opt/homebrew/bin/python3.13 -m venv "$ROOT/.venv" && "$V/pip" install -q pymobiledevice3 websocket-client ;;
  inspector) pkill -f "webinspector cdp"; (nohup "$V/pymobiledevice3" webinspector cdp --port 9333 >/tmp/pa-cdp.log 2>&1 &); sleep 6; echo started ;;
  pages) curl -s localhost:9333/json | "$V/python3" -c "import json,sys;[print(p['id'],p['url'][:70]) for p in json.load(sys.stdin) if 'pocket-agent' in p['url']]" ;;
  popup) xcrun devicectl device process launch --device $D --payload-url "shortcuts://run-shortcut?name=Pocket%20Agent" com.apple.shortcuts 2>&1 | tail -1 ;;
  open) xcrun devicectl device process launch --device $D --payload-url "$2" com.apple.mobilesafari 2>&1 | tail -1 ;;
  shot) "$V/pymobiledevice3" developer dvt screenshot "$2" 2>&1 | grep -iv "warn\|info" ;;
  diag) "$V/python3" "$ROOT/tools/ipad/ev.py" "${2:-pop}" "window.__diag ? window.__diag().slice(-${3:-40}) : 'old version (no diagnostics)'" 2>/dev/null ;;
  mem) "$V/python3" "$ROOT/tools/ipad/mem.py" ;;
  ev) shift; "$V/python3" "$ROOT/tools/ipad/ev.py" "$@" 2>/dev/null ;;
  *) sed -n '2,10p' "$0" ;;
esac
