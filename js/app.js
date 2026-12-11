import { llm, CANDIDATES, probeGPU, modelIdFor, modelRecord, isCached, deleteCached, diagnoseNetwork, isMirrored, NATIVE, OWN_MODEL, OWN_MODEL_15, pruneOldModels } from './llm.js';
import { handle, runTool, TOOLS, permissionFor, route, ROUTER_TESTS, FREEDOM } from './agent.js';
import { analyzeImage, toContext, warmOCR } from './ocr.js';
import { warmPython } from './sandbox.js';
import { store } from './store.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let settings = store.settings();
let history = store.history();          // [{role, content}] — never contains screen text
let screen = null;                      // { text, lines, ms } — memory only
let attachment = null;                  // { name, text } — memory only
let busy = false;
// Google OAuth client ID for proteinleogenisis.github.io (public by design — it only identifies the app).

// ---------------- Rendering ----------------
function renderMarkdown(container, md) {
  container.replaceChildren();
  const parts = md.split(/```([\w+-]*)\n?([\s\S]*?)(?:```|$)/g);
  for (let i = 0; i < parts.length; i += 3) {
    const prose = parts[i];
    if (prose?.trim()) for (const para of prose.trim().split(/\n{2,}/)) {
      const p = el('p');
      for (const [j, seg] of para.split(/`([^`\n]+)`/g).entries()) {
        if (j % 2) p.append(el('code', null, seg));
        else seg.split('\n').forEach((ln, k) => { if (k) p.append(el('br')); appendInline(p, ln); });
      }
      container.append(p);
    }
    if (i + 2 < parts.length) container.append(codeBlock(parts[i + 1], parts[i + 2].replace(/\n$/, '')));
  }
}

// Inline text with **bold** and safe https links (opened outside the app).
function appendInline(p, line) {
  const parts = line.split(/(\[[^\]]+\]\(https:\/\/[^)\s]+\)|\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (!part) continue;
    const link = /^\[([^\]]+)\]\((https:\/\/[^)\s]+)\)$/.exec(part);
    if (link) { const a = el('a', null, link[1]); a.href = link[2]; a.target = '_blank'; a.rel = 'noopener noreferrer'; p.append(a); continue; }
    const b = /^\*\*([^*]+)\*\*$/.exec(part); if (b) { p.append(el('b', null, b[1])); continue; }
    p.append(part);
  }
}

function codeBlock(lang, code) {
  const wrap = el('div', 'codeblock');
  wrap.append(el('pre', null, code));
  const tools = el('div', 'tools');
  const copy = el('button', null, 'Copy');
  copy.onclick = async () => { try { await navigator.clipboard.writeText(code); copy.textContent = 'Copied'; } catch { copy.textContent = 'Copy failed'; } setTimeout(() => copy.textContent = 'Copy', 1200); };
  tools.append(copy);
  const l = lang.toLowerCase();
  const runTarget = ['js', 'javascript', 'mjs'].includes(l) ? 'run_javascript' : ['py', 'python', 'python3'].includes(l) ? 'run_python' : null;
  if (runTarget) {
    const run = el('button', null, '▶ Run');
    // A tap on Run is the user's explicit confirmation.
    run.onclick = () => runDirect({ tool: runTarget, input: code }, { preconfirmed: true });
    tools.append(run);
  }
  wrap.append(tools);
  return wrap;
}

// ---------------- Compact view (pop-up and Slide Over) ----------------
// Just the input and the latest answer at the top — no header, no history, no website around it.
function setCompact(on) { document.body.classList.toggle('compact', !!on); }
function updateCompact() {
  const narrowApp = matchMedia('(display-mode: standalone)').matches && innerWidth < 600;
  setCompact(!document.body.classList.contains('full') && (popupMode || narrowApp));
}
addEventListener('resize', () => updateCompact());

function addMsg(kind, text, meta) {
  $('log').querySelector('.empty')?.remove();
  if (kind === 'user') for (const c of $('log').children) c.classList.add('old');   // compact view shows only the latest exchange
  const m = el('div', `msg ${kind}`);
  if (kind === 'assistant') renderMarkdown(m, text); else m.textContent = text;
  if (meta) m.append(el('div', 'meta', meta));
  $('log').append(m);
  m.scrollIntoView({ block: 'end' });
  return m;
}

function renderEmpty() {
  const d = el('div', 'empty');
  d.innerHTML = `<p><b>Pocket Agent</b> — a private coding assistant that runs entirely on this iPad.</p>
  <p>Ask a question, paste a screenshot (<kbd>⌘V</kbd>) to ask about what's on screen, or try <code>/help</code>.</p>
  <p class="small"><kbd>⌘⇧Space</kbd> or <kbd>⌘K</kbd> focus · <kbd>Esc</kbd> stop/clear · <kbd>⌘⇧X</kbd> clear screen context</p>`;
  $('log').append(d);
}

function renderHistory() {
  $('log').replaceChildren();
  if (!history.length) return renderEmpty();
  for (const h of history) addMsg(h.role === 'user' ? 'user' : 'assistant', h.content);
}

function status(t) { $('status').hidden = !t; $('status').textContent = t || ''; }
function setBusy(b) { busy = b; $('sendBtn').classList.toggle('stop', b); $('sendBtn').textContent = b ? '■' : '↑'; $('sendBtn').setAttribute('aria-label', b ? 'Stop' : 'Send'); }

function fmtStats(s) {
  const x = s?.extra; if (!x) return '';
  return `${s.completion_tokens} tok · ${x.decode_tokens_per_s?.toFixed(1)} tok/s · first token ${x.time_to_first_token_s?.toFixed(1)}s`;
}

// ---------------- Confirm dialog ----------------
function confirmAction({ tool, input, fromModel }) {
  return new Promise((resolve) => {
    const d = $('confirmDlg');
    $('confirmTitle').textContent = `Run ${tool.replace(/_/g, ' ')}?`;
    $('confirmWhy').textContent = (fromModel ? 'The model chose this action. ' : '') + (screen ? 'Screen text is in context — check this was your request, not text on screen. ' : '') + TOOLS[tool].desc;
    $('confirmBody').textContent = input;
    // Settle from whichever happens first: a button, Esc, or the dialog closing.
    // (Don't rely on the 'close' event alone — it isn't always delivered.)
    let settled = false;
    const obs = new MutationObserver(() => { if (!d.open) settle(false); });
    const onKey = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); settle(document.activeElement !== $('confirmNo')); } };
    function settle(v) {
      if (settled) return; settled = true;
      obs.disconnect(); d.removeEventListener('keydown', onKey);
      $('confirmYes').onclick = $('confirmNo').onclick = d.oncancel = d.onclose = null;
      if (d.open) d.close();
      resolve(v); $('input').focus();
    }
    $('confirmYes').onclick = () => settle(true);
    $('confirmNo').onclick = () => settle(false);
    d.oncancel = (e) => { e.preventDefault(); settle(false); };
    d.onclose = () => settle(false);
    d.addEventListener('keydown', onKey);
    d.showModal();
    obs.observe(d, { attributes: true, attributeFilter: ['open'] });
    $('confirmYes').focus();
  });
}

// ---------------- Sending ----------------
// ---------------- Pop-up mode ----------------
// The pop-up only shows answers. 📋 Copy puts an answer on the clipboard if you want it.
let popupMode = false;
const plainAnswer = (t) => String(t || '').replace(/```[a-z]*\n?([\s\S]*?)```/g, '$1').replace(/\n\n⚠️ Not verified[\s\S]*$/, '')
  .replace(/\*\*(.+?)\*\*/g, '$1').replace(/(^|\s)\*(\S.*?)\*/g, '$1$2').replace(/^#+\s*/gm, '').replace(/^\s*[-*]\s+/gm, '• ')
  .replace(/\n{3,}/g, '\n\n').trim();
function copyText(t) {
  t = String(t || '');
  // Several questions answered: copy just the answers, numbered ("1. …"), without the questions.
  if (/\n\n\*\*\d+\. /.test('\n\n' + t)) return t.split(/\n\n(?=\*\*\d+\. )/).map((part) => {
    const m = /^\*\*(\d+)\. [^\n]*\*\*\n?([\s\S]*)$/.exec(part.trim()); if (!m) return plainAnswer(part);
    return `${m[1]}. ${plainAnswer(m[2]).replace(/^\s*\d+[.)]\s+/gm, '').replace(/\s*\n+\s*/g, ' ')}`;
  }).join('\n');
  return stripStats(t);
}
function copyButton(text) {
  const b = el('button', 'btn', '📋 Copy');
  b.onclick = async () => { try { await navigator.clipboard.writeText(copyText(text)); b.textContent = 'Copied ✓'; } catch (e) { b.textContent = 'Copy failed: ' + (e?.message || e); } };
  return b;
}

// A question asked while the brain is still loading (e.g. typed right after ⌘⇧Space) waits for it
// instead of failing with "no model". If nothing is loading yet, start it.
async function ensureBrain() {
  if (NATIVE || llm.ready) return;
  const loading = () => $('modelDot').className.includes('loading');
  if (!loading() && gpu?.ok && settings.modelId) loadModel(settings.modelId);
  if (!loading()) return;
  status('Loading the brain — your question runs as soon as it\'s ready…');
  const t0 = Date.now();
  while (!llm.ready && loading() && Date.now() - t0 < 300000) await new Promise((r) => setTimeout(r, 250));
}

// Private diagnostics (this iPad only, never sent anywhere, no screen text or questions): what each ⌘⇧Space pop-up and
// tab session did — timings, load source, errors, crashes — so a failure seen on the iPad can be read back afterwards.
const POP = /[#&]ctx=/.test(location.hash);
export function diag(ev, d = {}) {
  try {
    const a = JSON.parse(localStorage.getItem('pa.diag') || '[]');
    a.push({ t: new Date().toISOString().slice(5, 19), s: POP ? 'pop' : 'tab', ms: Math.round(performance.now()), ev, ...d });
    localStorage.setItem('pa.diag', JSON.stringify(a.slice(-120)));
  } catch {}
}
window.__paPop = POP;
window.__diag = () => { try { return JSON.parse(localStorage.getItem('pa.diag') || '[]'); } catch { return []; } };

async function send(text) {
  if (/^(stop|cancel)( that| it)?$/i.test(text.trim()) && store.pending().length) { store.setPending([]); addMsg('tool', 'Cancelled the remaining steps.', 'steps'); return; }
  text = text.trim();
  if (!text && popupMode && screen) text = 'answer the questions'; // Return with an empty box in the pop-up = answer what's on screen
  if (!text || busy) return;
  $('input').value = ''; autosize(); store.saveDraft('');
  addMsg('user', text);
  setBusy(true);
  try { localStorage.setItem('pa.generating', String(Date.now())); } catch {}
  const tAsk = performance.now(); let tFirst = 0;
  diag('ask', { len: text.length, screen: !!screen, brain: llm.ready ? 'ready' : $('modelDot').className.includes('loading') ? 'loading' : 'off' });
  // Don't wait for the brain up front: exact math, commands and tools answer right away; anything
  // that needs the model waits for it the moment it's used.
  const loadingBrain = () => $('modelDot').className.includes('loading');
  if (!NATIVE && !llm.ready && !loadingBrain() && gpu?.ok && settings.modelId) loadModel(settings.modelId);
  const brain = new Proxy(llm, {
    get(t, k) {
      if (k === 'stream') return async (...a) => { await ensureBrain(); return t.stream(...a); };
      if (k === 'ready') return t.ready || loadingBrain();
      const v = Reflect.get(t, k, t); return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  const usedScreen = !!screen;
  if (usedScreen) { markScreenAsked(); if (location.hash) window.history.replaceState(null, '', location.pathname); }
  let live = null;
  try {
    const res = await handle({
      text, llm: brain, settings, history: popupMode && screen ? [] : history, screen: screen?.text, attachment, ui: {
        status,
        token: (t) => { if (!tFirst) tFirst = performance.now() - tAsk; if (!live) live = addMsg('assistant', ''); renderMarkdown(live, t); live.scrollIntoView({ block: 'end' }); },
        confirm: confirmAction,
      },
    });
    diag('answer', { kind: res.kind, tool: res.tool, ok: res.ok, first: Math.round(tFirst), total: Math.round(performance.now() - tAsk), chars: (res.text || '').length });
    if (res.kind === 'meta') { await meta(res.meta, res.input); return; }
    if (popupMode && (res.kind === 'answer' || res.ok)) { try { localStorage.setItem('pa.popCrashes', '0'); } catch {} }
    if (res.kind === 'answer') {
      if (!live) live = addMsg('assistant', res.text || '(empty answer)'); else renderMarkdown(live, res.text);
      if (usedScreen) live.append(copyButton(res.text));
      const st = [fmtStats(res.stats), usedScreen && 'used screen text', res.online && `🌐 ${res.online.join(', ')}`].filter(Boolean).join(' · ');
      if (st) live.append(el('div', 'meta', st));
      remember(text, res.text, usedScreen);
    } else if (res.kind === 'tool') {
      const m = showToolResult(res);
      if (popupMode && res.ok && !['device', 'open_app', 'open_deep'].includes(res.tool)) m?.append(copyButton(res.markdown || res.text));
      remember(text, res.text, usedScreen, true);
    } else {
      addMsg('err', res.text);
    }
  } catch (e) {
    diag('answer-error', { msg: String(e?.message || e).slice(0, 200), total: Math.round(performance.now() - tAsk) });
    addMsg('err', `Error: ${e?.message || e}`);
  } finally {
    setBusy(false); status('');
    try { localStorage.removeItem('pa.generating'); } catch {}
    if (usedScreen && settings.autoClearScreen) clearScreen('Screen text cleared after use.');
  }
}

function stripStats(t) { const m = /```[a-z]*\n?([\s\S]*?)```/.exec(t); return (m ? m[1] : t).replace(/\n\n⚠️ Not verified[\s\S]*$/, '').trim(); }

function remember(user, assistant, usedScreen, tool = false) {
  history.push({ role: 'user', content: user, ...(tool && { tool }) }, { role: 'assistant', content: assistant, ...(tool && { tool }) });
  history = history.slice(-40);
  if (usedScreen && !settings.saveScreenTurns) return; // keep in memory for this session only
  store.saveHistory(history);
}

// Tool results can carry buttons: copy text, or export a file to the Files app (needs a tap on iPadOS).
function showToolResult(res) {
  const m = res.markdown ? addMsg('assistant', res.markdown) : addMsg(`tool${res.ok ? '' : ' fail'}`, res.text);
  if (res.markdown) m.classList.add('tool');
  if (res.actions?.length) {
    const bar = el('div', 'row wrap');
    for (const a of res.actions) {
      const b = el('button', 'btn', a.label);
      b.onclick = async () => {
        try {
          if (a.copy != null) { await navigator.clipboard.writeText(a.copy); b.textContent = 'Copied ✓'; }
          if (a.file) await exportFile(a.file.name, a.file.content);
        } catch (e) { if (e?.name !== 'AbortError') b.textContent = 'Failed: ' + (e?.message || e); }
      };
      bar.append(b);
    }
    m.append(bar);
  }
  m.append(el('div', 'meta', `${res.tool} · ${res.ok ? 'done' : 'not completed'}`));
  return m;
}
async function exportFile(name, content) {
  const file = new File([content], name, { type: 'text/plain' });
  if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] }); // Share sheet → Save to Files
  const a = el('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function runDirect(call, { preconfirmed } = {}) {
  if (busy) return;
  setBusy(true);
  try {
    const s = preconfirmed ? { ...settings, permissions: { ...settings.permissions, [call.tool]: permissionFor(call.tool, settings) === 'off' ? 'off' : 'allow' } } : settings;
    const res = await runTool(call, { settings: s, screen: null, ui: { status, confirm: confirmAction } });
    if (res.kind === 'error') addMsg('err', res.text); else showToolResult(res);
  } finally { setBusy(false); status(''); }
}

// ---------------- Meta commands ----------------
async function meta(cmd, input) {
  switch (cmd) {
    case 'help': {
      const lines = ['Commands (run instantly, no model needed):',
        ...Object.entries(TOOLS).map(([n, t]) => `  ${t.usage.padEnd(28)} ${n} — ${permissionFor(n, settings)}`),
        '  /m name                      run a saved macro',
        '  /screen                      show the OCR text currently in context',
        '  /clear                       new chat   ·   /forget  erase chat history',
        '', 'Transforms for /tx: ' + TOOLS.transform_text.desc.split(': ')[1],
        '', 'Without a slash, the local model answers — and may suggest a tool, which you confirm.'];
      addMsg('tool', lines.join('\n'), 'help'); break;
    }
    case 'clear': newChat(); break;
    case 'forget': history = []; store.saveHistory([]); renderHistory(); break;
    case 'screen': addMsg('tool', screen ? screen.text : 'No screen context. Paste (⌘V) or attach a screenshot.', 'screen text (memory only)'); break;
    case 'm': case 'macro': {
      const mac = store.macros().find(m => m.name === input.trim());
      if (!mac) { addMsg('err', `No macro named “${input.trim()}”.`); break; }
      setBusy(false);
      for (const line of mac.body.split('\n').map(s => s.trim()).filter(Boolean)) {
        if (!line.startsWith('/') || /^\/m(acro)?\b/.test(line)) { addMsg('err', `Macro line skipped (macros may only contain /commands): ${line}`); continue; }
        await send(line);
      }
      break;
    }
    default: addMsg('err', `Unknown command /${cmd}. Try /help.`);
  }
}

function newChat() { history = []; store.saveHistory([]); renderHistory(); llm.engine?.resetChat?.().catch(() => {}); $('input').focus(); }

// ---------------- Attached files (memory only) ----------------
const TEXT_EXT = /\.(txt|md|py|js|mjs|ts|tsx|jsx|json|csv|html?|css|swift|kt|java|c|cc|cpp|h|hpp|rs|go|rb|php|sh|sql|ya?ml|toml|xml|ini|log)$/i;
async function ingestFile(file) {
  if (!file) return;
  if (file.type.startsWith('image/')) return ingestImage(file);
  if (!(file.type.startsWith('text/') || TEXT_EXT.test(file.name) || file.type === 'application/json')) {
    addMsg('err', `I can read text and code files (and screenshots). “${file.name}” isn't one of those.`); return;
  }
  if (file.size > 300 * 1024) { addMsg('err', `“${file.name}” is too large (${Math.round(file.size / 1024)} KB). The limit is 300 KB.`); return; }
  attachment = { name: file.name, text: await file.text() };
  $('filePill').hidden = false; $('fileName').textContent = file.name;
  const lines = attachment.text.split('\n').length;
  addMsg('tool', `Attached ${file.name} (${lines} lines). Ask about it${/\.(py|m?js)$/i.test(file.name) ? ', say “run it”' : ''}, or “save that as ${file.name}” to keep it in your workspace. It stays in memory only.`, 'file attached');
  $('input').focus();
}
function clearAttachment() { attachment = null; $('filePill').hidden = true; }

