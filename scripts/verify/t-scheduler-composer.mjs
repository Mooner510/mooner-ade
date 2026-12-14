// The report is the one place a run is answered or asked for more (docs/SCHEDULER.md "보고서"): its dock has the chat's own composer (mode and Effort pickers, no model picker),
// and nowhere else in the scheduler takes an answer or a request. An AI chat run in a Command's records, and an inbox row, open the report; back goes where it was opened from.
// One request at a time: sent, the composer folds to its one line and waits (no steering, no queue) until the run ends. The fake `claude` answers a request that says "slow"
// after a few seconds. Runs are seeded into the session's data folder.
// Usage: VERIFY_TAB=<name> VERIFY_DATA=<session>/data node scripts/verify/t-scheduler-composer.mjs
import fs from 'node:fs';
import path from 'node:path';
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
// The tab runs in the background: the page is made to believe it has focus (no window is raised), so focus and blur reach the composer as they do for a person.
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true });
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const press = (selector, label) => c.ev(`const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => ${JSON.stringify(label ?? '')} === '' || e.textContent.includes(${JSON.stringify(label ?? '')})); if (!e) throw new Error('no ${selector} ' + ${JSON.stringify(label ?? '')}); e.click(); return true`);
const type = text => c.ev(`const ta = document.querySelector('.sched-report-dock textarea'); ta.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(text)}); ta.dispatchEvent(new Event('input', { bubbles: true })); return true`);
const lab = "(e => e.textContent.trim().replace(/^[a-z_]+(?=[가-힣])/, ''))";
const dock = expr => c.ev(`const d = document.querySelector('.sched-report-dock .chat-composer'); return ${expr}`);
// Where an answer or a request could be sent from, outside the report.
const OUTSIDE = `document.querySelectorAll('.sched-view:not([hidden]) .sched-decide, .sched-view:not([hidden]) .sched-inbox-quick, .sched-view:not([hidden]) .chat-composer').length`;

