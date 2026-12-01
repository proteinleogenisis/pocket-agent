"""Evaluate JavaScript in a Pocket Agent page on the iPad (needs `ipad.sh inspector` running).
Usage: ev.py PAGE_ID|pop|tab 'expression'   (wrap async work: the result must be a string or JSON-able value)"""
import json, sys, urllib.request, websocket
pid, expr = sys.argv[1], sys.argv[2]
def quick(page, js):
    w = websocket.create_connection(f"ws://localhost:9333/devtools/page/{page}", timeout=4)   # a frozen background tab never answers
    w.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": js, "returnByValue": True}}))
    while True:
        m = json.loads(w.recv())
        if m.get("id") == 1: w.close(); return m.get("result", {}).get("result", {}).get("value")
if pid in ("pop", "tab"):
    # The pop-up drops "#ctx=" from its address after the first question, so ask each page which one it is.
    pages = json.load(urllib.request.urlopen("http://localhost:9333/json"))
    pick = []
    for p in pages:
        if "pocket-agent" not in p["url"]: continue
        try: is_pop = quick(p["id"], "!!(window.__paPop ?? /ctx=/.test(location.hash))")
        except Exception: continue
        if bool(is_pop) == (pid == "pop"): pick.append(p["id"])
    if not pick: sys.exit(f"no {pid} page open")
    pid = pick[-1]
ws = websocket.create_connection(f"ws://localhost:9333/devtools/page/{pid}", timeout=15)
# Promises don't come back through this bridge: run async code, park the result on window, poll for it.
ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": f"window.__r=undefined;Promise.resolve((async()=>({expr}))()).then(v=>window.__r=JSON.stringify(v??null),e=>window.__r=JSON.stringify('ERR '+e));1"}}))
import time
while json.loads(ws.recv()).get("id") != 1: pass
for i in range(240):
    ws.send(json.dumps({"id": 2 + i, "method": "Runtime.evaluate", "params": {"expression": "window.__r", "returnByValue": True}}))
    while True:
        m = json.loads(ws.recv())
        if m.get("id") == 2 + i: break
    v = m.get("result", {}).get("result", {}).get("value")
    if v is not None: print(json.dumps(json.loads(v), ensure_ascii=False, indent=1)); break
    time.sleep(0.5)
