// The card an orchestrator's chat_adopt puts before the user ("채팅 가져오기"): the ask is written into the ledger (no agent runs here), the server restarted
// to read it, the card shown over the orchestration screen and its "가져오기" clicked: the chat becomes the orchestrator's runner.
// Usage: VERIFY_OUT=<session> node scripts/verify/t-orchestration-adopt-ask.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const jsClick = (sel, text) => c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => !${JSON.stringify(text ?? '')} || e.textContent.includes(${JSON.stringify(text ?? '')}) || e.getAttribute('aria-label') === ${JSON.stringify(text ?? '')}); if (!el) throw new Error('no element'); el.click(); return 1`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json();`);
const until = async (read, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await read().catch(() => null); if (v) return v; await sleep(300); } return null; };
// A fresh session shows the start screen: the project is opened by the API (a folder dialog would open on the Mac), the start hints are skipped.
await sleep(1500); await call('project/open', { path: e.repo }); await c.ev('location.reload(); return 1').catch(() => {}); await sleep(2500);
if (!await c.ev(`return !!document.querySelector('.mode-switch')`)) await c.clickSel('.recent-name', 'repo').catch(() => {}); // the recent project
await sleep(2000);
for (const words of ['건너뛰기', '알겠어요', '건너뛰기', '알겠어요']) { await c.clickSel('button', words).then(() => sleep(800)).catch(() => {}); }
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800);
for (const old of (await call('orch/state')).orchestrators ?? []) await call('orch/delete', { id: old.id }); // leftovers of an earlier run
const orch = await call('orch/create', { title: '가져오기 확인', access: 'manual', projects: [e.repo] });
const project = await call('project/open', { path: e.repo }), chatId = randomUUID();
await call('chat/open', { projectId: project.id, id: chatId, agent: 'claude' });
await call('chat/rename', { projectId: project.id, id: chatId, title: '로그인 버그 고치기' }).catch(() => {});
const file = join(e.data, 'orchestration', 'o', orch.id, 'ledger.json');
mkdirSync(dirname(file), { recursive: true });
let ledger = { rev: 0, tasks: [], runners: [], asks: [] };
try { ledger = { ...ledger, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch {}
ledger.asks.push({ id: randomUUID(), kind: 'chat', by: 'orchestrator', chatId, projectId: project.id, project: e.repo, title: '로그인 버그 고치기', agent: 'claude', status: 'idle', question: '끝나면 이어서 테스트를 시키려고요.', state: 'open', at: Date.now() });
writeFileSync(file, JSON.stringify(ledger));
execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
await until(async () => (await call('orch/state')).orchestrators?.find(i => i.id === orch.id)?.needs === 1);
// the restart closed the chat (it had no message yet): opened again, with a first request so it is kept
await call('project/open', { path: e.repo }); await call('chat/open', { projectId: project.id, id: chatId, agent: 'claude' });
await call('chat/send', { projectId: project.id, id: chatId, text: '로그인 버그를 고쳐 줘' }).catch(() => {});
await sleep(2500);
await c.ev('location.reload(); return 1').catch(() => {});
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800);
await jsClick('.mode-switch [role=tab]', '오케스트레이션'); await sleep(2000);
await c.shot('orchestration-adopt-mode');
if (!await c.ev(`return !!document.querySelector('.orch:not([hidden]) .orch-talk')`)) { await c.waitFor(`document.querySelector('.orch-card .primary') && !document.querySelector('.orch-card .primary').disabled`, 10000).catch(() => {}); await jsClick('.orch-card .primary').catch(() => {}); await sleep(800); }
await jsClick('.orch-list .folder-head', '가져오기 확인').catch(async error => { await c.shot('orchestration-adopt-fail'); throw error; }); await sleep(800);
await c.waitFor(`!!document.querySelector('.orch-need[data-kind=project]')`, 10000);
await c.shot('orchestration-adopt-card');
console.log('card:', await c.ev(`return document.querySelector('.orch-need[data-kind=project]').innerText`));
await jsClick('.orch-need[data-kind=project] .primary'); await sleep(1500);
const runner = await until(async () => (await call('orch/board', { id: orch.id })).runners?.find(r => r.id === chatId));
console.log('adopted runner:', JSON.stringify(runner && { id: runner.id, title: runner.title }));
await c.shot('orchestration-adopt-done');
await call('orch/delete', { id: orch.id });
process.exit(0);
