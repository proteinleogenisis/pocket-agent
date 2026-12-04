// In-browser quiz harness (paste-free: loaded with import() into a page where window.__llm is loaded).
// runPipeline(pages) scores the app's real "answer the questions" path; run(strategy) scores a custom prompt per question.
const base = new URL('../../', import.meta.url).href;
export async function quiz(file = 'quiz.json') { return (await fetch(new URL(file, import.meta.url))).json(); }
export function screenText(pages, pg) {
  const lines = [pg.title];
  if (pg.passage) lines.push(pg.passage);
  let n = 0; for (const p of pages) { if (p === pg) break; n += p.qs.length; }
  for (const [q, ch] of pg.qs) { n++; lines.push(`${n}. ${q}`); lines.push(ch.map((c, i) => `${'ABCD'[i]}) ${c}`).join('   ')); }
  return lines.join('\n');
}
const letterOf = (s) => (/^\s*\**\s*([A-D])[.)]/.exec(s) || /Answer:?\s*\**\(?([A-D])\b/i.exec(s) || [])[1] || null;
export async function runPipeline(pages, chain) {
  const agent = await import(base + 'js/agent.js?v=' + Date.now());
  if (chain) Object.assign(agent.QA_CHAIN, chain);
  const out = []; let right = 0, total = 0; const t0 = performance.now();
  for (const pg of pages) {
    const screen = screenText(pages, pg);
    const t = performance.now();
    const r = await agent.handle({ text: 'answer the questions', llm: window.__llm, settings: { contextWindow: 2048, maxTokens: 768 }, history: [], screen, ui: { status() {}, token() {}, confirm: async () => false } });
    const parts = String(r.text).split(/\n\n(?=\*\*\d+\.)/);
    pg.qs.forEach(([q, ch, a], i) => {
      const body = (parts[i] || '').split('\n').slice(1).join(' ');
      const got = letterOf(body); total++; if (got === a) right++;
      out.push({ q: q.slice(0, 50), got, key: a, ok: got === a, body: body.slice(0, 160) });
    });
    out.push({ page: pg.title, ms: Math.round(performance.now() - t) });
  }
  return { right, total, ms: Math.round(performance.now() - t0), out };
}
// strategy(q, choices, pg) → { messages, maxTokens, parse(text) → letter }
export async function run(pages, strategy) {
  const out = []; let right = 0, total = 0, toks = 0; const t0 = performance.now();
  for (const pg of pages) for (const [q, ch, a] of pg.qs) {
    const s = strategy(q, ch, pg);
    const t = performance.now();
    const { text, stats } = await window.__llm.stream(s.messages, { temperature: 0, maxTokens: s.maxTokens || 300 });
    const got = s.parse(text); total++; if (got === a) right++;
    toks += stats?.completion_tokens || 0;
    out.push({ q: q.slice(0, 40), got, key: a, ok: got === a, ms: Math.round(performance.now() - t), toks: stats?.completion_tokens, pre: stats?.prompt_tokens, text: text.slice(-220) });
  }
  return { right, total, ms: Math.round(performance.now() - t0), toks, out };
}
