// The issue detail rebuilt (docs/SCHEDULER.md "이슈 상세"): the AI's result on top (summary, what is left, buttons of the moment), the blanks the
// person decides once for every draft, the files linked where they are (run outputs, the DB's work-folder rule, paths the text names), the full-page
// detail, recent activity, and a chat with the AI that made it. The result, drafts and attachments come from a workflow's `ade`
// nodes calling the scheduler's own agent tools, the same calls an AI makes. It removes what it made at the end.
// Usage: VERIFY_OUT=<session> [VERIFY_TAB=<name>] node scripts/verify/t-sched-issue-detail.mjs
import fs from 'node:fs'; import path from 'node:path';
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const ok = async (action, input) => { const answer = await call(action, input); if (answer?.error) throw new Error(`${action}: ${JSON.stringify(answer.error)}`); return answer; };
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const q = s => JSON.stringify(s);
// Visible words only: an icon's ligature name (material symbols) is not part of a label.
const words = 'e => [...e.childNodes].map(n => n.nodeType === 3 ? n.textContent : n.classList?.contains("icon") ? "" : n.textContent).join("").trim()';
const clickText = (sel, label) => c.ev(`const w = ${words}; const e = [...document.querySelectorAll(${q(sel)})].find(e => w(e).includes(${q(label)})); e?.click(); return !!e`);
const tag = Date.now().toString(36);

