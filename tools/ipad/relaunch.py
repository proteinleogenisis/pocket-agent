#!/usr/bin/env python3
"""Open the pop-up again and again over a page in Safari and watch memory: does the page underneath survive?
Each cycle quits the Shortcuts app (ends the previous pop-up, like closing it), reopens the Safari page, runs the
"Pocket Agent" shortcut, waits, then prints web-process memory, the pop-up's last diagnostics events and whether
the Safari page was reloaded (a marker set on it disappears when iPadOS kills its tab).
Usage: relaunch.py URL CYCLES [WAIT_SECONDS]   (KILL=0 keeps the Shortcuts processes between cycles)"""
import json, os, re, subprocess, sys, time
root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PY = os.path.join(root, '.venv', 'bin', 'python3'); EXE = os.path.join(root, '.venv', 'bin', 'pymobiledevice3')
D = os.environ.get('IPAD_UDID', '00008101-001D491A3EE9A01E')
env = {**os.environ, 'DEVELOPER_DIR': '/Applications/Xcode.app/Contents/Developer'}
url, cycles = sys.argv[1], int(sys.argv[2]); wait = float(sys.argv[3]) if len(sys.argv) > 3 else 15
KILL = os.environ.get('KILL', '1') == '1'   # quit the Shortcuts processes between cycles (a stuck shortcut ignores new runs)
host = re.sub(r'^https?://([^/]+).*', r'\1', url)
sys.stdout.reconfigure(line_buffering=True)

def sh(*a, timeout=90): return subprocess.run(a, capture_output=True, text=True, timeout=timeout, env=env).stdout
def ev(page, js):
    out = sh(PY, os.path.join(root, 'tools/ipad/ev.py'), page, js, timeout=40).strip()
    try: return json.loads(out)
    except Exception: return out
def page_id():
    for p in json.loads(sh('curl', '-s', 'localhost:9333/json')):
        if host in p['url']: return p['id']
def pids(name):
    return [l.split()[0] for l in sh('xcrun', 'devicectl', 'device', 'info', 'processes', '--device', D).splitlines() if l.rstrip().endswith('/' + name)]
def mem():
    rows = [p for p in json.loads(sh(EXE, 'developer', 'dvt', 'sysmon', 'process', 'single', timeout=120)) if 'WebContent' in (p.get('name') or '')]
    return ' '.join(f"{p['pid']}:{p.get('physFootprint', 0) / 1e6:.0f}MB" for p in sorted(rows, key=lambda p: -p.get('physFootprint', 0))[:3])

for c in range(1, cycles + 1):
    if KILL:
        for name in ('Shortcuts', 'ShortcutsUI', 'SafariViewService', 'BackgroundShortcutRunner'):
            for pid in pids(name): sh('xcrun', 'devicectl', 'device', 'process', 'terminate', '--device', D, '--pid', pid)
    # Bring Safari to the front; only the first cycle loads the URL (loading it again would reload the page).
    sh('xcrun', 'devicectl', 'device', 'process', 'launch', '--device', D, *(['--payload-url', url] if c == 1 else []), 'com.apple.mobilesafari'); time.sleep(3 if c > 1 else 8)
    pg = page_id(); mark = ev(pg, 'window.__paMark || 0') if pg else 0
    state = 'page kept' if mark else 'PAGE RELOADED' if c > 1 else 'marked'
    if not mark and pg: ev(pg, '(window.__paMark = Date.now(), 1)')
    sh('xcrun', 'devicectl', 'device', 'process', 'launch', '--device', D, '--payload-url', 'shortcuts://run-shortcut?name=Pocket%20Agent', 'com.apple.shortcuts')
    time.sleep(wait)
    d = ev('pop', "(document.getElementById('loadText')?.textContent || '') + ' | ' + (window.__diag ? window.__diag().slice(-4).map(e => e.ev + (e.sec ? ' ' + e.sec + 's' : '') + (e.ms && e.ev === 'pop-wait' ? ' ' + e.ms + 'ms' : '') + (e.why ? ' ' + e.why : '')).join(', ') : '')")
    print(f'cycle {c}: {state} before launch | mem {mem()} | pop-up: {d}')
sh('xcrun', 'devicectl', 'device', 'process', 'launch', '--device', D, 'com.apple.mobilesafari'); time.sleep(3)   # a page behind the pop-up is frozen: check it in front
pg = page_id(); print('end:', 'page kept' if pg and ev(pg, 'window.__paMark || 0') else 'PAGE RELOADED')
