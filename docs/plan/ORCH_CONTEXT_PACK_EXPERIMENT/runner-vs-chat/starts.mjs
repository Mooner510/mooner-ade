// 새 세션 첫 요청을 원인별로 가른다. CLI 기록의 prompt_snapshot(시스템 프롬프트 조각, leadingTools)을 읽어 해시만 비교한다(글은 출력하지 않음).
// node starts.mjs <transcripts.mjs --json 결과> [--show=세션id앞6자,...]
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import crypto from 'node:crypto';
const [jsonPath, ...rest] = process.argv.slice(2);
const show = ((rest.find(a => a.startsWith('--show=')) || '').slice(7)).split(',').filter(Boolean);
const d = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
const h = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 6);
const proj = path.join(os.homedir(), '.claude', 'projects'); const idx = {};
for (const dir of fs.readdirSync(proj)) { try { for (const f of fs.readdirSync(path.join(proj, dir))) if (f.endsWith('.jsonl')) idx[f.slice(0, -6)] = path.join(proj, dir, f); } catch {} }
const count = {}; const appended = {};
for (const s of d.sessions.filter(s => s.role.startsWith('ade'))) {
  let snap, u; const f = idx[s.sid];
  if (f) for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!snap && l.includes('"prompt_snapshot"')) snap = JSON.parse(l).attachment;
    if (!u && l.includes('"type":"user"')) { try { u = JSON.stringify(JSON.parse(l).message.content); } catch {} }
    if (snap && u) break;
  }
  const r = s.reqs[0]; const lead = (snap?.leadingTools || []).length > 0;
  const cat = r.read === 0 ? (lead ? '0%: Artifact 도구가 도구 목록 맨 앞에 붙음' : '0%: 1시간 안에 같은 앞부분 없음(차가움)') : r.read < 20000 ? '도구+CLI 지침까지 읽음' : '도구+CLI 지침+ADE 덧붙임까지 읽음';
  const k = s.role + ' | ' + cat; count[k] = (count[k] || 0) + 1;
  if (snap) { (appended[s.role] ||= new Set()).add(h(snap.systemPrompt.at(-1))); appended[s.role + '#'] = (appended[s.role + '#'] || 0) + 1; }
  if (snap && show.some(p => s.sid.startsWith(p))) console.log(s.sid.slice(0, 6), 'read', r.read, 'lead', (snap.leadingTools || []).length, 'artifact 언급', /artifact|아티팩트/i.test(u || ''), 'sys', snap.systemPrompt.map(x => h(x) + ':' + x.length).join(' '));
}
for (const k of Object.keys(count).sort()) console.log('%s %s', k.padEnd(56), count[k]);
for (const r of ['ade-normal', 'ade-runner', 'ade-orchestrator']) console.log(r, 'ADE 덧붙임(시스템 마지막 조각) 서로 다른 것', appended[r]?.size, '/', appended[r + '#']);
