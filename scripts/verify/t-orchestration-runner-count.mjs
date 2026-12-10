// The runner chip counts only runners at work (a runner resting between turns shows as 대기): mixed (1 working, 2 resting) and resting only (the real server, a seeded ledger).
// Usage: VERIFY_OUT=<session> RC_SHOTS=<folder> node scripts/verify/t-orchestration-runner-count.mjs
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
await c.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
const sleep = ms => new Promise(r => setTimeout(r, ms)), SHOTS = process.env.RC_SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} });
  const text = await r.text(); try { return JSON.parse(text); } catch { return { status: r.status, text }; }`);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(300); } return null; };
const restart = () => execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
const shot = async name => { if (!SHOTS) return; await sleep(600); const r = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); };
const expand = async () => { if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await c.clickSel('.projects-head button', '펼치기'); await sleep(500); } };
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name = `러너 수 ${Date.now().toString(36)}`, id = () => randomUUID(), FOLDER = join(dirname(e.repo), `runcount-${Date.now().toString(36)}`);
const [TA, RA, RB, RC, RD] = Array.from({ length: 5 }, id);
mkdirSync(FOLDER);
const state = await call('orch/state', {}); for (const old of state.orchestrators ?? state.list ?? []) if (old?.id && old.title?.startsWith('러너 수 ')) await call('orch/delete', { id: old.id });
const created = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] }), orchId = created.id;
const project = await call('project/open', { path: FOLDER }), now = Date.now(), H = 3600_000;
const titles = { [RA]: '일하는 러너', [RB]: '쉬는 러너 1', [RC]: '쉬는 러너 2', [RD]: '쉬는 러너 3' };
for (const chat of [RA, RB, RC, RD]) { await call('chat/open', { projectId: project.id, id: chat, agent: 'claude' }); await call('chat/rename', { projectId: project.id, id: chat, title: titles[chat] }); }
const events = chat => join(e.data, project.id, 'chat', chat, 'events.jsonl');
const says = async (chat, finish) => {
  const stored = await until(async () => { const l = readFileSync(events(chat), 'utf8').split('\n').filter(Boolean); return l.some(x => x.includes('"title"')) ? l : null; }, 8000);
  const seq = stored?.length ?? 0, usage = { input: 10, output: 5, cacheRead: 0, cacheCreate: 0 };
  const lines = [{ kind: 'user', text: '일해라', images: 0, previews: [], shells: 0, by: 'plugin', seq: seq + 1, at: now }, { kind: 'message', role: 'assistant', id: `seed-${chat}`, parentToolUseId: null, blocks: [{ type: 'text', text: '작업 중' }], usage, seq: seq + 2, at: now + 1 }];
  if (finish) lines.push({ kind: 'result', status: 'success', text: 'done', sessionId: 'seed', costUsd: 0.2, usage, contextWindow: null, durationMs: 5, turns: 1, auth: 'login', seq: seq + 3, at: now + 2 });
  appendFileSync(events(chat), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
};
await says(RA, false); await says(RB, true); await says(RC, true); await says(RD, true);
const ledgerFile = join(e.data, 'orchestration', 'o', orchId, 'ledger.json'); mkdirSync(dirname(ledgerFile), { recursive: true });
const runner = (rid, title, more = {}) => ({ id: rid, orchId, chatId: rid, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'haiku', effort: 'low', account: '', title, task: title, state: 'live', startedAt: now - H, turns: 3, costUsd: 0.3, taskId: TA, ...more });
writeFileSync(ledgerFile, JSON.stringify({ rev: 0, asks: [], reports: [], tasks: [{ id: TA, title: '러너 수 시험', status: 'active', steps: [], runnerIds: [RA, RB, RC, RD], reportIds: [], createdAt: now - H, updatedAt: now - 60000, topicId: 'rc' }],
  runners: [runner(RA, titles[RA]), runner(RB, titles[RB]), runner(RC, titles[RC]), runner(RD, titles[RD])] }));
restart();
const board = await until(async () => { const b = await call('orch/board', { id: orchId }); return b.runners?.length === 4 ? b : null; }, 60000);
console.log('status', JSON.stringify(board?.runners.map(r => [r.title, r.status])));
const open = async () => {
  await c.ev(`location.reload(); return 1`).catch(() => {}); await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await c.ev(`return !!document.querySelector('.orch:not([hidden])')`).catch(() => false); i++) { await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await sleep(1500); }
  await c.clickSel('.orch-list .folder-name', name).catch(e => console.log('pick', e.message)); await sleep(2000);
};
const chip = () => c.ev(`const el = document.querySelector('.orch-chip-run'); return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null`);
const pop = async name => { await c.clickSel('.orch-chip-run').catch(() => {}); await sleep(700); const t = await c.ev(`const p = document.querySelector('[popover]:popover-open'); return p ? p.textContent.replace(/\\s+/g, ' ').trim() : null`); console.log(name, 'chip:', await chip(), '| popover:', t); await shot(name); await c.ev(`document.querySelector('[popover]:popover-open')?.hidePopover(); return 1`); };
// A real turn needs a live agent process: for the mixed picture the page shows the first runner at work (the board answer is rewritten in the page only).
const patch = await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `const f = window.fetch; window.fetch = async (...a) => { const r = await f(...a); if (!String(a[0]).includes('orch/board')) return r; const j = await r.clone().json().catch(() => null); if (!j?.runners) return r; j.runners[0].status = 'working'; return new Response(JSON.stringify(j), { status: r.status, headers: r.headers }); };` });
await open(); await pop('mixed');
await c.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: patch.identifier });
// The working runner finishes its turn: only resting runners are left.
appendFileSync(events(RA), JSON.stringify({ kind: 'result', status: 'success', text: 'done', sessionId: 'seed', costUsd: 0.2, usage: { input: 10, output: 5, cacheRead: 0, cacheCreate: 0 }, contextWindow: null, durationMs: 5, turns: 1, auth: 'login', seq: 99, at: now + 5 }) + '\n');
restart(); await until(async () => { const b = await call('orch/board', { id: orchId }); return b.runners?.every(r => r.status !== 'working') ? b : null; }, 60000);
await open(); await pop('resting');
process.exit(0);