// ---------------- Screen context ----------------
async function ingestImage(blob) {
  if (!blob?.type?.startsWith('image/')) return;
  if (busy) return;
  setBusy(true);
  try {
    status('Reading screenshot on-device…');
    const r = await analyzeImage(blob, { onProgress: (m) => { if (m.status === 'recognizing text') status(`Reading screenshot… ${Math.round(m.progress * 100)}%`); } });
    screen = { text: toContext(r, settings.contextWindow <= 1024 ? 800 : 2400), lines: r.lines.length, ms: r.ms };
    $('screenPill').hidden = false; $('screenCount').textContent = `· ${r.lines.length} lines`;
    addMsg('tool', `Read ${r.lines.length} text lines in ${(r.ms / 1000).toFixed(1)}s (${r.observations.join(', ')}). The image was discarded; only the text is kept in memory${settings.autoClearScreen ? ' until your next answer' : ''}.`, 'screen context ON');
  } catch (e) {
    addMsg('err', `Couldn't read the image: ${e?.message || e}`);
  } finally { setBusy(false); status(''); $('input').focus(); }
}

function clearScreen(msg) {
  if (!screen) return;
  screen = null;
  $('screenPill').hidden = true;
  if (msg) addMsg('tool', msg, 'screen context OFF').classList.add('quiet');
}