// Files in the session folder (inside home, no dot folder): a work folder the DB's rule finds, a page and a zip a run hands in, a file the body names.
const work = path.join(process.env.VERIFY_OUT, `issue-files-${tag}`);
fs.mkdirSync(path.join(work, `작업/1210-T-${tag}`, 'sub'), { recursive: true });
fs.writeFileSync(path.join(work, `작업/1210-T-${tag}`, 'main.html'), '<!doctype html><title>시안</title><h1 id="probe">배너 시안</h1>');
fs.writeFileSync(path.join(work, `작업/1210-T-${tag}`, 'sub', 'note.md'), '# 메모\n- 하나');
fs.writeFileSync(path.join(work, 'report.html'), '<!doctype html><title>보고</title><p id="probe">산출물 페이지</p>');
fs.writeFileSync(path.join(work, '시안.png'), Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c636060606000000005000148f1d2a90000000049454e44ae426082', 'hex'));

await c.waitFor(`!!(document.querySelector('.mode-switch') || [...document.querySelectorAll('button, [role=button]')].some(e => e.textContent.trim().startsWith('repo')))`, 60000);
if (!await c.ev(`return !!document.querySelector('.mode-switch')`)) await c.ev(`[...document.querySelectorAll('button, [role=button]')].find(e => e.textContent.trim().startsWith('repo')).click(); return 1`);
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
await sleep(1500);
await c.ev(`[...document.querySelectorAll('button')].find(e => e.textContent.trim() === '건너뛰기')?.click(); return 1`);
await sleep(500);

const key = `T-${tag}`;
const db = (await ok('sched/db/update', { id: (await ok('sched/db/create', { db: { name: `할 일 ${tag}`, template: 'mine' } })).db.id, set: { folders: [path.join(work, '작업', '*-${key}')] } })).db;
check('S0 the DB keeps its work-folder rule', db.folders, [path.join(work, '작업', '*-${key}')]);
const issue = (await ok('sched/issue/save', { db: db.id, issue: { title: 'ONEads 쿠폰 배너 회신', key, status: 'todo', body: `요청 메일 정리.\n이전 시안은 ${path.join(work, '시안.png')}에 있습니다.`, sources: [{ type: 'mail', label: '김OO 원문 메일', url: 'https://example.invalid/mail/1' }, { type: 'teams', label: '팀 채널 대화, 12.22 반영 요청과 Figma 화면 2개 언급' }] } })).issue;
const tool = (id, name, args, x) => ({ id, type: 'ade', name: id, server: 'scheduler', tool: name, args: { db: db.id, ...args }, x, y: 0 });
const draftBody = '안녕하세요.\n요청하신 쿠폰 배너는 {{빈칸:due}}까지 반영하겠습니다.\n[확인 필요: 배너 크기]\n감사합니다.';
const wf = (await ok('sched/workflow/upsert', { workflow: { name: `조치 ${tag}`, scope: { type: 'global' }, settings: { concurrent: true }, nodes: [
  { id: 'start', type: 'start', x: 0, y: 0 },
  { id: 'files', type: 'shell', name: 'files', script: `printf 'ADE_ARTIFACT: ${path.join(work, 'report.html')}\\n'`, x: 200, y: 0 },
  tool('mail', 'sched_issue_draft', { issue: '${issue.id}', channel: 'mail', title: '회신 메일', to: 'kim@example.invalid', subject: 'Re: 쿠폰 배너', body: draftBody }, 400),
  tool('teams', 'sched_issue_draft', { issue: '${issue.id}', channel: 'teams', title: '팀 공유', body: '쿠폰 배너는 {{빈칸:due}}까지 반영 예정입니다.' }, 600),
  tool('note', 'sched_issue_note', { id: '${issue.id}', text: '## 조사\n- 메일 원문 확인\n- Figma 화면 2개 변경\n\n## 남은 것\n- 일정 확정' }, 800),
  tool('result', 'sched_issue_result', { id: '${issue.id}', result: { summary: '회신 메일 초안을 만들었습니다. 반영 날짜만 정해 주세요.', todo: ['반영 날짜 정하기', '메일 읽고 보내기'], done: ['메일 원문과 Figma 확인', '회신 메일과 팀 공유 초안 작성'], actions: [{ kind: 'draft', label: '회신 메일 보기', draft: '' }, { kind: 'open', label: 'Figma 열기', url: 'https://example.invalid/figma' }, { kind: 'ask', label: '일정 다시 계산', text: 'Figma 화면 수로 일정을 다시 계산해 줘' }], blanks: [{ id: 'due', question: '12.22까지 반영할 수 있나요?', options: ['12.22', '12.29'], suggest: '12.22', why: 'Figma 변경 화면이 2개뿐입니다' }] } }, 1000),
  { id: 'end', type: 'finish', status: 'success', x: 1200, y: 0 }
], edges: ['start-files', 'files-mail', 'mail-teams', 'teams-note', 'note-result', 'result-end'].map((pair, i) => ({ id: `e${i}`, from: pair.split('-')[0], to: pair.split('-')[1] })) } })).workflow;
// a workflow linked to the DB: its button sits with the AI's buttons and takes the 추가 지시 as the run's note
const linkWf = (await ok('sched/workflow/upsert', { workflow: { name: `메모 ${tag}`, scope: { type: 'global' }, settings: { concurrent: true }, nodes: [{ id: 'start', type: 'start', x: 0, y: 0 }, { id: 'say', type: 'shell', name: 'say', script: 'printf ok', x: 200, y: 0 }, { id: 'end', type: 'finish', status: 'success', x: 400, y: 0 }], edges: [{ id: 'e1', from: 'start', to: 'say' }, { id: 'e2', from: 'say', to: 'end' }] } })).workflow;
await ok('sched/db/update', { id: db.id, set: { workflows: [{ id: linkWf.id, label: '메모 남기기' }] } });
const run = (await ok('sched/run', { id: wf.id, issue: { db: db.id, id: issue.id }, wait: 60 }));
const runEnd = await (async () => { for (let i = 0; i < 60; i++) { const list = (await ok('sched/runs', { id: wf.id })).runs ?? []; const r = list.find(item => item.id === (run.runId ?? run.run?.id)) ?? list[0]; if (r && r.status !== 'running') return r; await sleep(500); } return null; })();
check('S1 the workflow ran the agent tools to the end', runEnd?.status, 'done');
if (runEnd?.status === 'done') {
  // A draft button names a draft by id, and the id exists only once the draft is saved: link it now (the app hides a button whose draft is missing or sent).
  const made = (await ok('sched/issue/get', { db: db.id, id: issue.id })).issue;
  const mail = made.drafts.find(item => item.channel === 'mail');
  // Only an agent may leave a result (the window cannot), so a second small workflow calls the same tool with the id filled in.
  const patched = { ...made.result, actions: made.result.actions.map(action => action.kind === 'draft' ? { ...action, draft: mail.id } : action) };
  const fix = (await ok('sched/workflow/upsert', { workflow: { name: `id ${tag}`, scope: { type: 'global' }, settings: { concurrent: true }, nodes: [{ id: 'start', type: 'start', x: 0, y: 0 }, tool('again', 'sched_issue_result', { id: issue.id, result: patched }, 200), { id: 'end', type: 'finish', status: 'success', x: 400, y: 0 }], edges: [{ id: 'e0', from: 'start', to: 'again' }, { id: 'e1', from: 'again', to: 'end' }] } })).workflow;
  await ok('sched/run', { id: fix.id, issue: { db: db.id, id: issue.id }, wait: 30 });
  await ok('sched/workflow/delete', { id: fix.id });
}
if (runEnd?.status !== 'done') console.log(JSON.stringify(runEnd?.nodes ?? runEnd).slice(0, 1500));

// ---- open the issue ----
await c.ev(`dispatchEvent(new CustomEvent('ade:sched-show', { detail: ${q(`db:${db.id}:${issue.id}`)} })); return 1`);
const opened = await waitFor(`document.querySelector('.issue-detail .issue-now')`, 15000);
if (!opened) { await clickText('.mode-switch button', '스케줄러'); await sleep(800); await clickText('button, a, [role=button]', `할 일 ${tag}`); await sleep(800); await clickText('.issue-row, [role=row], li, button', 'ONEads 쿠폰 배너 회신'); }
check('N0 the detail opens on the AI result', await waitFor(`document.querySelector('.issue-detail .issue-now-summary')`, 15000));
await sleep(800);
await c.shot(`issue-detail-${tag}-top`);
check('N1 the summary is what the AI wrote', await c.ev(`return (${words})(document.querySelector('.issue-now-summary'))`), '회신 메일 초안을 만들었습니다. 반영 날짜만 정해 주세요.');
check('N2 what is left is a list', await c.ev(`return [...document.querySelectorAll('.issue-now-todo li')].map(e => e.textContent.trim())`), ['반영 날짜 정하기', '메일 읽고 보내기']);
check('N3 direct actions and calls to AI and workflows are labelled', await c.ev(`return [...document.querySelectorAll('.issue-now-actions button')].map(e => (${words})(e))`), ['회신 메일 보기', 'Figma 열기', '일정 다시 계산AI', '메모 남기기워크플로']);
check('N4 the old guide line is gone when there is a result', await c.ev(`return !document.querySelector('.issue-detail .issue-guide')`));

// ---- blanks: one answer fills every draft ----
check('B1 the blank asks its question with the AI\'s suggestion', await c.ev(`const b = document.querySelector('.issue-blank'); return !!b && b.textContent.includes('12.22까지 반영할 수 있나요?') && b.textContent.includes('Figma 변경 화면이 2개뿐입니다')`));
check('B2 the drafts show how many spots wait', await c.ev(`return document.querySelector('.issue-wait-count')?.textContent.trim()`), '채울 곳 3');
check('B3 the suggestion is already picked and typed', await c.ev(`const b = document.querySelector('.issue-blank'); return [b?.querySelector('[aria-pressed=true]')?.textContent.trim(), b?.querySelector('input')?.value]`), ['12.22', '12.22']);
check('B3b 채우기 fills it', await clickText('.issue-blank button', '채우기'));
await waitFor(`!document.querySelector('.issue-blank') || document.querySelector('.issue-blanks-done')`, 8000);
await sleep(600);
const drafts = (await ok('sched/issue/get', { db: db.id, id: issue.id })).issue.drafts;
const bodies = await Promise.all(drafts.map(d => ok('sched/draft/get', { db: db.id, issue: issue.id, id: d.id }).then(r => r.draft?.body ?? r.body ?? '')));
check('B4 both drafts got the answer in place of the blank', bodies.map(b => b.includes('12.22까지') && !b.includes('{{빈칸')), [true, true]);
check('B5 the answered blank is listed, the [확인 필요] spot still counted', await c.ev(`return [!!document.querySelector('.issue-blanks-done'), document.querySelector('.issue-wait-count')?.textContent.trim() ?? null]`), [true, '채울 곳 1']);

// ---- files ----
const names = () => c.ev(`return [...document.querySelectorAll('.issue-files .sched-artifacts li > button:first-child > span:not(.icon)')].map(e => e.textContent.trim())`);
await sleep(300);
const listed = await names();
check('F1 the run\'s page is linked to the issue', listed.some(n => n.includes('report.html')), true);
check('F2 the work folder the DB rule finds is linked', listed.some(n => n.includes(`1210-T-${tag}`)), true);
check('F3 the path the body names is offered', await c.ev(`return document.querySelector('.issue-files-offer')?.textContent.includes('시안.png') ?? false`));
check('F4 a press on the path links it', await clickText('.issue-files-offer button', '시안.png'));
await waitFor(`!document.querySelector('.issue-files-offer')`, 8000);
check('F5 the offer leaves and the file is listed', (await names()).some(n => n.includes('시안.png')), true);
await clickText('.issue-files .sched-artifacts li > button:first-child', 'report.html');
check('F6 the page previews in place', await waitFor(`document.querySelector('.issue-preview iframe')`, 8000));
await c.shot(`issue-detail-${tag}-files`);
await clickText('.issue-files .sched-artifacts li > button:first-child', `1210-T-${tag}`);
check('F7 the folder lists what is inside', await waitFor(`[...document.querySelectorAll('.issue-preview *')].some(e => e.childElementCount === 0 && e.textContent.includes('note.md'))`, 8000));

// ---- full-page detail and return to the same issue ----
check('W1 the collection is hidden and there is no split pane', await c.ev(`return document.querySelector('.issue-main').hidden && !document.querySelector('.issue-split')`));
check('W2 the issue takes the full DB width', await c.ev(`return document.querySelector('.issue-detail').clientWidth === document.querySelector('.issue-db').clientWidth`));
check('W3 the description and sources are visible', await c.ev(`return ['.issue-body', '.issue-sources'].every(s => document.querySelector(s)?.getClientRects().length > 0)`));
await c.clickSel('.issue-back');
check('W4 the row regains focus', await waitFor(`document.activeElement?.closest('.issue-entry')?.dataset.issueId === ${q(issue.id)}`));
await c.clickSel('.issue-row', 'ONEads 쿠폰 배너 회신');
check('W5 the issue reopens', await waitFor(`document.querySelector('.issue-detail .issue-now-summary')`));

// ---- history ----
check('H1 activity starts folded', await c.ev(`return document.querySelector('.issue-history')?.open`), false);
await c.clickSel('.issue-history > summary');
await c.ev(`document.querySelector('.issue-history > button')?.click(); return 1`);
await sleep(300);
check('H2 an AI note keeps its headings and list', await c.ev(`const n = document.querySelector('.issue-history-note'); return !!n && !!n.querySelector('li') && n.textContent.includes('남은 것')`));

// ---- ask the AI: no chat on this run, so the instruction box takes it ----
await clickText('.issue-now-actions button', '일정 다시 계산');
await sleep(300);
check('T1 an ask button puts its words where the AI reads them', await c.ev(`return [...document.querySelectorAll('.issue-detail textarea')].some(t => t.value.includes('Figma 화면 수로 일정을 다시 계산해 줘'))`));

// ---- 추가 지시: what the person adds to a button that goes to the AI ----
const typeIn = (sel, value) => c.ev(`const t = document.querySelector(${q(sel)}); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${q(value)}); t.dispatchEvent(new Event('input', { bubbles: true })); return 1`);
await c.ev(`[...document.querySelectorAll('.issue-detail textarea')].forEach(t => { if (!t.closest('.issue-extra') && t.getAttribute('aria-label') !== '초안' && t.getAttribute('aria-label') !== '제목') { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); } }); return 1`);
check('X1 a 추가 지시 box sits under the buttons that go to the AI', await c.ev(`return !!document.querySelector('.issue-now .issue-now-act .issue-extra textarea')`));
check('X2 the linked workflow is a button beside the AI\'s', await c.ev(`return [...document.querySelectorAll('.issue-now-actions .set-btn')].some(e => e.textContent.includes('메모 남기기'))`));
await c.clickSel('.issue-now .issue-optional > summary');
await typeIn('.issue-now .issue-extra textarea', '화면 수는 3개로 보고 계산해 줘');
await sleep(200);
await clickText('.issue-now-actions button', '일정 다시 계산');
await sleep(400);
check('X3 an ask button carries the 추가 지시 along', await c.ev(`return [...document.querySelectorAll('.issue-detail textarea')].some(t => t.value.includes('Figma 화면 수로 일정을 다시 계산해 줘') && t.value.includes('추가 지시: 화면 수는 3개로 보고 계산해 줘'))`));
check('X4 and the box is cleared after', await c.ev(`return document.querySelector('.issue-now .issue-extra textarea')?.value`), '');
await typeIn('.issue-now .issue-extra textarea', '이번엔 메모만');
await sleep(200);
await clickText('.issue-now-actions button', '메모 남기기');
let note = null;
for (let i = 0; i < 20 && note === null; i++) { await sleep(400); const runs = (await ok('sched/runs', { id: linkWf.id })).runs ?? []; if (runs[0]) note = runs[0].note ?? ''; }
check('X5 a workflow button runs with the 추가 지시 as its note', note, '이번엔 메모만');
await c.shot(`issue-detail-${tag}-extra`);

const problems = c.problems.filter(p => !/favicon|ERR_ABORTED/.test(JSON.stringify(p)));
console.log(problems.length ? `page errors: ${JSON.stringify(problems).slice(0, 800)}` : 'no page errors');

// ---- clean up (VERIFY_KEEP=1 leaves it to look at) ----
if (!process.env.VERIFY_KEEP) {
await call('sched/workflow/delete', { id: wf.id });
await call('sched/workflow/delete', { id: linkWf.id });
await call('sched/db/delete', { id: db.id });
fs.rmSync(work, { recursive: true, force: true });
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
c.close();
process.exit(results.every(Boolean) ? 0 : 1);
