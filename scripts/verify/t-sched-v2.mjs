// The scheduler rebuilt (docs/SCHEDULER.md): home (questions, my turn, failures), an issue DB as a list and a board (a drag moves an issue), the issue
// detail with its drafts (typed text is kept, the AI's original comes back, a Jira draft asks before it runs), a workflow's graph, runs and a run's
// nodes, a new workflow made in the editor, and the same at a phone's width. It removes what it made at the end.
// Usage: VERIFY_OUT=<session> [VERIFY_TAB=<name>] node scripts/verify/t-sched-v2.mjs
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const ok = async (action, input) => { const answer = await call(action, input); if (answer?.error) throw new Error(`${action}: ${JSON.stringify(answer.error)}`); return answer; };
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const text = expr => c.ev(`return (${expr})?.textContent ?? null`);
const tag = Date.now().toString(36);

// A fresh session starts on the project picker: open its project first.
await c.waitFor(`!!(document.querySelector('.mode-switch') || [...document.querySelectorAll('button, [role=button]')].some(e => e.textContent.trim().startsWith('repo')))`, 60000);
if (!await c.ev(`return !!document.querySelector('.mode-switch')`)) await c.ev(`[...document.querySelectorAll('button, [role=button]')].find(e => e.textContent.trim().startsWith('repo')).click(); return 1`);
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
// and the welcome dialog a fresh profile shows over it
await sleep(1500);
await c.ev(`[...document.querySelectorAll('button')].find(e => e.textContent.trim() === '건너뛰기')?.click(); return 1`);
await sleep(500);
// ---- what the checks read: a DB in eight steps, issues, three workflows ----
const db = (await ok('sched/db/create', { db: { name: `일감 ${tag}`, template: 'mine' } })).db;
const issue = async (set) => (await ok('sched/issue/save', { db: db.id, issue: set })).issue;
const a = await issue({ title: 'OPS-51611 결과 댓글', key: 'OPS-51611', status: 'todo', priority: 'urgent', due: new Date(Date.now() - 86400000).toLocaleDateString('sv'), sources: [{ type: 'jira', label: 'OPS-51611', url: 'https://example.invalid/OPS-51611' }] });
const b = await issue({ title: 'ONEads 쿠폰 Figma 회신', status: 'doing', next: '메일 초안 확인', sources: [{ type: 'mail', label: '원문 메일' }] });
const cIssue = await issue({ title: 'SBP 일정 공유', status: 'unknown' });
await issue({ title: '분기 회고 자료', status: 'unknown' });
await ok('sched/issue/ask', { db: db.id, id: cIssue.id, text: '이 일은 내 일인가요?', options: ['내 일', '남의 일'], input: true });
const wf = async (name, nodes, edges) => (await ok('sched/workflow/upsert', { workflow: { name, scope: { type: 'global' }, nodes, edges, settings: { concurrent: true } } })).workflow;
const draftWf = await wf(`초안 ${tag}`, [
  { id: 'start', type: 'start', x: 0, y: 0 },
  { id: 'w', type: 'shell', name: 'w', script: "printf '안녕하세요,\\n결과를 보내 드립니다.\\n[[파일 링크: 보고서]]\\n감사합니다.'", x: 220, y: 0 },
  { id: 'd', type: 'issue.draft', db: db.id, issue: '${issue.id}', channel: 'mail', title: '회신', to: 'kim@example.invalid', subject: 'Re: 쿠폰', body: '${nodes.w.output}', x: 440, y: 0 },
  { id: 'end', type: 'finish', status: 'success', x: 660, y: 0 }
], [{ id: 'e1', from: 'start', to: 'w' }, { id: 'e2', from: 'w', to: 'd' }, { id: 'e3', from: 'd', to: 'end' }]);
const askWf = await wf(`묻기 ${tag}`, [
  { id: 'start', type: 'start', x: 0, y: 0 }, { id: 'q', type: 'ask', name: 'q', text: '배포를 이어 갈까요?', options: [{ id: 'yes', label: '이어 감' }, { id: 'no', label: '멈춤' }], x: 220, y: 0 },
  { id: 'end', type: 'finish', status: 'success', x: 440, y: 0 }
], [{ id: 'e1', from: 'start', to: 'q' }, { id: 'e2', from: 'q', handle: 'yes', to: 'end' }, { id: 'e3', from: 'q', handle: 'no', to: 'end' }]);
const failWf = await wf(`실패 ${tag}`, [
  { id: 'start', type: 'start', x: 0, y: 0 }, { id: 's', type: 'shell', name: 'build', script: 'echo compiling; echo "error: missing ;" >&2; exit 3', x: 220, y: 0 },
  { id: 'end', type: 'finish', status: 'success', x: 440, y: 0 },
  { id: 'f', type: 'failure', x: 220, y: 160 }, { id: 'n', type: 'finish', status: 'failure', message: '${failure.node} 실패', x: 440, y: 160 }
], [{ id: 'e1', from: 'start', to: 's' }, { id: 'e2', from: 's', to: 'end' }, { id: 'e3', from: 'f', to: 'n' }]);
await ok('sched/db/update', { id: db.id, set: { workflows: [{ id: draftWf.id, label: '초안 다시 쓰기' }] } });
const run1 = await ok('sched/run', { id: draftWf.id, issue: { db: db.id, id: b.id }, wait: 20, view: 'none' });
const run3 = await ok('sched/run', { id: failWf.id, wait: 20, view: 'none' });
const run2 = await ok('sched/run', { id: askWf.id });
const jiraDraft = (await ok('sched/draft/save', { db: db.id, issue: a.id, channel: 'jira-comment', title: 'Jira 댓글', body: '결과 확인했습니다.', target: { args: { issue_key: 'OPS-51611' } } })).draft;

