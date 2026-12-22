// Spending rules and the queue in the orchestration mode (docs/ORCHESTRATOR.md, "사용량과 크레딧", "예약"): the rule that holds right now at the top
// of the task column, the jobs that wait under the tasks, and the user cancelling one or trying to run one that a rule still holds back.
// The shared session has no built-in plugins, so no agent can call queue_add in it: the jobs and the stop are written into the session's data as
// the server keeps them, and its server is restarted to read them. The stop is a rule the session's sample usage really reaches (the sample 5-hour
// window stands at 23%), so the server's own look keeps it.
// It leaves the session as it found it: its orchestrator (with its jobs) and its folder are removed, the mode and the settings are put back.
// Usage: VERIFY_TAB=<name> node scripts/verify/t-orchestration-queue.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, env } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1')), e = env();
// A covered Chrome window takes no pointer input after a reload; this makes the page count as shown without bringing the window to the front.
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const has = selector => c.ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const until = async (read, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => null); if (value) return value; await sleep(200); } return null; };
const clickIn = async (selector, words) => {
  const at = await c.ev(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && ${words ? `(e.textContent.includes(${JSON.stringify(words)}) || (e.getAttribute('aria-label') ?? '').includes(${JSON.stringify(words)}))` : 'true'}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (!at) return false; await c.click(...at); await sleep(400); return true;
};
const expand = async () => { if (await has('.shell.compact')) { await c.clickSel('.projects-head button', '펼치기'); await waitFor(`document.querySelector('.mode-switch [role=tab]')`, 5000); } };
// The words of an element without its icons (an icon's name is text too).
const WORDS = `const words = el => { if (!el) return null; const copy = el.cloneNode(true); copy.querySelectorAll('.icon').forEach(icon => icon.remove()); return copy.textContent.trim(); };`;

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const before = await call('app/state');
const stamp = Date.now().toString(36), name = `예약 ${stamp}`, made = [];
const BASE = realpathSync(dirname(e.repo)), FOLDER = join(BASE, `queue-${stamp}`);
const T1 = randomUUID(), R1 = randomUUID(), J1 = randomUUID(), J2 = randomUUID(), J3 = randomUUID(), now = Date.now(), HOUR = 3_600_000;
const two = value => String(value).padStart(2, '0');
// The time as the list writes it: 14:30 today, otherwise 12월 3일 14:30.
const clock = at => { const date = new Date(at), time = `${two(date.getHours())}:${two(date.getMinutes())}`; return date.toDateString() === new Date().toDateString() ? time : `${date.getMonth() + 1}월 ${date.getDate()}일 ${time}`; };
const queueFile = join(e.data, 'orchestration', 'queue.json');
const SECTION = `document.querySelector('.orch:not([hidden]) .orch-tasks .orch-queue')`, JOBS = `[...document.querySelectorAll('.orch:not([hidden]) .orch-tasks .orch-job')]`;
try {
  await sleep(800); await expand();
  // Everything below leans on the session's sample usage (scripts/verify/usage.mjs): with real numbers the rule might not hold, and a click on
  // "지금 실행" would then really send work to an agent. Not run in such a session.
  const sample = await call('usage/status', { provider: 'claude' });
  if (sample.note !== '테스트 세션의 예시 사용량입니다.' || sample.windows?.find(item => item.key === 'session')?.percent !== 23) throw new Error('this session reads real usage: the driver is for the shared session with sample usage only');
  mkdirSync(FOLDER, { recursive: true });
  const orch = await call('orch/create', { title: name, access: 'manual', projects: [FOLDER] });
  if (!orch.id) throw new Error(`orch/create: ${JSON.stringify(orch)}`);
  made.push(orch.id);
  // The rule the sample usage reaches (5-hour window at 23%): the server's own look keeps the stop that is written below.
  const set = await call('orch/config/set', { id: orch.id, config: { limit: { usage: { window: 'session', percent: 20 } } } });
  check('S1 a spending rule is one of the orchestrator\'s own settings', set.config?.limit, { usage: { window: 'session', percent: 20 } });
  check('S2 a rule that is no rule saves nothing', (await call('orch/config/set', { id: orch.id, config: { limit: { usage: { window: 'monthly', percent: 20 } } } })).error?.code ?? 'saved', 'INVALID_INPUT');
  // ---- a resting runner on a task, the stop, three jobs: as the server keeps them ----
  const folder = join(e.data, 'orchestration', 'o', orch.id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'ledger.json'), JSON.stringify({ rev: 0, reports: [], asks: [],
    runners: [{ id: R1, orchId: orch.id, chatId: R1, projectId: 'seed-project', root: FOLDER, cwd: FOLDER, agent: 'claude', model: 'haiku', effort: 'low', account: 'cli', title: '정리 담당', task: '맡은 일', state: 'parked', startedAt: now, turns: 1, costUsd: 0 }],
    tasks: [{ id: T1, title: '테스트 정리', status: 'waiting', steps: [{ text: '한도 초기화 대기', state: 'doing' }], runnerIds: [R1], reportIds: [], createdAt: now, updatedAt: now }],
    limit: { base: {}, stops: [{ id: 'group:claude:cli', scope: 'claude:cli', rule: 'session window usage 20%', label: '5시간 사용량 20%', at: now, resetsAt: now + 3 * HOUR }] } }));
  const kept = existsSync(queueFile) ? JSON.parse(readFileSync(queueFile, 'utf8')) : [];
  const job = (id, dueAt, action, note, more = {}) => ({ id, orchId: orch.id, dueAt, action, note, status: 'waiting', createdAt: now, tries: 0, ...more });
  writeFileSync(queueFile, JSON.stringify([...kept,
    job(J2, now + 3 * HOUR, { tool: 'runner_send', args: { runner: R1, message: '이어서 정리해 주세요' } }, '정리 이어 하기', { cond: { agent: 'claude', account: 'cli', window: 'session' } }),
    job(J1, now + 2 * HOUR, { tool: 'runner_start', args: { project: FOLDER, task: '테스트 전체 실행' } }, '테스트 전체 실행'),
    job(J3, now - 2 * HOUR, { tool: 'runner_send', args: { runner: R1, message: '배포 확인' } }, '배포 확인', { status: 'failed', ranAt: now - HOUR, error: 'That runner was retired. Start a new one.' })]));
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'session.mjs'), 'restart'], { stdio: 'ignore' });
  const seeded = await until(async () => { const board = await call('orch/board', { id: orch.id }); return board.queue?.length === 3 ? board : null; }, 60000);
  check('S3 the board carries what waits (soonest first), what failed, and the rule that holds', [seeded?.queue.map(item => [item.id, item.status, item.tool]), seeded?.stops.map(item => [item.scope, item.label, item.agent, typeof item.name])],
    [[[J1, 'waiting', 'runner_start'], [J2, 'waiting', 'runner_send'], [J3, 'failed', 'runner_send']], [['claude:cli', '5시간 사용량 20%', 'claude', 'string']]]);

  await c.ev('location.reload(); return 1').catch(() => {});
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000); await sleep(800); await expand();
  // The restarted server makes the page load once more by itself: the switch is pressed until the screen is really there.
  for (let i = 0; i < 5 && !await has('.orch:not([hidden])').catch(() => false); i++) { await c.waitFor(`!!document.querySelector('.mode-switch [role=tab]')`, 30000); await expand(); await c.clickSel('.mode-switch [role=tab]', '오케스트레이션').catch(() => {}); await waitFor(`document.querySelector('.orch:not([hidden])')`, 4000); }
  await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body') || [...document.querySelectorAll('.orch-card h2')].some(e => e.textContent === '오케스트레이션 시작하기')`, 10000);
  if (!await has('.orch:not([hidden]) .orch-body')) { // with none of its own yet the mode shows its first page: started from there as it stands
    await waitFor(`document.querySelector('.orch-card .primary') && !document.querySelector('.orch-card .primary').disabled`, 10000); await sleep(300);
    await c.clickSel('.orch-card .primary'); await waitFor(`document.querySelector('.orch:not([hidden]) .orch-body')`, 8000);
  }
  await c.clickSel('.orch-list .folder-head', name);

  // ---- the rule that holds ----
  check('L1 the rule that holds is the first thing in the task column: what, on which account, until when', await waitFor(`document.querySelector('.orch:not([hidden]) .orch-tasks .orch-stops li')`, 15000) && await c.ev(`${WORDS} const list = document.querySelector('.orch:not([hidden]) .orch-tasks-scroll'), row = list.querySelector('.orch-stops li'); return [list.firstElementChild.className, list.querySelector('.orch-stops h3').textContent, row.querySelector(':scope > span:not(.icon)').textContent, words(row.querySelector('em')).length > 0, row.querySelector('small').textContent]`),
    ['orch-stops', '사용 제한', '5시간 사용량 20%', true, clock(seeded?.stops[0].resetsAt)]);
  if (!results.at(-1)) { await c.shot('orchestration-queue-fail'); console.log('screen', await c.ev(`return document.querySelector('.orch')?.innerText.slice(0, 600)`)); throw new Error('the task column is not shown'); }

  // ---- the jobs ----
  const rows = () => c.ev(`return ${JOBS}.map(e => [e.dataset.status, e.querySelector('.orch-job-text b').textContent, e.querySelector('.orch-job-text small').firstChild.textContent, e.querySelector('.orch-job-text small i').textContent, [...e.querySelectorAll('.icon-btn')].map(b => b.getAttribute('aria-label'))])`);
  check('Q1 the jobs wait under the tasks: what, when or for which reset, and where', [await c.ev(`${WORDS} return [words(${SECTION}?.querySelector('h3')), ${SECTION}?.previousElementSibling?.className]`), await rows()],
    [['예약2', 'orch-task-list'], [['waiting', '테스트 전체 실행', clock(now + 2 * HOUR), basename(FOLDER), ['지금 실행', '예약 취소']], ['waiting', '정리 이어 하기', `5시간 한도 초기화 후 ${clock(now + 3 * HOUR)}`, '정리 담당', ['지금 실행', '예약 취소']], ['failed', '배포 확인', `${clock(now - HOUR)} 실행 실패`, '정리 담당', ['다시 실행']]]]);
  check('Q2 why a job failed is on hover, not in the row', await c.ev(`return ${JOBS}[2].title`), 'That runner was retired. Start a new one.');
  check('Q3 the two buttons say what they do', await c.ev(`return ${JOBS}[0] ? [...${JOBS}[0].querySelectorAll('.icon-btn')].map(b => b.dataset.tip) : null`), ['지금 실행', '예약 취소']);
  await c.shot('orchestration-queue');

  // Run now while the rule holds: refused with the reason, and the job keeps waiting. (Nothing is sent to any agent.)
  const press = async (index, label) => { const at = await c.ev(`const el = ${JOBS}[${index}]?.querySelector('.icon-btn[aria-label="${label}"]'); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`); if (!at) return false; await c.click(...at); await sleep(400); return true; };
  await press(1, '지금 실행');
  check('Q4 a job a spending rule holds back is not run by a click either: the reason is said and it keeps waiting', await waitFor(`[...document.querySelectorAll('.error-toast')].some(e => e.textContent.includes('사용 제한에 걸려 있어 지금 실행할 수 없습니다'))`, 8000) && (await call('orch/board', { id: orch.id })).queue.map(item => [item.id, item.status]), [[J1, 'waiting'], [J2, 'waiting'], [J3, 'failed']]);
  await c.shot('orchestration-queue-refused');

  // Cancel: gone from the list, and the file keeps it as cancelled.
  await press(0, '예약 취소');
  check('Q5 the user cancels a job', await waitFor(`${JOBS}.length === 2 && ${JOBS}[0].textContent.includes('정리 이어 하기')`, 8000) && (await call('orch/board', { id: orch.id })).queue.map(item => item.id), [J2, J3]);
  check('Q6 kept as cancelled in the session\'s data', JSON.parse(readFileSync(queueFile, 'utf8')).filter(item => item.orchId === orch.id).map(item => [item.id, item.status]).sort(), [[J1, 'cancelled'], [J2, 'waiting'], [J3, 'failed']].sort());
  check('Q7 the count follows', await c.ev(`${WORDS} return words(${SECTION}?.querySelector('h3'))`), '예약1');
  check('Q8 a job that is not there is not found', (await call('orch/queue/cancel', { id: orch.id, job: 'nothing-here' })).error?.code, 'NOT_FOUND');

  // The rule is taken away: the stop ends with the server's next look (every minute while one holds).
  await call('orch/config/set', { id: orch.id, config: { limit: null } });
  check('L2 without the rule the stop ends by itself and the row goes', await until(async () => (await call('orch/board', { id: orch.id })).stops.length === 0 || null, 80000) && await waitFor(`!document.querySelector('.orch:not([hidden]) .orch-tasks .orch-stops')`, 8000));
} finally {
  // Leave the shared session as it was: nothing of this run (the orchestrator takes its jobs along), its folder, the mode and the settings of before.
  for (const id of made) await call('orch/delete', { id }).catch(() => {});
  rmSync(FOLDER, { recursive: true, force: true });
  if ((before.settings?.appMode ?? 'ade') === 'ade' && await has('.mode-switch [role=tab]').catch(() => false)) await c.clickSel('.mode-switch [role=tab]', 'ADE').catch(() => {});
  await sleep(1500);
  const after = await call('app/state').catch(() => ({}));
  if (after.settings && (JSON.stringify(after.settings.orchestration) !== JSON.stringify(before.settings?.orchestration) || after.settings.appMode !== (before.settings?.appMode ?? 'ade'))) {
    const settings = { ...after.settings, appMode: before.settings?.appMode ?? 'ade' };
    if (before.settings?.orchestration === undefined) delete settings.orchestration; else settings.orchestration = before.settings.orchestration;
    await call('app/state', { state: { openProjects: after.openProjects, activeProjectId: after.activeProjectId, settings } });
    await c.ev('location.reload(); return 1').catch(() => {});
  }
  if (c.problems.length) console.log('page problems', c.problems.slice(0, 6));
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed ? 1 : 0);
