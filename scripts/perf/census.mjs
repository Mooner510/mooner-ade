// What ADE does on its own over a period: every process it starts (by command), the API calls and websocket messages its server handles,
// and the memory its process tree holds at the end. The 2026-12-01 audit measured render times only and missed that the app was starting
// git, ps, security and wakatime-cli every few seconds; this counts those directly.
//   node scripts/perf/census.mjs [--seconds 60] [--root <pid> ...] [--out file.json] [--label text]
// Without --root it reads the session in VERIFY_OUT (scripts/perf/session.mjs or session.mjs new): its server pids, and, when that server was
// started with ADE_PERF_COUNT=1, its request and message counters (perf/counters). An installed app: --root <Electron main pid>.
// Processes under an agent CLI (claude, codex, cursor-agent) or inside a terminal's shell are the agent's or the user's own work and are left out,
// and so are the harness's own requests (verify/*, perf/*). Dev-only processes (the Vite esbuild service) are listed apart from the RSS total.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const all = name => argv.flatMap((value, at) => value === name ? [argv[at + 1]] : []);
const seconds = Number(opt('--seconds', 60)), label = opt('--label', '');
const session = process.env.VERIFY_OUT && existsSync(join(process.env.VERIFY_OUT, 'env.json')) ? JSON.parse(readFileSync(join(process.env.VERIFY_OUT, 'env.json'), 'utf8')) : null;
const roots = new Set((all('--root').length ? all('--root') : session?.serverPids ?? []).map(Number).filter(Boolean));
if (!roots.size) { console.error('측정할 프로세스가 없습니다: --root <pid> 또는 VERIFY_OUT 세션을 주세요.'); process.exit(2); }

const AGENT = /(^|\/)(claude|codex|cursor-agent)(\s|$)|@anthropic-ai\/claude-code|@openai\/codex/;
const SHELL = /^-?(\/\S*\/)?(zsh|bash|sh|fish|pwsh|powershell|cmd)(\.exe)?(\s+-[il]+)*\s*$/i, DEV = /\/esbuild\b|\/vite\b/;
const listing = () => execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,args='], { encoding: 'utf8', maxBuffer: 1 << 24 }).trim().split('\n').flatMap(line => {
  const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
  return match ? [{ pid: +match[1], ppid: +match[2], rss: +match[3], args: match[4] }] : [];
});
// The root a process belongs to, or null (outside, or under an agent CLI).
function owner(row, byPid) {
  for (let at = row, depth = 0; at && depth < 30; depth++) {
    if (roots.has(at.pid)) return at === row ? null : at.pid;
    const parent = byPid.get(at.ppid);
    if (parent && AGENT.test(parent.args)) return null;
    if (parent && roots.has(parent.pid) && at !== row && SHELL.test(at.args)) return null;
    at = parent;
  }
  return null;
}
const name = args => { const [file, ...rest] = args.split(/\s+/); const base = file.split('/').pop(); return [base, ...rest.filter(word => !word.startsWith('/')).slice(0, base === 'git' || base === 'node' ? 2 : 1)].join(' ').slice(0, 90); };

const counters = async reset => {
  if (!session?.origin || !session.cookie) return null;
  try {
    const response = await fetch(`${session.origin}/api/perf/counters`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: session.cookie, origin: session.origin }, body: JSON.stringify({ reset }) });
    const body = await response.json();
    return body?.ok === false || body?.error ? null : body.value ?? body;
  } catch { return null; }
};

const seen = new Set(), started = new Map();
let first = true;
const tick = () => {
  const rows = listing(), byPid = new Map(rows.map(row => [row.pid, row]));
  for (const row of rows) {
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    if (first || owner(row, byPid) === null) continue;
    const key = name(row.args); started.set(key, (started.get(key) ?? 0) + 1);
  }
  first = false;
};
await counters(true);
tick();
const timer = setInterval(tick, 150);
await new Promise(resolve => setTimeout(resolve, seconds * 1000));
clearInterval(timer);
const after = await counters(false);
const rows = listing(), byPid = new Map(rows.map(row => [row.pid, row]));
const tree = rows.filter(row => roots.has(row.pid) || owner(row, byPid) !== null);
const app = tree.filter(row => !DEV.test(row.args)), harness = action => /^(verify|perf)\//.test(action);
if (after) for (const action of Object.keys(after.api)) if (harness(action)) delete after.api[action];

const result = {
  label, seconds, at: new Date().toISOString(), roots: [...roots],
  spawned: Object.fromEntries([...started].sort((a, b) => b[1] - a[1])), spawnedTotal: [...started.values()].reduce((sum, n) => sum + n, 0),
  rssMb: Math.round(app.reduce((sum, row) => sum + row.rss, 0) / 1024), processes: app.length,
  tree: tree.map(row => ({ pid: row.pid, rssMb: Math.round(row.rss / 1024), command: name(row.args), dev: DEV.test(row.args) })),
  ...(after && { api: after.api, ws: after.ws })
};
const out = opt('--out');
if (out) writeFileSync(out, JSON.stringify(result, null, 2));
console.log(`${label ? `[${label}] ` : ''}${seconds}초: 새 프로세스 ${result.spawnedTotal}개, 트리 ${result.processes}개 ${result.rssMb}MB`);
for (const [command, count] of Object.entries(result.spawned)) console.log(`  ${String(count).padStart(4)}  ${command}`);
for (const row of result.tree) console.log(`  rss ${String(row.rssMb).padStart(5)}MB  ${row.command}${row.dev ? ' (개발용, 합계 제외)' : ''}`);
if (after) {
  const total = map => Object.values(map).reduce((sum, item) => sum + item.count, 0);
  console.log(`API 요청 ${total(after.api)}개, WS 메시지 ${total(after.ws)}개 (${Math.round(Object.values(after.ws).reduce((sum, item) => sum + item.bytes, 0) / 1024)}KB)`);
  for (const [action, item] of Object.entries(after.api).sort((a, b) => b[1].count - a[1].count).slice(0, 15)) console.log(`  api ${String(item.count).padStart(4)}  ${action}`);
  for (const [type, item] of Object.entries(after.ws).sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 10)) console.log(`  ws  ${String(item.count).padStart(4)}  ${String(Math.round(item.bytes / 1024)).padStart(6)}KB  ${type}`);
}