try {
  check('S1 setup: the draft workflow and the failing one ended as written', [run1.run?.status, run3.run?.status], ['done', 'failed']);
  await sleep(800);
  if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await c.clickSel('.projects-head button', '펼치기'); await sleep(300); }
  await c.clickSel('.mode-switch [role=tab][aria-label="스케줄러"]');
  await waitFor(`document.querySelector('.sched-view:not([hidden])')`);
  await c.clickSel('.sched-list-row', '받은 함');

  // ---- home ----
  check('H1 home: the ask node and the issue question wait for an answer', await waitFor(`[...document.querySelectorAll('.sched-home-ask')].map(e => e.textContent).join('|').includes('배포를 이어 갈까요?') && document.querySelector('.sched-home').textContent.includes('이 일은 내 일인가요?')`));
  check('H2 my turn lists the todo issue (late) and the asked one', await waitFor(`[...document.querySelectorAll('[aria-label="내 차례"] .issue-row')].some(e => e.textContent.includes('OPS-51611') && e.querySelector('.issue-due[data-due=late]'))`));
  check('H3 the failed run is under 최근 실패 with the failing node', await waitFor(`[...document.querySelectorAll('[aria-label="최근 실패"] .sched-failure')].some(e => e.textContent.includes('build'))`));
  await c.shot('v2-1-home');
  await c.clickSel('.sched-home-ask .set-btn', '이어 감');
  check('H4 an answer on home lets the run go on and the question leaves', await waitFor(`![...document.querySelectorAll('.sched-home-ask')].some(e => e.textContent.includes('배포를 이어 갈까요?'))`));
  const ended = await ok('sched/wait', { id: askWf.id, runId: run2.id, wait: 10, view: 'none' });
  check('H5 the asked run ended well', ended.run?.status, 'done');

  // ---- the DB as a list ----
  await c.clickSel('.sched-list-row', `일감 ${tag}`);
  check('D1 the list groups by status, the turn groups marked', await waitFor(`document.querySelectorAll('.issue-group').length >= 3 && document.querySelector('.issue-group[data-mine]')`));
  check('D2 the done and unknown groups start folded', await c.ev(`return [...document.querySelectorAll('.issue-group-head[aria-expanded=false]')].map(e => e.textContent.replace(/^chevron_right|\\d+$/g, '')).sort()`), ['아직 모름']);
  await c.clickSel('input[aria-label="이슈 찾기"]'); await c.type('Figma');
  check('D3 search narrows the list', await waitFor(`document.querySelectorAll('.issue-row').length === 1 && document.querySelector('.issue-row').textContent.includes('Figma')`));
  await c.ev(`const input = document.querySelector('input[aria-label="이슈 찾기"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })); return 1`);
  await waitFor(`document.querySelectorAll('.issue-row').length >= 2`);
  await c.shot('v2-2-list');

  // ---- the board: a drag moves an issue ----
  await c.clickSel('.issue-toolbar .sched-tool', '표시'); await c.clickSel('.issue-display [aria-label="보기 방식"] button', '보드');
  check('D4 보드 goes to the board view: a column per status', await waitFor(`document.querySelectorAll('.issue-col').length === 8 && document.querySelector('.issue-views [aria-selected=true]')?.textContent.endsWith('보드')`));
  check('D4b the board fills the pane: every column runs to the bottom and the pane itself does not scroll', await c.ev(`const main = document.querySelector('.issue-main').getBoundingClientRect(), cols = [...document.querySelectorAll('.issue-col')].map(e => e.getBoundingClientRect()); return cols.every(r => main.bottom - r.bottom < 48) && cols[0].height > main.height / 2`));
  // The board's own drag (useBoardDrag): a real mouse press on the card, a pull over the column, held a few frames so the card follows, then a release.
  // Eight columns are wider than the pane: scroll the board so 확인 중 is at its left edge and the card (next to it) is in view too.
  await c.ev(`const board = document.querySelector('.issue-board'), col = board.querySelector('.issue-col[data-status=waiting]'); board.scrollLeft += col.getBoundingClientRect().left - board.getBoundingClientRect().left - 20; return 1`); await sleep(300);
  const spot = sel => c.ev(`const e = ${sel}; if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + Math.min(r.height / 2, 24)]`);
  const from = await spot(`[...document.querySelectorAll('.issue-entry[data-drag]')].find(e => e.textContent.includes('Figma'))?.querySelector('.issue-row-main b')`);
  const to = await spot(`document.querySelector('.issue-col[data-status=waiting] .issue-col-body')`);
  const mouse = (type, x, y, extra = {}) => c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
  await mouse('mouseMoved', from[0], from[1], { button: 'none' }); await mouse('mousePressed', from[0], from[1]);
  for (let i = 1; i <= 12; i++) { await mouse('mouseMoved', from[0] + (to[0] - from[0]) * i / 12, from[1] + (to[1] - from[1]) * i / 12, { buttons: 1 }); await sleep(40); }
  await sleep(250); await mouse('mouseReleased', to[0], to[1]);
  await sleep(800);
  const moved = (await ok('sched/issue/get', { db: db.id, id: b.id })).issue;
  check('D5 dropped on 확인 중: its status and a person move kept for the AI', [moved.status, moved.moves.length, moved.history.at(-1)?.kind], ['waiting', 1, 'status']);
  await c.shot('v2-3-board');
  await c.clickSel('.issue-toolbar .sched-tool', '표시'); await c.clickSel('.issue-display [aria-label="보기 방식"] button', '목록');
  await sleep(400);

  // ---- the issue detail and its draft ----
  await c.ev(`const row = [...document.querySelectorAll('.issue-group-head')].find(e => e.textContent.includes('확인 중')); if (row?.getAttribute('aria-expanded') === 'false') row.click(); return 1`);
  await c.clickSel('.issue-row', 'Figma');
  check('I1 the issue opens with the AI draft', await waitFor(`document.querySelector('.issue-detail .issue-draft-text')?.value.includes('결과를 보내 드립니다')`));
  check('I2 the file link spot is shown', await text(`document.querySelector('.issue-slots .issue-slot')`), '보고서');
  check('I3 the linked workflow is a button', await waitFor(`[...document.querySelectorAll('.issue-now-actions .set-btn')].some(e => e.textContent.includes('초안 다시 쓰기'))`));
  await c.clickSel('.issue-draft-text');
  await c.ev(`const t = document.querySelector('.issue-draft-text'); t.setSelectionRange(t.value.length, t.value.length); return 1`);
  await c.type('\n추가로 확인 부탁드립니다.');
  await sleep(1200);
  const draftId = (await ok('sched/issue/get', { db: db.id, id: b.id })).issue.drafts[0].id;
  const kept = await ok('sched/draft/get', { db: db.id, issue: b.id, id: draftId });
  check('I4 typed text is saved by itself, the original kept apart', [kept.body.endsWith('추가로 확인 부탁드립니다.'), kept.original.includes('추가로')], [true, false]);
  await c.send('Page.reload'); await sleep(2500);
  check('I5 after a reload the edit is still there', await waitFor(`document.querySelector('.issue-detail .issue-draft-text')?.value.endsWith('추가로 확인 부탁드립니다.')`, 15000));
  await waitFor(`!document.querySelector('.splash')`, 15000); await sleep(400);
  await c.shot('v2-4-detail');
  await c.clickSel('.issue-draft-actions .set-btn', '원본으로');
  check('I6 원본으로 brings the AI text back', await waitFor(`!document.querySelector('.issue-detail .issue-draft-text')?.value.includes('추가로')`));

  // ---- a Jira draft asks before it runs ----
  await c.clickSel('.issue-back');
  await c.clickSel('.issue-row', 'OPS-51611');
  await waitFor(`document.querySelector('.issue-detail .issue-draft-text')?.value === '결과 확인했습니다.'`);
  check('J1 a Jira comment draft has 댓글 달기 and a copy button', await c.ev(`return [!!document.querySelector('.issue-draft-actions .set-btn.primary')?.textContent.includes('댓글 달기'), [...document.querySelectorAll('.issue-draft-actions .set-btn')].some(e => e.textContent.includes('복사'))]`), [true, true]);
  await c.clickSel('.issue-draft-actions .set-btn.primary');
  check('J2 it asks first, naming where and what', await waitFor(`document.querySelector('dialog.sched-confirm')?.textContent.includes('티켓 키 · OPS-51611')`) || await c.ev(`return [document.querySelector('dialog.sched-confirm')?.textContent ?? 'no dialog', document.querySelector('.issue-draft-actions .set-btn.primary')?.getBoundingClientRect().toJSON()]`));
  await c.shot('v2-5-confirm');
  await c.clickSel('dialog.sched-confirm button', '취소');
  await sleep(700);
  const after = (await ok('sched/issue/get', { db: db.id, id: a.id })).issue.drafts.find(item => item.id === jiraDraft.id);
  check('J3 cancelled: nothing ran', Boolean(after.sent), false);

  // ---- a workflow: graph, runs, a run's nodes ----
  await c.ev(`[...document.querySelectorAll('.sched-list-row')].find(e => e.textContent.includes(${JSON.stringify(`실패 ${tag}`)}))?.scrollIntoView({ block: 'center' }); return 1`);
  await c.clickSel('.sched-list-row', `실패 ${tag}`);
  check('W1 the graph draws its five nodes', await waitFor(`document.querySelectorAll('.sched-detail .react-flow__node').length === 5`) || await c.ev(`return [document.querySelectorAll('.react-flow__node').length, document.querySelector('.sched-detail')?.textContent.slice(0, 200) ?? document.querySelector('.sched-view').textContent.slice(0, 300)]`));
  await c.clickSel('.sched-tabs [role=tab]', '기록');
  await waitFor(`document.querySelector('.sched-runs button')`);
  await c.clickSel('.sched-runs button');
  check('W2 the run shows the failing node and its error', await waitFor(`document.querySelector('.sched-run-detail .sched-result[data-tone=fail]')?.textContent.includes('build')`));
  check('W3 the failing node opens with its output, stderr in red', await waitFor(`document.querySelector('.sched-node-out .sched-stderr')?.textContent.includes('missing')`));
  await c.shot('v2-6-run');
  check('W4 run steps use the node names people read', await c.ev(`return [...document.querySelectorAll('.sched-step b')].map(e => e.textContent)`), ['시작', 'build', '실패하면', '완료']);
  await c.clickSel('.sched-tabs [role=tab]', '설정');
  check('W5 settings rows read across: label left, control right', await waitFor(`(() => { const row = document.querySelector('.sched-setting'); return row && getComputedStyle(row).flexDirection === 'row'; })()`));
  await c.shot('v2-6b-settings');

  // ---- a new workflow in the editor ----
  await c.clickSel('.projects-head button[aria-label="새 워크플로"]');
  await c.clickSel('dialog.sched-confirm .set-btn', '어디서나 쓰기');
  check('E1 the editor opens with start and finish', await waitFor(`document.querySelectorAll('dialog.wf-modal .react-flow__node').length === 2`));
  check('E2 the palette is grouped', await c.ev(`return [...document.querySelectorAll('.wf-palette-group > small')].map(e => e.textContent)`), ['이벤트', '동작', '제어', 'AI', '이슈']);
  await c.clickSel('.wf-inspector input[aria-label="이름"]'); await c.type(`새 흐름 ${tag}`);
  await c.clickSel('.wf-palette button', '셸 실행');
  check('E3 a shell node is added with its form', await waitFor(`document.querySelector('.wf-inspector textarea[aria-label="명령"]')`));
  await c.clickSel('.wf-inspector textarea[aria-label="명령"]'); await c.type('echo hi');
  await c.clickSel('.wf-head button.primary', '저장');
  check('E4 an unreached node is warned about once', await waitFor(`document.querySelector('.wf-note')?.textContent.includes('실행되지 않습니다')`));
  await c.clickSel('.wf-head button.primary', '저장');
  check('E5 the second 저장 saves and opens it', await waitFor(`!document.querySelector('dialog.wf-modal') && [...document.querySelectorAll('.sched-view h1, .sched-view h2')].some(e => e.textContent === ${JSON.stringify(`새 흐름 ${tag}`)})`));

  // ---- a phone's width ----
  await c.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 860, deviceScaleFactor: 2, mobile: true });
  await sleep(800);
  await c.ev(`dispatchEvent(new CustomEvent('ade:sched-show', { detail: ${JSON.stringify(`db:${db.id}`)} })); return 1`);
  check('M1 at 412px the DB list fits the width', await waitFor(`document.querySelector('.issue-main') && document.querySelector('.issue-main').scrollWidth <= innerWidth + 1`));
  await c.shot('v2-7-phone-list');
  await c.ev(`dispatchEvent(new CustomEvent('ade:sched-show', { detail: ${JSON.stringify(`db:${db.id}:${b.id}`)} })); return 1`);
  check('M2 the detail takes the whole screen', await waitFor(`document.querySelector('.issue-detail') && document.querySelector('.issue-main')?.hidden && document.querySelector('.issue-detail').getBoundingClientRect().width >= innerWidth - 2`));
  await waitFor(`document.querySelector('.issue-detail-body')`);
  await sleep(300);
  await c.shot('v2-8-phone-detail');
  await c.ev(`dispatchEvent(new CustomEvent('ade:sched-show', { detail: '' })); return 1`);
  await sleep(500);
  await c.shot('v2-9-phone-home');
} finally {
  await c.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  const list = (await call('sched/list')).workflows ?? [];
  for (const item of list.filter(item => item.name.endsWith(tag))) await call('sched/workflow/delete', { id: item.id });
  await call('sched/db/delete', { id: db.id });
  console.log(c.problems.length ? `PROBLEMS\n${c.problems.join('\n')}` : 'no page errors');
  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  c.close();
}