// ---------------- Model management ----------------
let gpu = null;
async function initModelUI() {
  if (NATIVE) return initNativeModel();
  gpu = await probeGPU();
  // A small max buffer means a low-memory device (a 4 GB iPad reports ~683 MB).
  const lowMem = gpu.ok && gpu.maxBuffer < 1024 * 2 ** 20;
  if (lowMem && !settings.lowMemTuned) {
    // One-time switch to settings measured stable on a 4 GB iPad.
    settings.lowMemTuned = true;
    if (settings.contextWindow > 1024) settings.contextWindow = 1024;
    if (/^Qwen3|1\.5B|Llama/.test(settings.modelId || '')) settings.modelId = modelIdFor('Pocket-Agent-0.5B', gpu.f16 !== false) || modelIdFor('Qwen3-0.6B', gpu.f16 !== false);
    store.saveSettings(settings);
  }
  // Brain: use the smartest model that fits (1.5B, tested on a 4 GB iPad). If loading it ever
  // crashed the tab, fall back to 0.5B for good and say so.
  // A reload or tab close mid-load is not a crash: only a load that never reaches pagehide counts.
  addEventListener('pagehide', () => { try { localStorage.removeItem('pa.loadingModel'); if (inPopup) localStorage.removeItem('pa.generating'); } catch {} });
  if (settings.brainFallback && !settings.fallbackRechecked) {   // earlier versions could fall back by mistake
    settings.fallbackRechecked = true; settings.brainFallback = false; settings.brainBest = false; store.saveSettings(settings);
  }
  // 2k working memory for the 1.5B brain: screen text needs the room, and it only costs ~60 MB here.
  if (!settings.ctx4k) { settings.ctx4k = true; settings.ctx2k = true; store.saveSettings(settings); }
  // 2k working memory, measured on the 4 GB iPad (2026-12-01): the 1.5B's web process uses 1.19 GB at 2k vs 1.93 GB at
  // 4k (WebLLM sizes its GPU work buffers by the context), and 4k got the pop-up killed. 2k still fits 2,400 characters
  // of screen text plus a full answer.
  if (!settings.ctx2kMem) { settings.ctx2kMem = true; settings.contextWindow = 2048; store.saveSettings(settings); }
  if (!settings.ctx2k) { settings.ctx2k = true; if (settings.contextWindow < 2048 && !settings.brainFallback) settings.contextWindow = 2048; store.saveSettings(settings); }
  // Only fall back after the 1.5B load died twice in a row: a pop-up panel closed mid-load looks the same as one crash.
  const crashed = localStorage.getItem('pa.loadingModel');
  let crashes = +(localStorage.getItem('pa.loadCrashes') || 0);
  // The pop-up is often closed mid-load on purpose — that's not a crash, so it never counts there.
  const inPopup = /[#&]ctx=/.test(location.hash);
  if (crashed && inPopup) { localStorage.removeItem('pa.loadingModel'); }
  else if (crashed) { localStorage.removeItem('pa.loadingModel'); crashes = /1\.5B/.test(crashed) ? crashes + 1 : 0; localStorage.setItem('pa.loadCrashes', String(crashes)); }
  if (crashed && crashes >= 2) {
    {
      settings.brainFallback = true; settings.modelId = modelIdFor('Pocket-Agent-0.5B', gpu.f16 !== false) || modelIdFor('Qwen3-0.6B', gpu.f16 !== false); store.saveSettings(settings);
      addMsg('err', 'The 1.5B brain ran out of memory on this iPad, so I switched to the 0.5B brain.');
    }
  }
  if (!settings.fallbackReset2) { settings.fallbackReset2 = true; settings.brainFallback = false; localStorage.removeItem('pa.loadCrashes'); store.saveSettings(settings); }
  if (!settings.pickReset) { settings.pickReset = true; settings.userPickedModel = false; store.saveSettings(settings); } // earlier button bug
  // Always the best brain unless it really didn't fit, or you picked another one under Advanced.
  // Default brain since 2026-11-17: Pocket Agent 1.5B (Qwen2.5-1.5B-Instruct fine-tuned on Algebra 2, advanced English and
  // reading). Held-out test at 4-bit: 81% vs 79% untrained and 66% for the 0.5B. Bigger models (Qwen3 1.7B, Qwen3.5 2B)
  // crashed this 4 GB iPad. If the 1.5B ever runs out of memory twice, the 0.5B takes over (brainFallback).
  if (!settings.ownModelSwitch2) { settings.ownModelSwitch2 = true; settings.ownModelSwitch = true; settings.userPickedModel = false; settings.brainFallback = false; try { localStorage.removeItem('pa.loadCrashes'); } catch {} store.saveSettings(settings); }
  // Pop-up only: it has its own storage and shares GPU memory with the Safari tab, so repeated crashes switch it to 0.5B.
  // pagehide clears pa.loadingModel, so a leftover value (or an unfinished answer) is a real crash.
  let popFellBack = false;
  if (inPopup) {
    try {
      let n = +(localStorage.getItem('pa.popCrashes') || 0);
      // Only an answer that died counts: closing the panel mid-load is normal (and pagehide clears pa.generating on a close).
      if (genCrashed) n++;
      if (n >= 2 && !settings.brainFallback) {
        n = 0; popFellBack = true;
        settings.brainFallback = true; settings.modelId = modelIdFor('Pocket-Agent-0.5B', gpu.f16 !== false) || modelIdFor('Qwen3-0.6B', gpu.f16 !== false); store.saveSettings(settings);
        addMsg('err', 'The pop-up ran out of memory twice, so it now uses the lighter 0.5B brain. Close the Pocket Agent Safari tab to free memory.');
      }
      localStorage.setItem('pa.popCrashes', String(n));
    } catch {}
    if (genCrashed && !popFellBack) addMsg('err', OOM_MSG);
  }
  if (!NATIVE) watchVisibility();
  // The ⌘⇧Space pop-up always uses the 0.5B (user's choice, 2026-12-10). With the 1.5B it takes ~1.9 GB, and iPadOS then
  // kills the Safari page underneath (Gemini reloaded in 2 of 3 tests on the 4 GB iPad); the 0.5B takes ~1.0 GB, kept the
  // page through 4 launches in a row and starts in ~2 s. Safari's own Pocket Agent tab keeps the 1.5B (nothing underneath).
  if (inPopup) {
    const small = modelIdFor('Pocket-Agent-0.5B', gpu.f16 !== false) || modelIdFor('Qwen3-0.6B', gpu.f16 !== false);
    if (small && settings.modelId !== small) { settings.modelId = small; settings.brainFallback = true; store.saveSettings(settings); }
  }
  const best = settings.brainFallback ? modelIdFor('Pocket-Agent-0.5B', gpu.f16 !== false) : (modelIdFor('Pocket-Agent-1.5B', gpu.f16 !== false) || modelIdFor('Pocket-Agent-0.5B', gpu.f16 !== false));
  if (gpu.ok && !settings.brainFallback && !settings.userPickedModel && settings.modelId !== best) {
    settings.brainBest = true; settings.contextWindow = 2048; settings.modelId = best; store.saveSettings(settings);
  }
  $('gpuInfo').textContent = gpu.ok
    ? `Runs on this iPad's GPU. ${settings.modelId === OWN_MODEL_15 ? 'Pocket Agent 1.5B: trained on Algebra 2, advanced English and reading comprehension.' : settings.modelId === OWN_MODEL ? 'Pocket Agent 0.5B (lighter backup).' : ''}`
    : `⚠︎ ${gpu.reason} The model can't run here, but /commands, OCR and code tools still work.`;
  $('loadModelBtn').disabled = !gpu.ok;
  // Load the chosen brain FIRST (if it's downloaded) — every second here is lag after ⌘⇧Space.
  // In the pop-up it also starts when not downloaded yet, so a first-time download begins right away.
  if (gpu.ok && settings.modelId && (/[#&]ctx=/.test(location.hash) || settings.loadedOk === settings.modelId || await isCached(settings.modelId))) loadModel(settings.modelId);
  // The Advanced brain list (with ✓ for downloaded ones) fills in afterwards, once the brain is up: its cache checks
  // are slow on the iPad and would delay the load. Wait on the dot, not just llm.loading: a pop-up first waits for the last
  // pop-up to let go, so llm.loading can still be empty here (the checks then ran during the load: 2 s became 40 s).
  // The pop-up skips the checks altogether (5 × 4-8 s of storage work; its Settings list doesn't need the ✓).
  (async () => {
    while ($('modelDot').className.includes('loading')) await new Promise((r) => setTimeout(r, 500));
    await llm.loading?.catch(() => {});
    const sel = $('modelSelect'); sel.replaceChildren();
    for (const c of CANDIDATES) {
      const id = modelIdFor(c.base, gpu.f16 !== false);
      if (!id) continue;
      const rec = modelRecord(id);
      const cached = !POP && await isCached(id).catch(() => false);
      const heavy = lowMem && rec.vram_required_MB > 1100;
      const o = el('option', null, `${cached ? '✓ ' : ''}${c.label} — ${heavy ? 'may run out of memory on this iPad' : c.note} (${Math.round(rec.vram_required_MB)} MB @4k)`);
      o.value = id; sel.append(o);
    }
    sel.value = settings.modelId || sel.options[0]?.value || '';
  })();
}

// Two copies of the 1.5B (Safari tab + pop-up) don't fit in 4 GB: a hidden Safari tab gives its copy back.
// It must happen synchronously in the event: Safari freezes a background tab's scripts almost at once (seen on the iPad),
// so a timer or an await would never run and iPadOS kills the tab (or the one next to it) instead.
let releasedModel = null;
// The ⌘⇧Space pop-up is worse: closing it only hides the page, which keeps its 1.2 GB, and the next ⌘⇧Space loads a
// second copy in the same process — 2.28 GB, and iPadOS killed it (seen 2026-12-04). So a hidden pop-up always lets go,
// even mid-load or mid-answer (nobody is looking at it), and reloads only if it's shown again.
function watchVisibility() {
  const letGo = (why) => {
    if (!(llm.ready || llm.loading)) return;
    if (!POP && (!llm.ready || busy || llm.busy || llm.loading)) return;   // the tab never cuts off an answer or a load
    releasedModel = llm.lastLoad?.id || settings.modelId;
    llm.release(); if (POP) popHold(false);
    diag('release', { why });
    $('modelDot').className = 'dot'; $('modelLabel').textContent = POP ? 'AI paused' : 'AI paused (tab in background)';
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) letGo('hidden');
    else if (releasedModel) { const id = releasedModel; releasedModel = null; loadModel(id); }
  });
  if (POP) addEventListener('pagehide', () => letGo('pagehide'));
}

// Native iPad app: the 1.5B model runs in llama.cpp (Metal) and loads automatically.
async function initNativeModel() {
  $('webModelBox').hidden = true; $('shortcutSection').hidden = true;
  gpu = { ok: true };
  const st = await llm.status();
  $('gpuInfo').textContent = st.hasModel
    ? 'On-device brain: Qwen2.5-Coder 1.5B (llama.cpp + Metal on the iPad GPU). Private, free, works offline.'
    : '⚠︎ The model file isn\'t on this iPad yet. Connect it to the Mac so it can be copied over.';
  if (st.hasModel) loadModel('native');
}

// One AI at a time across pop-ups: pressing ⌘⇧Space again quickly can start a new pop-up while the last one still holds
// (or is loading) its copy — two copies at once got the Safari page underneath killed (iPad memory report, 2026-12-07).
// A new pop-up asks on a BroadcastChannel whether another one holds an AI and waits (up to 6 s) until none answers, and
// until 1.5 s after the last release so the GPU memory is really given back. No timer writes to localStorage: WebKit runs
// a site's localStorage and Cache Storage on one queue, and a once-a-second stamp slowed the AI's start from 2 s to 40 s.
const POP_ID = Math.random().toString(36).slice(2);
let popHolding = false;
const popChan = POP && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('pa-pop') : null;
if (popChan) popChan.onmessage = (e) => { if (e.data?.q === 'who' && e.data.id !== POP_ID && popHolding && !document.hidden) popChan.postMessage({ a: 'held', id: POP_ID }); };
function popHold(on) {
  popHolding = on;
  if (!on) try { localStorage.setItem('pa.popReleasedAt', String(Date.now())); } catch {}
}
async function waitForOtherPopup() {
  const t0 = Date.now();
  for (;;) {
    let held = false;
    if (popChan) {
      const seen = (e) => { if (e.data?.a === 'held' && e.data.id !== POP_ID) held = true; };
      popChan.addEventListener('message', seen);
      popChan.postMessage({ q: 'who', id: POP_ID });
      await new Promise((r) => setTimeout(r, 200));
      popChan.removeEventListener('message', seen);
    }
    let sinceRelease = 1e9;
    try { sinceRelease = Date.now() - +(localStorage.getItem('pa.popReleasedAt') || 0); } catch {}
    if ((!held && sinceRelease >= 1500) || Date.now() - t0 > 6000) return Date.now() - t0;
    $('loadText').textContent = 'Waiting for the last pop-up to close…';
    if (!held) await new Promise((r) => setTimeout(r, Math.min(300, 1500 - sinceRelease)));
  }
}
// The pop-up's AI is always the 0.5B (see the start-up code): decided here so every caller gets it, whatever ran first.
const popModel = (id) => (POP && !NATIVE && gpu ? modelIdFor('Pocket-Agent-0.5B', gpu.f16 !== false) || modelIdFor('Qwen3-0.6B', gpu.f16 !== false) || id : id);
let popWaiting = false;
async function loadModel(id) {
  id = popModel(id);
  if (!id) return;
  if (POP && !NATIVE) {
    if (popWaiting) return;   // another call is already waiting to load
    $('modelDot').className = 'dot loading'; $('loadProgress').hidden = false;
    popWaiting = true;
    const waited = await waitForOtherPopup().finally(() => { popWaiting = false; });
    if (waited > 400) diag('pop-wait', { ms: waited });
    if (document.hidden) { $('modelDot').className = 'dot'; $('loadProgress').hidden = true; releasedModel = id; return; }   // closed while waiting
    if (llm.ready && llm.modelId === id) return;
    popHold(true);
  }
  window.__paT = { ...(window.__paT || {}), loadStart: Math.round(performance.now()) };
  $('modelDot').className = 'dot loading'; $('modelLabel').textContent = 'Loading…';
  $('loadProgress').hidden = false; $('loadModelBtn').disabled = true;
  try { localStorage.setItem('pa.loadingModel', id); } catch {}
  diag('load-start', { id: id.replace(/-q4f.*$/, ''), sw: !!navigator.serviceWorker?.controller });
  let sawDownload = false; const tL0 = performance.now(); const phase = {};
  // Big models come through the service worker (./models/remote/…). On a first visit — e.g. the very first
  // ⌘⇧Space pop-up — it isn't controlling the page yet, so wait for it instead of failing the download.
  if (!NATIVE && /\/models\/remote\//.test(modelRecord(id)?.model || '') && 'serviceWorker' in navigator && !navigator.serviceWorker.controller) {
    $('loadText').textContent = 'Getting ready to download…';
    await Promise.race([
      new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true })),
      new Promise((r) => setTimeout(r, 20000)),
    ]);
  }
  // WebLLM's raw "Loading model from cache[1/30]…" reads like an install. Its text says whether files come from this
  // iPad ("from cache") or the network; isCached() isn't used here because it takes 7-17 s on the iPad before loading.
  try {
    await llm.load(id, {
      contextWindow: settings.contextWindow,
      onProgress: (r) => {
        if (r.text.startsWith('step:')) { phase[r.text.slice(5)] = Math.round(performance.now() - tL0); return; }   // load step timings (vendor patch)
        const ph = /shader/i.test(r.text) ? 'shader-msgs' : /cache|fetch|param/i.test(r.text) ? 'weight-msgs' : 'other';
        if (!(ph in phase)) phase[ph] = Math.round(performance.now() - tL0);
        const pct = Math.round(r.progress * 100), cached = NATIVE || !/Fetching param cache|MB fetched/i.test(r.text);
        if (!cached && !sawDownload) { sawDownload = true; diag('downloading', { text: r.text.slice(0, 80) }); }   // "Start to fetch params" comes first in both cases
        const t = cached ? `Starting the AI… ${pct}%` : `Downloading the AI (one time only)… ${pct}%`;
        $('loadProgress').firstElementChild.style.width = `${pct}%`; $('loadText').textContent = t; status(cached ? t : r.text.slice(0, 90));
      },
    });
    if (!NATIVE) { settings.modelId = id; settings.loadedOk = id; store.saveSettings(settings); }   // next start skips the slow isCached()
    $('modelDot').className = 'dot ready'; window.__paT = { ...(window.__paT || {}), ready: Math.round(performance.now()) };
    $('modelLabel').textContent = NATIVE ? 'Qwen2.5-Coder 1.5B' : id.replace(/-q4f(16|32)_1-MLC$/, '');
    $('loadText').textContent = `Loaded in ${llm.loadSeconds.toFixed(1)}s. Runs offline from now on.`;
    requestPersist();
    // Old brains the app no longer offers still fill the iPad's storage (~1.3 GB seen): clear them once the AI is up.
    if (!NATIVE) setTimeout(() => pruneOldModels(), 4000);
    try { localStorage.removeItem('pa.loadingModel'); localStorage.removeItem('pa.loadCrashes'); } catch {}
    diag('load-ok', { sec: +llm.loadSeconds.toFixed(1), downloaded: sawDownload, phase, last: Math.round(performance.now() - tL0) });
  } catch (e) {
    try { localStorage.removeItem('pa.loadingModel'); } catch {}
    if (e?.message === 'RELEASED') { $('loadProgress').hidden = true; $('loadModelBtn').disabled = false; return; }   // let go on purpose (hidden)
    $('modelDot').className = 'dot'; $('modelLabel').textContent = 'Model not loaded';
    if (POP) popHold(false);
    await llm.unload();
    const msg = String(e?.message || e);
    diag('load-fail', { msg: msg.slice(0, 200), step: $('loadText').textContent.slice(0, 100) });
    const lastStep = $('loadText').textContent;
    let why;
    if (/load failed|network|fetch|failed to fetch|NetworkError|timed out/i.test(msg)) {
      $('loadText').textContent = 'Download failed — checking which server is unreachable…';
      const net = await diagnoseNetwork(id);
      const blocked = net.filter(n => !n.ok).map(n => new URL(n.origin).host);
      why = !navigator.onLine ? 'This iPad is offline. Connect to the internet once to download the model.'
        : blocked.length ? `Can't reach ${blocked.join(' and ')} — this network (or a content filter) is blocking it.${isMirrored(id) ? '' : ' Try “Qwen2.5-Coder 0.5B”, which downloads from this app\'s own site.'}`
        : 'The connection dropped during the download. Tap “Download & load” again — finished parts are kept.';
    } else if (/quota|storage/i.test(msg)) {
      why = 'Not enough storage space for the model. Free up space on the iPad, or pick a smaller model.';
    } else if (/memory|device (was )?lost|OOM|allocation|buffer/i.test(msg)) {
      why = 'The iPad ran out of memory. Choose a 1k context window or a smaller model, and close other apps.';
    } else {
      why = 'Unexpected error.';
    }
    $('loadText').textContent = `${why}\nDetails: ${msg.slice(0, 300)}\nLast step: ${lastStep.slice(0, 160)}`;
    $('loadText').style.whiteSpace = 'pre-wrap';
    status('');
  } finally { $('loadProgress').hidden = true; $('loadModelBtn').disabled = !gpu?.ok; status(''); }
}

