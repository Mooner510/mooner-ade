// A decision card holds what decides it (rich.js cardGap, inbox.js, ledger.js waitGap): the same decision as a real earlier card wrote it (the grounds as prose,
// the picture only "in the report", "(권장)" in the words) and as a card is written now (summary, numbers, the picture inside, the recommended flag), side by side.
// The ledger is written into the orchestrator's folder and the session's server restarted to read it (the shared session has no agent that can write one).
// It leaves the session as it found it. Usage: VERIFY_TAB=<name> TOPIC_PNG=<a png> [CARD_SHOTS=<folder>] node scripts/verify/t-orchestration-card-info.mjs
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json();`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
const SHOTS = process.env.CARD_SHOTS ?? '';
const shot = async name => { await sleep(500); if (SHOTS) { const r = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); } else await c.shot(name); };

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
const before = await call('app/state');
const name = `카드 ${Date.now().toString(36)}`, made = [], id = () => randomUUID();
const [T1, T2, REP, ASK1, ASK2] = Array.from({ length: 5 }, id), FOLDER = join(dirname(e.repo), `cards-${Date.now().toString(36)}`), PNG = process.env.TOPIC_PNG;
let project = null;
try {
  await sleep(800); await expand();
  mkdirSync(FOLDER);
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  project = await call('project/open', { path: FOLDER });
  if (!project.id) throw new Error(`project/open: ${JSON.stringify(project)}`);
  const now = Date.now(), H = 3600_000, dir = join(e.data, 'orchestration', 'o', orch.id), reportsDir = join(dir, 'reports');
  mkdirSync(join(reportsDir, REP, 'assets'), { recursive: true });
  copyFileSync(PNG, join(reportsDir, REP, 'assets', 'aaaaaaaaaaaa.png'));
  const blocks = [{ type: 'text', text: '입력창 화면 수정을 실제 앱에서 확인했습니다.' }, { type: 'media', kind: 'image', asset: 'aaaaaaaaaaaa.png', name: 'screen.png', alt: '수정 뒤 입력창' }];
  writeFileSync(join(reportsDir, REP, 'report.json'), JSON.stringify({ id: REP, orchId: orch.id, taskId: T2, title: '입력창 화면 확인', by: { kind: 'orchestrator' }, createdAt: now - H, updatedAt: now - H, blocks }));
  const task = (tid, title, more = {}) => ({ id: tid, title, status: 'done', steps: [], runnerIds: [], reportIds: [], createdAt: now - 5 * H, updatedAt: now - H, closedAt: now - H, ...more });
  const TEXT = '입력창 가림 수정(PR #497)을 master에 병합할까요?';
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ rev: 0,
    reports: [{ id: REP, taskId: T2, title: '입력창 화면 확인', by: { kind: 'orchestrator' }, createdAt: now - H, updatedAt: now - H, blocks: 2 }],
    // 이전: how the real cards of this PC were written.
    asks: [{ id: ASK1, kind: 'question', by: 'orchestrator', about: T1, question: TEXT, state: 'open', at: now - 60_000,
      detail: '입력창을 가리던 프리셋 칩을 고쳤습니다. 실제 앱에서 확인했고 원격 화면은 확인하지 못했습니다. 전·후 화면은 보고서에 있습니다.',
      options: [{ label: '병합', description: 'master에 병합합니다 (권장)' }, { label: '보류', description: 'PR만 열어 둡니다' }] },
    // 지금: with its grounds in the card.
    { id: ASK2, kind: 'question', by: 'orchestrator', about: T2, question: TEXT, state: 'open', at: now - 30_000,
      summary: '화면은 확인했고 원격 기기 화면만 못 봤어요',
      detail: '입력창을 가리던 프리셋 칩을 고쳤습니다. 원격 기기 화면은 확인하지 못했습니다. 병합해도 새 빌드를 내야 이 PC에 적용됩니다.',
      facts: [{ label: '화면 확인', value: '통과', tone: 'ok' }, { label: '원격 화면', value: '못 봄', tone: 'warn' }],
      evidence: { report: REP, blocks: [2] },
      options: [{ label: '병합', description: 'master에 병합합니다', recommended: true }, { label: '보류', description: 'PR만 열어 둡니다' }] }],
    tasks: [task(T1, '칩 가림 수정 (이전 방식의 카드)', { topicId: 'before', reportIds: [REP] }), task(T2, '칩 가림 수정 (지금 방식의 카드)', { topicId: 'now', reportIds: [REP] })],
    runners: [] }));
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart', ...(process.env.VERIFY_OUT ? [basename(process.env.VERIFY_OUT)] : [])], { stdio: 'ignore' });
  const seeded = await until(async () => { const board = await call('orch/board', { id: orch.id }); return board.tasks?.length === 2 ? board : null; }, 60000);
  check('S1 the server reads the ledger back: two tasks, one report', seeded && [seeded.tasks.length, seeded.reports.length], [2, 1]);
  await c.ev(`localStorage.setItem('ade.orch.seen.${orch.id}', JSON.stringify({ base: ${now}, at: {} })); location.reload(); return 1`).catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 10000);
  await waitFor(`[...document.querySelectorAll('.orch-list .folder-head')].some(el => el.textContent.includes(${JSON.stringify(name)}))`, 20000);
  await c.ev(`const head = [...document.querySelectorAll('.orch-list .folder-head')].find(el => el.textContent.includes(${JSON.stringify(name)})); head?.click(); return !!head`); await sleep(800);
  if (!await has('.orch:not([hidden]) .tp-board')) await c.ev(`const head = [...document.querySelectorAll('.orch-list .folder-head')].find(el => el.textContent.includes(${JSON.stringify(name)})); head?.click(); return 1`);
  const O = '.orch:not([hidden])', card = title => `${O} .tp-blk[aria-label="${title}"]`;
  const OLD = '칩 가림 수정 (이전 방식의 카드)', NEW = '칩 가림 수정 (지금 방식의 카드)';
  check('C1 both decisions sit inside their own work\'s card', await waitFor(`document.querySelector('${card(OLD)}') && document.querySelector('${card(NEW)}')`, 15000), true);
  // One card is open at a time: open the old one, look, then the new one.
  const open = title => c.ev(`const q = document.querySelector('${card(title)} .tp-qcard[data-t=ask]'); if (q) return true; const line = document.querySelector('${card(title)} .tp-line'); line?.click(); return !!line`).then(() => waitFor(`document.querySelector('${card(title)} .tp-qcard[data-t=ask]')`, 5000));
  const parts = title => c.ev(`const q = document.querySelector('${card(title)} .tp-qcard[data-t=ask]'); if (!q) return null; return { summary: !!q.querySelector('.tp-dec-sum'), tiles: q.querySelectorAll('.tp-tile').length, evidence: !!q.querySelector('.tp-evidence'), tagged: /\(권장\)/.test(q.textContent) }`);
  check('C2a the old decision opens as a card', await open(OLD), true);
  const was = await parts(OLD);
  check('C2 before: no summary, no numbers, no picture, "(권장)" typed into a description', was && [was.summary, was.tiles, was.evidence, was.tagged], [false, 0, false, true]);
  await c.ev(`document.querySelector('${card(OLD)}')?.scrollIntoView({ block: 'start' }); return 1`); await shot('card-before');
  check('C3a the new decision opens as a card', await open(NEW), true);
  await waitFor(`document.querySelector('${card(NEW)} .tp-evidence img, ${card(NEW)} .tp-evidence canvas')`, 8000); await sleep(500);
  const now2 = await parts(NEW);
  check('C3 now: the one-line summary, the numbers and the picture are on the card', now2 && [now2.summary, now2.tiles, now2.evidence], [true, 2, true]);
  await c.ev(`document.querySelector('${card(NEW)}')?.scrollIntoView({ block: 'start' }); return 1`); await shot('card-after');
} finally {
  await c.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  for (const orchId of made) await c.ev(`localStorage.removeItem('ade.orch.seen.${orchId}'); return 1`).catch(() => {});
  for (const orchId of made) await call('orch/delete', { id: orchId }).catch(() => {});
  if (project?.id) {
    await call('project/close', { projectId: project.id, force: true }).catch(() => {});
    await call('recent/remove', { root: project.root }).catch(() => {});
    rmSync(join(e.data, project.id), { recursive: true, force: true });
  }
  rmSync(FOLDER, { recursive: true, force: true });
  if ((before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  await sleep(1000);
  const now = await call('app/state').catch(() => ({}));
  if (now.settings && (JSON.stringify(now.settings.orchestration) !== JSON.stringify(before.settings?.orchestration) || now.settings.appMode !== before.settings?.appMode)) {
    const settings = { ...now.settings, appMode: before.settings?.appMode ?? 'ade' };
    for (const key of ['orchestration', 'orchestrationLayout', 'orchestrationChatWidth']) { if (before.settings?.[key] === undefined) delete settings[key]; else settings[key] = before.settings[key]; }
    await call('app/state', { state: { openProjects: before.openProjects, activeProjectId: before.activeProjectId, settings } });
    await c.ev('location.reload(); return 1').catch(() => {});
  }
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
