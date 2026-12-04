#!/usr/bin/env python3
"""Quiz the ⌘⇧Space pop-up on the iPad and score it.
Needs an open pop-up (tools/ipad/ipad.sh popup) and the inspector bridge (ipad.sh inspector).
For each quiz page it hands the pop-up the page's text as screen text (what the Shortcut passes after reading the
screen), presses Return with an empty box ("answer the questions"), and scores the reply against key.json.
Usage: run.py [page numbers…]   e.g. run.py 1 3"""
import json, os, re, subprocess, sys, time, urllib.parse
here = os.path.dirname(os.path.abspath(__file__))
root = os.path.abspath(os.path.join(here, '..', '..'))
PY = os.path.join(root, '.venv', 'bin', 'python3')
EV = os.path.join(root, 'tools', 'ipad', 'ev.py')
APP = 'https://proteinleogenisis.github.io/pocket-agent/'
sys.path.insert(0, here)
import make  # noqa: E402  (rebuilds the pages; harmless)

def ev(js, timeout=40):
    try:
        out = subprocess.run([PY, EV, 'pop', js], capture_output=True, text=True, timeout=timeout).stdout.strip()
        return json.loads(out) if out else None
    except Exception:
        return None

def screen_text(pg):
    lines = [pg['title']]
    if pg['passage']: lines.append(pg['passage'])
    n = sum(len(p['qs']) for p in make.PAGES[:make.PAGES.index(pg)])
    for q, choices, _ in pg['qs']:
        n += 1
        lines.append(f'{n}. {q}')
        lines.append('   '.join(f'{l}) {c}' for l, c in zip('ABCD', choices)))
    return '\n'.join(lines)

def score(reply, items):
    # The pop-up numbers its answers 1..n per page; each block ends with the chosen option ("B. has").
    blocks = re.split(r'\n\n(?=\d+\.\s)', reply.split('\U0001F4CB')[0].strip())
    got = {}
    for it, blk in zip(items, blocks):
        lines = [l for l in blk.strip().split('\n') if l.strip()]
        m = re.match(r'\s*\**\s*([A-D])[.)]', lines[-1]) if len(lines) > 1 else None
        if m: got[it['n']] = m.group(1)
    right = sum(1 for it in items if got.get(it['n']) == it['answer'])
    return right, got

def alive():
    return ev('document.visibilityState', timeout=15) == 'visible'

key = json.load(open(os.path.join(here, 'key.json')))
sys.stdout.reconfigure(line_buffering=True)
pages = [int(a) for a in sys.argv[1:]] or list(range(1, len(make.PAGES) + 1))
tot_right = tot_q = 0
for i in pages:
    pg = make.PAGES[i - 1]
    text = screen_text(pg)
    url = APP + f'?r={int(time.time())}#ctx=' + urllib.parse.quote(text)   # the query forces a real reload
    ev(f'(location.href = {json.dumps(url)}, 1)')
    time.sleep(4)
    # Events after this page's own boot only (the log keeps older runs too).
    SINCE = "(() => { const d = window.__diag(); let b = -1; d.forEach((e, k) => { if (e.ev === 'boot') b = k; }); return d.slice(b); })()"
    t0 = time.time(); ready = None
    while time.time() - t0 < 120:
        d = ev(f"{SINCE}.find(e => e.ev === 'load-ok' || e.ev === 'load-fail') || null") or {}
        if d.get('ev') == 'load-ok': ready = d; break
        if d.get('ev') == 'load-fail': print('load failed', d); break
        time.sleep(2)
    if not ready:
        if not alive(): sys.exit(f'page {i}: the pop-up is gone or hidden (iPad locked?) — stopping')
        print(f'page {i}: AI never became ready'); continue
    ev("(window.__pa.send(''), 1)")
    t1 = time.time(); ans = None
    while time.time() - t1 < 240:
        d = ev(f"{SINCE}.find(e => e.ev === 'answer' || e.ev === 'answer-error') || null") or {}
        if d.get('ev') in ('answer', 'answer-error'): ans = d; break
        time.sleep(2)
    reply = (ev("[...document.querySelectorAll('#log > .msg.assistant')].slice(-1).map(e => e.innerText)[0] || ''") or '')
    right, got = score(reply, key[str(i)])
    tot_right += right; tot_q += len(key[str(i)])
    print(f"\n=== page {i} ({pg['title']}): {right}/{len(key[str(i)])}   load {ready.get('sec')}s phase {ready.get('phase')}   answer {ans and ans.get('total')} ms ({ans and ans.get('chars')} chars)")
    for it in key[str(i)]:
        mark = 'ok ' if got.get(it['n']) == it['answer'] else 'XX '
        print(f"  {mark}{it['n']}: got {got.get(it['n'], '?')}  key {it['answer']}")
    print('  reply:', reply[:900].replace('\n', ' | '))
print(f'\nTOTAL {tot_right}/{tot_q}')