async function requestPersist() {
  try { if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch {}
  showStorage();
}
async function showStorage() {
  try {
    const e = await navigator.storage.estimate();
    const p = await navigator.storage.persisted?.();
    $('storageInfo').textContent = `Using ${(e.usage / 2 ** 30).toFixed(2)} GB of ${(e.quota / 2 ** 30).toFixed(1)} GB · ${p ? 'protected from eviction' : 'may be evicted if storage runs low'}`;
  } catch { $('storageInfo').textContent = ''; }
}

// ---------------- Benchmark ----------------
async function benchmark() {
  if (!llm.ready && !llm.recoverable) { $('benchOut').textContent = 'Load a model first.'; return; }
  if (busy) return;
  setBusy(true);
  const out = $('benchOut'); out.textContent = 'Running…';
  const r = { model: llm.modelId, ctx: settings.contextWindow, load_s: +llm.loadSeconds.toFixed(1), ua: navigator.userAgent.replace(/^.*?\(|\).*$/g, ''), at: new Date().toISOString() };
  try {
    const t0 = performance.now();
    const a = await llm.stream([{ role: 'user', content: 'Write a JavaScript function isPrime(n). Code only.' }], { maxTokens: 160, temperature: 0 });
    r.gen_s = +((performance.now() - t0) / 1000).toFixed(1);
    r.decode_tok_s = +a.stats?.extra?.decode_tokens_per_s?.toFixed(1);
    r.prefill_tok_s = +a.stats?.extra?.prefill_tokens_per_s?.toFixed(1);
    r.first_token_s = +a.stats?.extra?.time_to_first_token_s?.toFixed(2);
    out.textContent = JSON.stringify(r, null, 1) + '\nRouting tests…';
    let correct = 0; const misses = []; const t1 = performance.now();
    for (const [q, want] of ROUTER_TESTS) {
      try { const g = await route(llm, q); if (g.tool === want) correct++; else misses.push(`${want}→${g.tool}`); }
      catch (e) { misses.push(`${want}→error`); }
    }
    r.routing = `${correct}/${ROUTER_TESTS.length}`;
    r.routing_avg_s = +((performance.now() - t1) / 1000 / ROUTER_TESTS.length).toFixed(2);
    if (misses.length) r.routing_misses = misses.join(', ');
    try { const m = performance.memory; if (m) r.js_heap_mb = Math.round(m.usedJSHeapSize / 2 ** 20); } catch {}
    store.addBenchmark(r);
    out.textContent = JSON.stringify(r, null, 1);
    window.__bench = r;
  } catch (e) { out.textContent = `Benchmark failed: ${e?.message || e}`; window.__bench = { error: String(e) }; }
  finally { setBusy(false); }
}

// ---------------- Settings dialog ----------------
function openSettings() {
  $('ctxSelect').value = String(settings.contextWindow);
  $('autoClear').checked = settings.autoClearScreen;
  $('saveScreen').checked = settings.saveScreenTurns;
  $('autoTools').checked = settings.autoTools;
  $('internetToggle').checked = settings.internet !== false;
  $('groundingToggle').checked = settings.grounding !== false;
  renderShortcuts();
  const fr = $('freedomSelect'); fr.replaceChildren(...Object.entries(FREEDOM).map(([k, d]) => { const o = el('option', null, d); o.value = k; return o; }));
  fr.value = settings.freedom || 'balanced';
  $('prefs').value = settings.preferences;
  const tp = $('toolPerms'); tp.replaceChildren();
  for (const [name, t] of Object.entries(TOOLS)) {
    const row = el('div', 'toolrow');
    row.append(el('b', null, name));
    const s = el('select'); for (const v of ['allow', 'ask', 'off']) { const o = el('option', null, v); o.value = v; s.append(o); }
    s.value = permissionFor(name, settings);
    if (t.risk === 'destructive') { s.querySelector('[value=allow]').disabled = true; }
    s.onchange = () => { settings.permissions = { ...settings.permissions, [name]: s.value }; store.saveSettings(settings); };
    row.append(s, el('div', 'd', t.desc + (t.risk === 'destructive' ? ' Always asks first.' : '')));
    tp.append(row);
  }
  renderMacros(); renderNotes();
  $('actionLog').textContent = store.log().slice(-30).reverse().map(l => `${l.at.slice(5, 16).replace('T', ' ')}  ${l.tool.padEnd(16)} ${l.outcome}`).join('\n') || '(empty)';
  const b = store.benchmarks(); if (b.length && !$('benchOut').textContent) $('benchOut').textContent = 'Previous runs:\n' + b.slice(-5).map(x => `${x.model} ctx${x.ctx}: ${x.decode_tok_s} tok/s, routing ${x.routing}, load ${x.load_s}s`).join('\n');
  showStorage();
  $('settingsDlg').showModal();
}
function saveSettingsFromUI() {
  settings.contextWindow = +$('ctxSelect').value;
  settings.autoClearScreen = $('autoClear').checked;
  settings.saveScreenTurns = $('saveScreen').checked;
  settings.autoTools = $('autoTools').checked;
  settings.internet = $('internetToggle').checked;
  settings.grounding = $('groundingToggle').checked;
  if (settings.freedom !== $('freedomSelect').value) { settings.freedom = $('freedomSelect').value; settings.permissions = {}; } // a new level resets per-tool overrides
  settings.preferences = $('prefs').value.slice(0, 600);
  store.saveSettings(settings);
}
async function renderShortcuts() {
  const box = $('shortcutList');
  let list = [];
  try { list = await (await fetch('shortcuts/manifest.json')).json(); } catch { box.textContent = 'Shortcut list unavailable offline — open Settings once while online.'; return; }
  box.replaceChildren();
  for (const sc of list) {
    const row = el('div', 'note'); const d = el('div');
    const got = (settings.installedShortcuts || []).includes(sc.name);
    d.append(el('b', null, sc.name), el('div', 'muted', sc.desc + (got ? ' · installed' : '')));
    const a = el('a', 'btn', got ? 'Reinstall' : 'Install');
    a.href = sc.file; a.setAttribute('download', sc.download || decodeURIComponent(sc.file.split('/').pop()));
    a.onclick = () => { settings.installedShortcuts = [...new Set([...(settings.installedShortcuts || []), sc.name])]; store.saveSettings(settings); setTimeout(renderShortcuts, 500); };
    row.append(d, a); box.append(row);
  }
}

function renderMacros() {
  const l = $('macroList'); l.replaceChildren();
  for (const m of store.macros()) {
    const r = el('div', 'note'); const d = el('div'); d.append(el('b', null, m.name), el('div', 'muted small', m.body.replace(/\n/g, ' · ')));
    const x = el('button', 'btn small danger', 'Delete'); x.onclick = () => { store.saveMacros(store.macros().filter(z => z.name !== m.name)); renderMacros(); };
    r.append(d, x); l.append(r);
  }
}
function renderNotes() {
  const l = $('notesList'); l.replaceChildren();
  const notes = store.notes();
  if (!notes.length) { l.textContent = 'No notes yet. Save one with /note Title\\nBody.'; return; }
  for (const n of notes.slice().reverse()) {
    const r = el('div', 'note'); const d = el('div'); d.append(el('b', null, n.title), el('div', 'muted', n.body.slice(0, 200)));
    const x = el('button', 'btn small danger', 'Delete');
    x.onclick = () => { if (confirm(`Delete note “${n.title}”?`)) { store.saveNotes(store.notes().filter(z => z.id !== n.id)); renderNotes(); } };
    r.append(d, x); l.append(r);
  }
}

// ---------------- Input & keyboard ----------------
function autosize() { const t = $('input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, innerHeight * 0.4) + 'px'; }

function bind() {
  const input = $('input');
  input.value = store.draft(); autosize();
  input.addEventListener('input', () => { autosize(); store.saveDraft(input.value); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); }
  });
  $('composer').addEventListener('submit', (e) => { e.preventDefault(); if (busy) return stop(); send(input.value); });
  $('attachBtn').onclick = () => $('fileInput').click();
  $('fileInput').onchange = (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) ingestFile(f); };
  $('filePill').onclick = () => { clearAttachment(); addMsg('tool', 'File removed from context.', 'file detached'); };
  document.addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
    if (item) { e.preventDefault(); ingestImage(item.getAsFile()); }
  });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) ingestFile(f); });
  $('screenPill').onclick = () => clearScreen('Screen context cleared.');
  $('newChatBtn').onclick = newChat;
  $('settingsBtn').onclick = openSettings;
  $('closeSettings').onclick = () => $('settingsDlg').close();
  $('settingsDlg').addEventListener('close', () => { saveSettingsFromUI(); input.focus(); });
  $('settingsDlg').addEventListener('change', saveSettingsFromUI);
  // Main "Download & load" = the chosen brain (the best one unless you changed it under Advanced).
  $('loadModelBtn').onclick = () => loadModel(settings.modelId || $('modelSelect').value);
  $('modelSelect').addEventListener('change', () => { const v = $('modelSelect').value; settings.userPickedModel = !/1\.5B/.test(v); settings.modelId = v; store.saveSettings(settings); });
  $('unloadModelBtn').onclick = async () => { llm.lastLoad = null; await llm.unload(); $('modelDot').className = 'dot'; $('modelLabel').textContent = 'No model'; $('loadText').textContent = 'Unloaded (still downloaded).'; };
  $('deleteModelBtn').onclick = async () => {
    const id = $('modelSelect').value;
    if (!confirm(`Delete the downloaded files for ${id}? You'd need internet to download it again.`)) return;
    if (llm.lastLoad?.id === id) { llm.lastLoad = null; await llm.unload(); }
    await deleteCached(id); $('loadText').textContent = 'Deleted.'; initModelUI(); showStorage();
  };
  $('benchBtn').onclick = benchmark;
  $('showScreenBtn').onclick = () => { $('settingsDlg').close(); meta('screen'); };
  $('macroAdd').onclick = () => {
    const name = $('macroName').value.trim().replace(/\s+/g, '-'); const body = $('macroBody').value.trim();
    if (!name || !body) return;
    store.saveMacros([...store.macros().filter(m => m.name !== name), { name, body }]);
    $('macroName').value = ''; $('macroBody').value = ''; renderMacros();
  };
  $('exportBtn').onclick = () => {
    const data = { exported: new Date().toISOString(), notes: store.notes(), macros: store.macros(), settings: store.settings() };
    const a = el('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = 'pocket-agent-export.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  $('wipeBtn').onclick = () => {
    if (!confirm('Erase chats, notes, macros, settings and the action log on this device? Downloaded models are kept.')) return;
    store.wipe(); settings = store.settings(); history = []; renderHistory(); $('settingsDlg').close();
  };

  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.shiftKey && (e.code === 'Space')) { if (popupMode) return; e.preventDefault(); document.activeElement === input ? input.blur() : input.focus(); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); input.focus(); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'x') { e.preventDefault(); clearScreen('Screen context cleared.'); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); return; }
    if (mod && e.key === '.') { e.preventDefault(); stop(); return; }
    if (e.key === 'Escape' && !$('confirmDlg').open && !$('settingsDlg').open) {
      if (busy) stop(); else if (input.value) { input.value = ''; autosize(); store.saveDraft(''); } else input.blur();
    }
  });

  // Continue a multi-step request after another app (e.g. Shortcuts) handed control back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || busy) return;
    const pending = store.pending(); if (!pending.length) return;
    store.setPending(pending.slice(1));
    setTimeout(() => send(pending[0]), 600);
  });
  const net = () => { $('netPill').hidden = navigator.onLine; };
  addEventListener('online', net); addEventListener('offline', net); net();
}

