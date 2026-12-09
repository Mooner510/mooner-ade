// Claude CLI 세션 기록(~/.claude/projects/**/<세션>.jsonl)의 요청별 usage로 캐시 적중을 잰다. 읽기만 한다.
// 역할은 ADE 채팅 기록의 session 이벤트(sessionId → meta.role)로 붙이고, ADE에 없는 세션은 cwd로 가른다.
// node transcripts.mjs [--since=YYYY-MM-DD] [--json=out.json]
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
const args = process.argv.slice(2);
const since = Date.parse((args.find(a => a.startsWith('--since=')) || '--since=1970-01-01').slice(8));
const jsonOut = (args.find(a => a.startsWith('--json=')) || '').slice(7);
const ade = path.join(process.env.LOCALAPPDATA || '', 'mooner-ade');
const roleOf = new Map();
for (const h of fs.existsSync(ade) ? fs.readdirSync(ade) : []) {
  const cd = path.join(ade, h, 'chat'); if (!fs.existsSync(cd)) continue;
  for (const id of fs.readdirSync(cd)) {
    let meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(cd, id, 'meta.json'), 'utf8')); } catch {}
    const ev = path.join(cd, id, 'events.jsonl'); if (!fs.existsSync(ev)) continue;
    for (const m of fs.readFileSync(ev, 'utf8').matchAll(/"kind":"session","sessionId":"([0-9a-f-]+)"/g)) roleOf.set(m[1], 'ade-' + (meta.role || 'normal'));
  }
}
const proj = path.join(os.homedir(), '.claude', 'projects');
const sessions = [];
for (const p of fs.readdirSync(proj)) {
  const dir = path.join(proj, p); if (!fs.statSync(dir).isDirectory()) continue;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue;
    const sid = f.slice(0, -6); const seen = new Set(); const reqs = []; let cwd = '';
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
      if (!line.includes('"usage"')) { if (!cwd) { const m = line.match(/"cwd":"([^"]+)"/); if (m) cwd = m[1]; } continue; }
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.isSidechain || e.type !== 'assistant') continue;
      const m = e.message || {}; const u = m.usage; if (!u || !m.id || seen.has(m.id)) continue; seen.add(m.id);
      if (m.model === '<synthetic>') continue;
      cwd = cwd || e.cwd || '';
      reqs.push({ at: Date.parse(e.timestamp), model: m.model, input: u.input_tokens || 0, read: u.cache_read_input_tokens || 0, create: u.cache_creation_input_tokens || 0,
        c1h: u.cache_creation?.ephemeral_1h_input_tokens || 0 });
    }
    if (!reqs.length || reqs[0].at < since) continue;
    let role = roleOf.get(sid);
    if (!role) role = /orchestration[\/-]+home/i.test(cwd) ? 'cli-orch?' : /worktrees[\/-]+chat-/i.test(cwd) ? 'cli-worktree' : 'other';
    sessions.push({ sid, role, cwd, model: reqs[0].model, reqs });
  }
}
const sum = (a, k) => a.reduce((s, r) => s + r[k], 0);
const hit = a => { const t = sum(a, 'read') + sum(a, 'create') + sum(a, 'input'); return t ? sum(a, 'read') / t : NaN; };
const pct = x => isNaN(x) ? '-' : (100 * x).toFixed(1) + '%';
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
console.log('role\tsessions\treq/sess(med)\tALL hit\tfirst hit(sum)\tfirst med\tfirst=0\tfirst create(med)\treq 2-5 hit\treq 6+ hit\tsessions<=5 req');
const groups = [...new Set(sessions.map(s => s.role))].sort();
const out = [];
for (const g of groups) {
  const S = sessions.filter(s => s.role === g); const all = S.flatMap(s => s.reqs);
  const first = S.map(s => s.reqs[0]);
  const o = { role: g, n: S.length, perSess: med(S.map(s => s.reqs.length)), all: hit(all), first: hit(first),
    firstMed: med(first.map(r => r.read / (r.read + r.create + r.input || 1))), zero: first.filter(r => r.read === 0).length,
    firstCreate: med(first.map(r => r.create)), r25: hit(S.flatMap(s => s.reqs.slice(1, 5))), r6: hit(S.flatMap(s => s.reqs.slice(5))), short: S.filter(s => s.reqs.length <= 5).length };
  out.push(o);
  console.log([g, o.n, o.perSess, pct(o.all), pct(o.first), pct(o.firstMed), o.zero, o.firstCreate, pct(o.r25), pct(o.r6), o.short].join('\t'));
}
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ out, sessions: sessions.map(s => ({ ...s, cwd: undefined })) }, null, 1));
