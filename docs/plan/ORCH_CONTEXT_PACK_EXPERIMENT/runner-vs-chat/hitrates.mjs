// 실제 ADE 채팅 기록(events.jsonl의 request_usage)으로 일반 채팅·러너·오케스트레이터의 캐시 적중을 잰다. 읽기만 한다.
// node hitrates.mjs [ADE 데이터 폴더] [--since=YYYY-MM-DD] [--json=out.json]
import fs from 'node:fs'; import path from 'node:path';
const args = process.argv.slice(2);
const root = args.find(a => !a.startsWith('--')) || path.join(process.env.LOCALAPPDATA || '', 'mooner-ade');
const since = Date.parse((args.find(a => a.startsWith('--since=')) || '--since=1970-01-01').slice(8));
const jsonOut = (args.find(a => a.startsWith('--json=')) || '').slice(7);
const rows = [];
for (const h of fs.readdirSync(root)) {
  const cd = path.join(root, h, 'chat'); if (!fs.existsSync(cd)) continue;
  for (const id of fs.readdirSync(cd)) {
    let meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(cd, id, 'meta.json'), 'utf8')); } catch {}
    if ((meta.agent || 'claude') !== 'claude') continue;
    const ev = path.join(cd, id, 'events.jsonl'); if (!fs.existsSync(ev)) continue;
    const role = meta.role || 'normal';
    let sess = null, model = null, newProc = false, afterCompact = false, prevAt = 0, idx = 0;
    for (const line of fs.readFileSync(ev, 'utf8').split('\n')) {
      if (!line.includes('"kind":"session"') && !line.includes('"kind":"request_usage"') && !line.includes('"kind":"compact"')) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.kind === 'session') { if (e.sessionId !== sess) { sess = e.sessionId; idx = 0; } newProc = true; model = e.model || model; continue; }
      if (e.kind === 'compact') { afterCompact = true; continue; }
      const u = e.usage || {}; const at = e.at || 0;
      const r = { proj: h.slice(0, 6), chat: id.slice(0, 8), role, model, sess, idx, at,
        gap: prevAt ? at - prevAt : null, input: u.input || 0, read: u.cacheRead || 0, create: u.cacheCreate || 0,
        kind: idx === 0 ? 'first' : newProc ? 'resume' : afterCompact ? 'compact' : 'in' };
      idx++; newProc = false; afterCompact = false; prevAt = at;
      if (at >= since) rows.push(r);
    }
  }
}
const hit = a => { const t = a.reduce((s, r) => s + r.read + r.create + r.input, 0); return t ? a.reduce((s, r) => s + r.read, 0) / t : NaN; };
const pct = x => isNaN(x) ? '-' : (100 * x).toFixed(1) + '%';
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const tok = a => (a.reduce((s, r) => s + r.read + r.create + r.input, 0) / 1e6).toFixed(2) + 'M';
console.log('role\tmodel\tsessions\treq\treq/sess\tALL hit\tfirst hit(sum)\tfirst hit(median)\tfirst=0%\tin-session hit\tresume hit\tafter-compact hit\twrite share of first\ttokens');
const out = [];
for (const role of ['normal', 'runner', 'orchestrator']) for (const model of [null, ...new Set(rows.filter(r => r.role === role).map(r => r.model))]) {
  const a = rows.filter(r => r.role === role && (!model || r.model === model)); if (!a.length) continue;
  const sessions = new Set(a.map(r => r.chat + r.sess)).size;
  const f = a.filter(r => r.kind === 'first');
  const created = a.reduce((s, r) => s + r.create, 0);
  const o = { role, model: model || '(all)', sessions, req: a.length, perSess: (a.length / sessions).toFixed(0), all: hit(a), first: hit(f),
    firstMed: med(f.map(r => r.read / (r.read + r.create + r.input || 1))), firstZero: f.filter(r => r.read === 0).length + '/' + f.length,
    inS: hit(a.filter(r => r.kind === 'in')), resume: hit(a.filter(r => r.kind === 'resume')), compact: hit(a.filter(r => r.kind === 'compact')),
    firstWriteShare: created ? f.reduce((s, r) => s + r.create, 0) / created : NaN, tokens: tok(a) };
  out.push(o);
  console.log([o.role, o.model, o.sessions, o.req, o.perSess, pct(o.all), pct(o.first), pct(o.firstMed), o.firstZero, pct(o.inS), pct(o.resume), pct(o.compact), pct(o.firstWriteShare), o.tokens].join('\t'));
}
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ out, rows }, null, 1));