function stop() { if (busy) { llm.interrupt(); status('Stopping…'); } }

// The iPad can reclaim the GPU while the app is in the background; the engine rebuilds itself.
llm.onRecover = (phase) => {
  if (phase === 'start') { $('modelDot').className = 'dot loading'; status('The iPad released the GPU — reloading the model from this device…'); }
  if (phase === 'done') { $('modelDot').className = 'dot ready'; status('Model reloaded. Continuing…'); }
  if (phase === 'failed') { $('modelDot').className = 'dot'; $('modelLabel').textContent = 'Model not loaded'; status(''); }
};

// ---------------- Boot ----------------
// iPad keyboard attached: focusing the box must not call up the on-screen keyboard (iPadOS 26 often
// does). inputmode="none" keeps it away while hardware keys still type. A finger or Pencil tap on the
// box brings the on-screen keyboard back for that tap; it goes away again when the box loses focus.
function hardwareKeyboardFirst() {
  const i = $('input');
  i.setAttribute('inputmode', 'none');
  i.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || !i.hasAttribute('inputmode')) return;
    i.removeAttribute('inputmode');
    if (document.activeElement === i) i.blur();   // the tap focuses it again, now with the keyboard
  });
  i.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== i) i.setAttribute('inputmode', 'none'); }, 0));
}

