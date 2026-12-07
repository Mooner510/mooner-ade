// The density of a task on the dashboard (Dashboard.tsx, orchestration.css): a task with steps and runners is seeded as in t-orchestration-board.mjs,
// the dashboard is photographed and the heights of the tile, the gap before its message and the width of the token stats are printed.
// Usage: VERIFY_OUT=tmp/ade-<session> node scripts/verify/t-orchestration-density.mjs <shot-name> [--width <px>]
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env(), shot = process.argv[2] ?? 'density', wi = process.argv.indexOf('--width'), width = wi > 0 ? Number(process.argv[wi + 1]) : 0;
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const has = s => c.ev(`return !!document.querySelector(${JSON.stringify(s)})`);
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name = `밀도 ${Date.now().toString(36)}`, FOLDER = join(e.temp, `density-${Date.now().toString(36)}`), now = Date.now(), T1 = randomUUID(), R1 = randomUUID(), R2 = randomUUID();
let orchId = '';
try {
  mkdirSync(FOLDER);
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] }); orchId = orch.id;
  const project = await call('project/open', { path: FOLDER });
  for (const [id, title] of [[R1, '로그인 정렬 러너'], [R2, '문서 러너']]) { await call('chat/open', { projectId: project.id, id, agent: 'claude' }); await call('chat/rename', { projectId: project.id, id, title }); }
  const runner = (id, title, more = {}) => ({ id, orchId, chatId: id, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium', account: '', title, task: '맡은 일', state: 'live', startedAt: now, turns: 0, costUsd: 0, taskId: T1, ...more });
  const ledger = join(e.data, 'orchestration', 'o', orchId, 'ledger.json'); mkdirSync(dirname(ledger), { recursive: true });
  writeFileSync(ledger, JSON.stringify({ rev: 0, asks: [], reports: [], tasks: [{ id: T1, title: '로그인 버튼 정렬', status: 'active', steps: [{ text: '목차 만들기', state: 'doing' }, { text: '오탈자 고치기', state: 'todo' }, { text: '링크 확인', state: 'todo' }], runnerIds: [R1, R2], reportIds: [], createdAt: now, updatedAt: now }],
    runners: [runner(R1, '로그인 정렬 러너', { turns: 3, costUsd: 0.42, tokens: { input: 12400, output: 3100, cacheRead: 480000, cacheCreate: 36000 }, compactWindow: 388000 }), runner(R2, '문서 러너')] }));
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  for (let i = 0; i < 40; i++) { const b = await call('orch/board', { id: orchId }).catch(() => null); if (b?.runners?.length === 2) break; await sleep(1000); }
  await c.ev(`location.reload(); return 1`).catch(() => {}); await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800);
  for (let i = 0; i < 5 && !await has('.orch:not([hidden]) .orch-dash'); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await sleep(1500);
    if (await has('.orch-card .primary')) { await c.waitFor(`!document.querySelector('.orch-card .primary').disabled`, 8000); await c.clickSel('.orch-card .primary'); await sleep(1500); } }
  await c.clickSel('.orch-list .folder-head', name); for (let i = 0; i < 40 && !await has('.orch-tile'); i++) { if (i % 8 === 7) await c.clickSel('.orch-list .folder-head', name).catch(() => {}); await sleep(1000); } await sleep(1500); console.log('tiles', await c.ev(`return document.querySelectorAll('.orch-tile').length`));
  if (width) { await c.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(600); }
  await sleep(1200);
  console.log(JSON.stringify(await c.ev(`const r = s => document.querySelector(s)?.getBoundingClientRect(); const tile = r('.orch-tile'), line = r('.orch-tile-line'), where = r('.orch-tile-where'), tok = r('.orch-tile-tokens'), foot = r('.orch-tile-foot'), steps = r('.orch-group-steps-box');
    const spans = [...document.querySelectorAll('.orch-tile-tokens > span')].map(s => Math.round(s.getBoundingClientRect().width));
    return { tileH: Math.round(tile.height), tileW: Math.round(tile.width), lineH: Math.round(line.height), lineToWhere: Math.round(line.top - where.bottom), tokToLine: Math.round(tok.top - line.bottom), footToTok: Math.round(foot.top - tok.bottom), tokW: Math.round(tok.width), tokenCells: spans, stepsH: Math.round(steps.height) }`)));
  await c.shot(shot);
} finally { if (orchId) await call('orch/delete', { id: orchId }).catch(() => {}); if (width) await c.send('Emulation.clearDeviceMetricsOverride').catch(() => {}); }
process.exit(0);
