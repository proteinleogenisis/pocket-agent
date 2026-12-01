"""Memory of the iPad's web and Shortcuts processes (MB): footprint now and anon peak. Usage: mem.py"""
import json, subprocess, sys, os
exe = os.path.join(os.path.dirname(sys.executable), 'pymobiledevice3')
out = subprocess.run([exe, 'developer', 'dvt', 'sysmon', 'process', 'single'], capture_output=True, text=True, timeout=120).stdout
want = ('WebContent', 'MobileSafari', 'SafariViewService', 'BackgroundShortcutRunner', 'Shortcuts', 'WebKit.GPU', 'WebKit.Networking')
rows = [p for p in json.loads(out) if any(w in (p.get('name') or '') for w in want)]
for p in sorted(rows, key=lambda p: -p.get('physFootprint', 0)):
    print(f"{p['pid']:>6}  {p['name'][:34]:34s} now {p.get('physFootprint',0)/1e6:6.0f} MB   peak {p.get('memAnonPeak',0)/1e6:6.0f} MB")