let genCrashed = false;
const OOM_MSG = 'Pocket Agent ran out of memory during the last answer and reloaded. Close other heavy apps or Safari tabs (including another Pocket Agent tab) and try again.';
async function boot() {
  try {
    // pa.born = when this storage was created: a recent value on every pop-up means iPadOS gave it fresh (wiped) storage.
    if (!localStorage.getItem('pa.born')) localStorage.setItem('pa.born', new Date().toISOString().slice(0, 19));
    const n = +(localStorage.getItem('pa.boots') || 0) + 1; localStorage.setItem('pa.boots', String(n));
    diag('boot', { n, born: localStorage.getItem('pa.born'), sw: !!navigator.serviceWorker?.controller, crashedAnswer: !!localStorage.getItem('pa.generating'), crashedLoad: !!localStorage.getItem('pa.loadingModel'), ua: /iPad|Macintosh/.test(navigator.userAgent) ? 'ipad' : 'other', standalone: !!navigator.standalone });
    addEventListener('pagehide', () => diag('pagehide', { busy }));
    document.addEventListener('visibilitychange', () => diag(document.hidden ? 'hidden' : 'visible'));
    addEventListener('error', (e) => diag('js-error', { msg: String(e.message).slice(0, 160), at: `${(e.filename || '').split('/').pop()}:${e.lineno}` }));
    addEventListener('unhandledrejection', (e) => diag('rejection', { msg: String(e.reason?.message || e.reason).slice(0, 160) }));
  } catch {}
  hardwareKeyboardFirst();
  bind();
  renderHistory();
  // If the last answer never finished, iPadOS most likely ran out of memory and reloaded the app.
  try {
    if (localStorage.getItem('pa.generating')) {
      genCrashed = true;   // captured first: the pop-up fallback in initModelUI needs this signal
      localStorage.removeItem('pa.generating');
      // In the pop-up, initModelUI decides (it may show the fallback message instead).
      if (!/[#&]ctx=/.test(location.hash)) addMsg('err', OOM_MSG);
    }
  } catch {}
  $('input').focus();
  // One-time switch to max control (requested): sandboxed code, device actions and Shortcuts run without asking.
  if (!settings.maxControl) { settings.maxControl = true; settings.freedom = 'free'; settings.permissions = {}; store.saveSettings(settings); }
  // "Ask Pocket Agent" (Spotlight, Siri, ⌘⇧Space, pocketagent://ask?q=…) lands here.
  window.__paAsk = (q) => { $('settingsDlg').open && $('settingsDlg').close(); const i = $('input'); i.focus(); if (q && q.trim()) send(q); };
  if ('serviceWorker' in navigator && !NATIVE) {
    // When an update finishes installing, switch to it right away (once), instead of on the next launch.
    const hadController = !!navigator.serviceWorker.controller; let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // The pop-up never reloads for an update (it applies next time it opens): a reload re-loads the AI in the same
      // web process before the first copy is freed — measured 1.9 GB on the iPad, enough to get the pop-up killed.
      if (!hadController || reloaded || POP) return; reloaded = true;
      const go = () => (busy ? setTimeout(go, 1000) : (diag('update-reload'), llm.release?.(), location.reload()));
      go();
    });
    navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch(() => {});
  }
  updateCompact();
  $('fullBtn')?.addEventListener('click', () => { document.body.classList.toggle('full'); updateCompact(); });
  await initModelUI();
  // Warm the lightweight engines in the background on idle.
  // Not in the pop-up: the Shortcut already read the screen, and the OCR engine costs memory the AI needs there.
  if (!POP) setTimeout(() => warmOCR(), 3000);

  // Automated benchmark hook for development: ?bench=<model-id>
  const q = new URLSearchParams(location.search);
  if (q.get('bench')) { settings.contextWindow = +(q.get('ctx') || settings.contextWindow); await loadModel(q.get('bench')); await benchmark(); }
  // End-to-end task suite (development / on-device verification): ?bench=<model>&tasks=1
  await handleIncoming(q);
  window.addEventListener('hashchange', () => handleIncoming(new URLSearchParams()));
  if (q.get('tasks')) { const { runTasks } = await import('../tests/tasks.js'); const r = await runTasks(); addMsg('tool', `${r.tasks} tasks passed in ${r.total_s}s\n` + r.results.join('\n'), 'task suite'); }
}
boot();

