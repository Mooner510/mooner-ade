// One pass over the orchestrator screen's comfort (docs/ORCHESTRATOR.md): the runner-finished notice in the conversation (its padding, and a one-line "보고서 보기" when the task
// has a report), a task's detail with its reports first and the changed files folded, and a long message in the composer (its height is capped so the panels keep their room).
// Usage: VERIFY_OUT=tmp/ade-<session> node scripts/verify/t-orchestration-ui-pass.mjs <shot-prefix>
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env(), prefix = process.argv[2] ?? 'ui';
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const has = s => c.ev(`return !!document.querySelector(${JSON.stringify(s)})`);
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const name = `편안함 ${Date.now().toString(36)}`, FOLDER = join(e.temp, `ui-${Date.now().toString(36)}`), now = Date.now(), T1 = randomUUID(), R1 = randomUUID(), RP = randomUUID();
let orchId = '';
try {
  mkdirSync(FOLDER); git(FOLDER, 'init', '-q', '-b', 'main'); writeFileSync(join(FOLDER, 'a.txt'), '1\n'); git(FOLDER, 'add', '-A'); git(FOLDER, 'commit', '-q', '-m', 'base'); const from = git(FOLDER, 'rev-parse', 'HEAD');
  git(FOLDER, 'checkout', '-q', '-b', 'work'); writeFileSync(join(FOLDER, 'a.txt'), '1\n2\n'); writeFileSync(join(FOLDER, 'login.css'), 'gap: 8px;\n'); git(FOLDER, 'add', '-A'); git(FOLDER, 'commit', '-q', '-m', 'work'); const to = git(FOLDER, 'rev-parse', 'HEAD');
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] }); orchId = orch.id;
  const project = await call('project/open', { path: FOLDER });
  await call('chat/open', { projectId: project.id, id: R1, agent: 'claude' }); await call('chat/rename', { projectId: project.id, id: R1, title: '로그인 정렬 러너' });
  const state = await call('orch/state'), home = state.homeId, chatId = state.orchestrators.find(item => item.id === orchId).chatId;
  const folder = join(e.data, 'orchestration', 'o', orchId);
  const report = { id: RP, orchId, taskId: T1, title: '로그인 정렬 결과', by: { kind: 'orchestrator' }, createdAt: now, updatedAt: now, blocks: [{ type: 'text', text: '**간격을 8px로** 맞췄고 테스트는 모두 통과했습니다.\n\n- 변경은 `login.css` 한 파일입니다.\n- 배포 전 확인만 남았습니다.' }] };
  mkdirSync(join(folder, 'reports', RP), { recursive: true }); writeFileSync(join(folder, 'reports', RP, 'report.json'), JSON.stringify(report));
  const runner = { id: R1, orchId, chatId: R1, projectId: project.id, root: project.root, cwd: project.root, agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium', account: '', title: '로그인 정렬 러너', task: '맡은 일', state: 'live', startedAt: now, turns: 3, costUsd: 0.42, taskId: T1 };
  writeFileSync(join(folder, 'ledger.json'), JSON.stringify({ rev: 0, asks: [], reports: [{ id: RP, taskId: T1, title: report.title, by: report.by, createdAt: now, updatedAt: now, blocks: 1 }],
    tasks: [{ id: T1, title: '로그인 버튼 정렬', status: 'done', steps: [{ text: '간격 고치기', state: 'done' }], runnerIds: [R1], reportIds: [RP], summary: '간격을 맞췄습니다.', createdAt: now, updatedAt: now, closedAt: now, changes: [{ runner: R1, root: FOLDER, branch: 'work', from, to }] }], runners: [runner] }));
  // The orchestrator's conversation: a notice that the runner reported, as wake.js writes it.
  const events = join(e.data, home, 'chat', chatId, 'events.jsonl'); mkdirSync(dirname(events), { recursive: true });
  const text = `[ADE orchestration #seedtag] ADE wrote this notice, not the user.\n- runner ${R1.slice(0, 8)} "로그인 정렬 러너" reported done. Its task "로그인 버튼 정렬" is closed.\n`;
  appendFileSync(events, [{ kind: 'user', text, images: 0, previews: [], shells: 0, by: 'plugin', seq: 900, at: now }, { kind: 'user', text: '그럼 이어서 배포 준비도 해 줘', images: 0, previews: [], shells: 0, seq: 901, at: now + 1 }].map(line => JSON.stringify(line)).join('\n') + '\n');
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  for (let i = 0; i < 40; i++) { const b = await call('orch/board', { id: orchId }).catch(() => null); if (b?.reports?.length === 1) break; await sleep(1000); }
  await c.ev(`localStorage.removeItem('ade.orch.reportsRead'); location.reload(); return 1`).catch(() => {}); await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800);
  for (let i = 0; i < 5 && !await has('.orch:not([hidden]) .orch-dash'); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await sleep(1500);
    if (await has('.orch-card .primary')) { await c.waitFor(`!document.querySelector('.orch-card .primary').disabled`, 8000); await c.clickSel('.orch-card .primary'); await sleep(1500); } }
  for (let i = 0; i < 30 && !await has('.orch-closed, .orch-latest'); i++) { if (i % 8 === 7) await c.clickSel('.orch-list .folder-head', name).catch(() => {}); await sleep(1000); }
  await c.clickSel('.orch-list .folder-head', name).catch(() => {}); await sleep(1500);
  // 1) the conversation risen: the notice, its padding and the button
  await c.clickSel('.orch-talk textarea').catch(() => {}); await sleep(1200);
  console.log('notice', JSON.stringify(await c.ev(`const b = document.querySelector('.chat-bubble.bus'); if (!b) return null; const r = b.getBoundingClientRect(), s = getComputedStyle(b); return { h: Math.round(r.height), padTop: s.paddingTop, padBottom: s.paddingBottom, button: b.querySelector('.chat-notice-report')?.textContent ?? null }`)));
  await c.shot(`${prefix}-notice`);
  // 2) the button opens the task with its report first and the files folded
  if (await has('.chat-notice-report')) { await c.clickSel('.chat-notice-report'); await sleep(1500); }
  console.log('detail', JSON.stringify(await c.ev(`const d = document.querySelector('.orch-detail-scroll'); if (!d) return null; return { order: [...d.children].map(x => x.getAttribute('aria-label') || x.className.split(' ')[0]), filesListed: !!d.querySelector('.orch-change-files') }`)));
  await c.shot(`${prefix}-detail`);
  // 3) a long message in the composer
  const before = await c.ev(`const d = document.querySelector('.orch-drawer'); return { drawerH: d ? Math.round(d.getBoundingClientRect().height) : null, dock: getComputedStyle(document.querySelector('.orch-body')).getPropertyValue('--orch-dock-h') }`);
  await c.clickSel('.orch-talk textarea').catch(() => {});
  await c.send('Input.insertText', { text: Array.from({ length: 24 }, (_, i) => `긴 글의 ${i + 1}번째 줄입니다`).join('\n') }); await sleep(1200);
  const after = await c.ev(`const d = document.querySelector('.orch-drawer'), t = document.querySelector('.orch-chat:not([hidden]) textarea'); return { drawerH: d ? Math.round(d.getBoundingClientRect().height) : null, dock: getComputedStyle(document.querySelector('.orch-body')).getPropertyValue('--orch-dock-h'), textareaH: Math.round(t.getBoundingClientRect().height) }`);
  console.log('composer', JSON.stringify({ before, after }));
  await c.shot(`${prefix}-long`);
} finally { if (orchId) await call('orch/delete', { id: orchId }).catch(() => {}); }
process.exit(0);