const stamp = Date.now().toString(36), id = `verify-composer-${stamp}`, askId = `verify-composer-ask-${stamp}`, name = `검증 이어서 ${stamp}`, askName = `검증 질문 ${stamp}`, dir = path.join(process.env.VERIFY_DATA, 'scheduler', 'runs');
const project = (await call('app/state'))?.openProjects?.[0];
if (!project) throw new Error('open a project in the session first');
const repo = project.root, at = Date.now() - 3600_000;
const run = (commandId, n, extra) => ({ id: `${commandId}-r${n}`, commandId, kind: 'chat', trigger: 'schedule', status: 'done', chat: { projectId: project.id, chatId: `chat-${commandId}-${n}`, root: repo }, startedAt: at + n * 600_000, endedAt: at + n * 600_000 + 60_000, ...extra });
// One run whose question was answered by an option (nothing asks any more), and one that still asks.
const seed = (commandId, runs, answer) => { fs.mkdirSync(path.join(dir, commandId), { recursive: true }); fs.writeFileSync(path.join(dir, `${commandId}.jsonl`), runs.map(item => `${JSON.stringify(item)}\n`).join('')); for (const item of runs) fs.writeFileSync(path.join(dir, commandId, `${item.id}.log`), answer); };
seed(id, [run(id, 1, { result: { outcome: 'attention', title: '별빛 5개로 갱신', summary: '약간 별빛을 늘렸습니다.', ask: '이대로 사용할까요?', options: [{ label: '이대로 사용', reply: '이대로 사용해 주세요.' }] }, decided: { at: at + 700_000, option: 0, label: '이대로 사용' } })], '별빛을 5개로 늘렸습니다.\n');
seed(askId, [run(askId, 1, { result: { outcome: 'attention', title: '회신 초안 준비됨', summary: '초안을 써 두었습니다.', ask: '이 초안으로 회신할까요?', options: [{ label: '이대로 회신', reply: '그대로 보내 주세요.', recommended: true }, { label: '보류', dismiss: true }] } })], '초안을 썼습니다.\n');
for (const [commandId, label] of [[id, name], [askId, askName]]) {
  const made = await call('sched/command/upsert', { command: { id: commandId, kind: 'chat', name: label, scope: { type: 'global' }, chat: { agent: 'claude', mode: 'auto', effort: 'high', prompt: 'draft', folder: repo } } });
  if (!made?.command) throw new Error(JSON.stringify(made));
}
const appMode = (await call('settings/get'))?.settings?.appMode ?? 'ade';
try {
  await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
  await press('.mode-switch [role=tab][aria-label="스케줄러"]');
  await waitFor(`document.querySelector('.sched-view:not([hidden])')`);
  if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await press('.projects-head button', '펼치기'); await sleep(300); }
  await c.ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '알겠어요')?.click(); return true`);
  // The first screen: the question waits in the inbox, and the row is a way to the report, not a place to answer.
  await press('.sched-list-row', '모든 Command');
  check('N1 an inbox row carries no answer button: it opens the report', await waitFor(`document.querySelectorAll('.sched-inbox-row').length >= 1`) && await c.ev(`return document.querySelectorAll('.sched-inbox-quick, .sched-inbox .set-btn').length`) === 0);
  // A Command's records: an AI chat run opens its report at a press, and nothing on the page takes an answer.
  await waitFor(`[...document.querySelectorAll('.sched-list-name')].some(e => e.textContent === ${JSON.stringify(name)})`);
  await c.ev(`[...document.querySelectorAll('.sched-list-row')].find(e => e.title.startsWith(${JSON.stringify(name)}))?.click(); return true`);
  await waitFor(`[...document.querySelectorAll('[role=tab]')].some(e => e.textContent.trim() === '기록')`);
  await press('[role=tab]', '기록');
  await waitFor(`document.querySelectorAll('.sched-runs li').length === 1`);
  check('N2 the Command page has no composer and no answer card', await c.ev(`return ${OUTSIDE}`), 0);
  await press('.sched-runs li button');
  check('N3 pressing an AI chat run in the records opens its report, with the composer docked', await waitFor(`document.querySelector('.sched-report-title h2')?.textContent === '별빛 5개로 갱신' && document.querySelector('.sched-report-dock .chat-composer textarea')`));
  check('N4 it is the chat\'s own composer: mode and Effort pickers, a model note that is no picker, the send button, attach',
    await dock(`[!!d.querySelector('.chat-mode'), !!d.querySelector('.chat-effort'), !d.querySelector('.chat-model'), /Claude Code/.test(d.querySelector('.sched-decide-who').textContent), !!d.querySelector('.chat-send'), !!d.querySelector('.chat-attach')]`), [true, true, true, true, true, true]);
  check('N5 the pickers start from the Command (Auto mode, high Effort) and list the chat\'s own choices', await dock(`[${lab}(d.querySelector('.chat-mode summary .dd-label')), ${lab}(d.querySelector('.chat-effort summary .dd-label')), d.querySelectorAll('.chat-effort [role=option]').length >= 5, d.querySelectorAll('.chat-mode [role=option]').length >= 3]`), ['자동', '높음', true, true]);
  // The report focuses the field when it opens (so it is open); leaving it empty folds it to one line, and focusing opens it again.
  check('N6 empty and unfocused it is folded to its one line, and opens when the field is focused', await c.ev(`document.activeElement?.blur(); return true`) && await waitFor(`document.querySelector('.sched-report-dock .chat-composer')?.hasAttribute('data-compact')`)
    && await c.ev(`document.querySelector('.sched-report-dock textarea').focus(); await new Promise(done => setTimeout(done, 200)); return !document.querySelector('.sched-report-dock .chat-composer').hasAttribute('data-compact')`));
  await c.shot('sched-composer-idle');
  // Pick another Effort and mode, then ask: the request goes on in the same chat with those picks.
  await c.ev(`const d = document.querySelector('.sched-report-dock .chat-composer'); d.querySelector('.chat-effort summary').click(); await new Promise(done => setTimeout(done, 200)); [...d.querySelectorAll('.chat-effort [role=option]')].find(b => b.textContent.includes('최대'))?.click(); return true`);
  await c.ev(`const d = document.querySelector('.sched-report-dock .chat-composer'); d.querySelector('.chat-mode summary').click(); await new Promise(done => setTimeout(done, 200)); [...d.querySelectorAll('.chat-mode [role=option]')].find(b => b.textContent.includes('계획'))?.click(); return true`);
  check('N7 the picks show on the pickers', await dock(`[${lab}(d.querySelector('.chat-effort summary .dd-label')), ${lab}(d.querySelector('.chat-mode summary .dd-label'))]`), ['최대', '계획']);
  await type('slow: 별빛을 조금 더 늘려 주세요');
  await press('.sched-report-dock .chat-send');
  check('N8 sent: the composer folds to its one line and waits, the field is read only and the pickers are locked', await waitFor(`document.querySelector('.sched-report-dock .chat-composer')?.hasAttribute('data-compact')`)
    && await dock(`[d.querySelector('textarea').readOnly, /일하는 중/.test(d.querySelector('textarea').placeholder), d.querySelector('.chat-mode').hasAttribute('data-locked'), d.querySelector('.chat-effort').hasAttribute('data-locked'), !!d.querySelector('.chat-attach').disabled]`), [true, true, true, true, true]);
  check('N9 while it runs the send button is the stop button, and typing, Enter or Tab queues nothing', await waitFor(`document.querySelector('.sched-report-dock .chat-send.stop')`)
    && await c.ev(`const ta = document.querySelector('.sched-report-dock textarea'); ta.focus(); ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await new Promise(done => setTimeout(done, 200)); return [ta.value, document.querySelectorAll('.chat-queue').length, !!document.querySelector('.sched-report-working')]`), ['', 0, false]);
  check('N10 the request is shown as my message, and the run it started is recorded', await waitFor(`document.querySelectorAll('.sched-report-section').length === 2 && document.querySelector('.sched-report .chat-msg.user .chat-bubble')?.textContent.startsWith('slow:')`) && (await call('sched/runs', { id })).runs.length === 2);
  await c.shot('sched-composer-waiting');
  check('N11 once it ends the composer opens again with the picks kept, and the page holds what it answered', await waitFor(`!document.querySelector('.sched-report-dock .chat-send.stop') && !document.querySelector('.sched-report-dock textarea').readOnly && document.querySelector('.sched-report')?.textContent.includes('slow done')`, 30000)
    && await dock(`[${lab}(d.querySelector('.chat-effort summary .dd-label')), ${lab}(d.querySelector('.chat-mode summary .dd-label'))]`), ['최대', '계획']);
  await c.shot('sched-composer-after');
  // Back goes to the Command page it was opened from, where still nothing takes an answer.
  await press('.sched-report-head .icon-btn');
  check('N12 back returns to the Command\'s records, with nothing there to answer from', await waitFor(`document.querySelectorAll('.sched-runs li').length === 2 && !document.querySelector('.sched-report')`) && await c.ev(`return ${OUTSIDE}`) === 0);
  // The question that still asks: the inbox row opens the report, where the options and the composer are.
  await press('.sched-list-row', '모든 Command');
  await waitFor(`document.querySelectorAll('.sched-inbox-row').length >= 1`);
  await c.ev(`[...document.querySelectorAll('.sched-inbox-row')].find(e => e.textContent.includes('이 초안으로 회신할까요?'))?.querySelector('.sched-inbox-open').click(); return true`);
  check('N13 the question opens as a report, where the options and the composer are', await waitFor(`document.querySelector('.sched-report .sched-decide-options')`)
    && (await c.ev(`return [...document.querySelectorAll('.sched-report .sched-decide-options button')].map(b => b.textContent.replace('추천', '').trim())`)).join() === '이대로 회신,보류');
  await press('.sched-report-head .icon-btn');
  await waitFor(`!document.querySelector('.sched-report')`);
  await c.ev(`[...document.querySelectorAll('.sched-list-row')].find(e => e.title.startsWith(${JSON.stringify(askName)}))?.click(); return true`);
  await waitFor(`[...document.querySelectorAll('[role=tab]')].some(e => e.textContent.trim() === '기록')`);
  await press('[role=tab]', '기록');
  await waitFor(`document.querySelectorAll('.sched-runs li').length === 1`);
  check('N14 the Command page of the question: the run\'s card says to answer in the report and has no buttons of its own', await waitFor(`document.querySelector('.sched-log .sched-result .sched-link')?.textContent.includes('보고서에서 답하기')`) && await c.ev(`return ${OUTSIDE}`) === 0);
  await c.shot('sched-composer-records');
  // 받은 보고 lists every report, answered ones too; a row opens the report and back returns to the list.
  await press('.sched-list-row', '받은 보고');
  check('N15 받은 보고 lists the reports, waiting or answered, with the ones that wait first', await waitFor(`document.querySelectorAll('.sched-reports .sched-inbox-row').length >= 2`)
    && await c.ev(`const rows = [...document.querySelectorAll('.sched-reports .sched-inbox-row')].map(e => e.textContent); return [rows.some(t => t.includes(${JSON.stringify(name)})), rows.some(t => t.includes(${JSON.stringify(askName)})), !!document.querySelector('.sched-inbox:not(.sched-reports)')]`), [true, true, true]);
  await c.ev(`[...document.querySelectorAll('.sched-reports .sched-inbox-row')].find(e => e.textContent.includes(${JSON.stringify(name)})).querySelector('.sched-inbox-open').click(); return true`);
  await waitFor(`document.querySelector('.sched-report-dock .chat-composer')`);
  await press('.sched-report-head .icon-btn');
  check('N16 back from a report opened in the list returns to the list', await waitFor(`!document.querySelector('.sched-report') && document.querySelectorAll('.sched-reports .sched-inbox-row').length >= 2`));
} finally {
  await call('sched/stop', { id }).catch(() => {});
  for (const commandId of [id, askId]) { await call('sched/command/delete', { id: commandId }); fs.rmSync(path.join(dir, commandId), { recursive: true, force: true }); fs.rmSync(path.join(dir, `${commandId}.jsonl`), { force: true }); }
  await call('settings/patch', { settings: { appMode } });
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