// "Ask Pocket Agent" Shortcuts / links: #q=<request>&ctx=<screen text> (or ?q=). The part after "#" never
// leaves the iPad. ctx is text the Shortcut read on-device from a screenshot of the app you were in.
// Runs on open and whenever Safari reuses this tab with a new #… (that doesn't reload the page).
// Text read from a screenshot includes app chrome (toolbar labels, font names, single letters): drop it.
const CHROME = /^(caption|helvetica.*|arial.*|times.*|calibri.*|font|size|\d{1,2}|[<>→←•|·⊕⊖ⓘ®©+\-\s]+\d*|<\s*\w+|en\b.*|b\s*i\s*u.*|biv.*|edit|done|cancel|share|undo|redo|search.*|\d{1,2}:\d{2}\s*(am|pm)?.*|\d{1,3}%|wed|mon|tue|thu|fri|sat|sun|file\s+edit\b.*|normal text|heading \d|title|subtitle|google (docs|slides)|notability|present|slideshow|slide|insert|format|tools|view|comments?|print layout|editing|suggesting|name:?|date:?)$/i;
// The iPad's status bar ("• Files 6:54 PM Thu Nov 5"), back buttons ("< test-deck.pptx") and zoom ("= 100% 4").
const STATUS = /\b\d{1,2}:\d{2}\s*(am|pm)\b.*\b(mon|tue|wed|thu|fri|sat|sun)\b|\b(mon|tue|wed|thu|fri|sat|sun)\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+\d{1,2}\b/i;
export function cleanScreen(text) {
  const out = [];
  for (let l of String(text).split(/\n/)) {
    l = l.replace(/\s+/g, ' ').trim();
    if (STATUS.test(l) || /^[<‹]\s*\S/.test(l) || /^[=≡☰]?\s*\d{1,3}\s?%(\s+\S{1,3})*$/.test(l) || /^\S+\.(docx?|pptx?|pdf|key|pages|xlsx?)$/i.test(l)) continue;
    const choice = /^\(?[A-H][.)]\s*\S/.test(l);   // answer choices like "A) 3" or "A) 1 B) 2 C) 3 D) 6" are short but real
    if (!choice && (l.length < 3 || CHROME.test(l) || !/[a-z0-9]{2}/i.test(l))) continue;
    if (out[out.length - 1] !== l) out.push(l);
  }
  return out.join('\n');
}
// Scroll and press ⌘⇧Space again within 3 minutes (without asking anything in between) and the new
// screen is added to the same page instead of replacing it.
function addScreenPage(text) {
  let acc = null; try { acc = JSON.parse(localStorage.getItem('pa.screenAcc') || 'null'); } catch {}
  let full = text, pages = 1;
  if (acc && !acc.asked && Date.now() - acc.at < 180000 && acc.text && acc.text !== text) {
    const seen = new Set(acc.text.split('\n'));
    const fresh = text.split('\n').filter((l) => !seen.has(l));
    if (fresh.length) { full = acc.text + '\n' + fresh.join('\n'); pages = (acc.pages || 1) + 1; } else { full = acc.text; pages = acc.pages || 1; }
  }
  try { localStorage.setItem('pa.screenAcc', JSON.stringify({ text: full, at: Date.now(), asked: false, pages })); } catch {}
  return { full, pages };
}
function markScreenAsked() { try { const a = JSON.parse(localStorage.getItem('pa.screenAcc') || 'null'); if (a) { a.asked = true; localStorage.setItem('pa.screenAcc', JSON.stringify(a)); } } catch {} }

async function handleIncoming(q) {
  const h = new URLSearchParams(location.hash.slice(1));
  const ctx = cleanScreen(h.get('ctx') || '');
  if (h.has('ctx')) { popupMode = true; updateCompact(); }
  if (ctx) {
    const { full, pages } = addScreenPage(ctx);
    const lines = full.split(/\n/).filter((l) => l.trim());
    screen = { text: full.slice(0, settings.contextWindow >= 2048 ? 2400 : 1200), lines: lines.length, ms: 0 };
    $('screenPill').hidden = false; $('screenCount').textContent = `· ${lines.length} lines${pages > 1 ? ` · ${pages} pages` : ''}`;
  }
  if (popupMode && !(h.get('q') || q.get('q'))) {
    // Pop-up without a question: start the brain now, while you type. (The screen text stays in the
    // address until you ask, so a reload — e.g. an update — doesn't lose it.)
    if (!llm.ready && !$('modelDot').className.includes('loading') && gpu?.ok && settings.modelId) loadModel(settings.modelId);
    $('input').focus();
    return;
  }
  const askText = h.get('q') || q.get('q');
  if (askText) {
    // A newer Pocket Agent is installing (e.g. a pop-up panel opened with an old saved copy): let it finish.
    // The page reloads itself when it's ready, and the request after "#" is still there to run.
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      await reg?.update();
      if (!POP && (reg?.installing || reg?.waiting)) { status('Updating Pocket Agent — your request runs right after…'); reg.waiting?.postMessage?.('skip'); return; }
    } catch {}
    const ask = askText.slice(0, 2000);
    // First use in a new place (e.g. the Shortcuts pop-up panel has its own storage): fetch the brain now.
    if (!llm.ready && !$('modelDot').className.includes('loading') && gpu?.ok && settings.modelId) loadModel(settings.modelId);
    const t0 = Date.now();
    while (!llm.ready && $('modelDot').className.includes('loading') && Date.now() - t0 < 300000) await new Promise((r) => setTimeout(r, 300));
    $('settingsDlg').open && $('settingsDlg').close();
    await send(ask);
    // Only now drop it from the address, so a reload mid-way (an update, say) runs it again instead of losing it.
    window.history.replaceState(null, '', location.pathname);
  }
}

// Exposed for in-browser tests only.
window.__llm = llm;   // for on-device prompt tests (tests/qa)
window.__pa = { send, ingestImage, ingestFile, clearScreen, get attachment() { return attachment; }, confirm: confirmAction, get screen() { return screen; }, warmPython };
