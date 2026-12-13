// Workflows (docs/SCHEDULER.md "워크플로"): making one in the graph editor (a node from the palette, its Command picked in the form, edges drawn
// by dragging, one removed), saving it, running it and reading each node's state on the graph of its run, a value passed from one step to the
// next, and a branching, waiting workflow seen while it runs. It deletes its Commands at the end.
// Needs the shared session. Usage: VERIFY_TAB=<name> node scripts/verify/t-scheduler-workflow.mjs
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const centre = async expr => c.ev(`const e = ${expr}; if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
const clickEl = async expr => { const at = await centre(expr); if (!at) throw new Error(`no element: ${expr}`); await c.click(...at); };
const pick = async (label, option) => { await clickEl(`document.querySelector('.wf-inspector details.dropdown summary[aria-label="${label}"], .wf-inspector details.dropdown[aria-label="${label}"] summary')`); await sleep(200); await c.clickSel('[role=listbox] [role=option]', option); await sleep(200); };
const flowNode = text => `[...document.querySelectorAll('.wf-modal .react-flow__node')].find(e => e.textContent.includes(${JSON.stringify(text)}))`;
const tag = `흐름 ${Date.now().toString(36)}`, A = `${tag} 빌드`, B = `${tag} 받기`, FLOW = `${tag} 배포`;

await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
const appMode = (await call('settings/get'))?.settings?.appMode ?? 'ade';
const a = (await call('sched/command/upsert', { command: { kind: 'shell', name: A, shell: { source: 'inline', script: 'printf build-7' }, once: { concurrent: true } } })).command;
const b = (await call('sched/command/upsert', { command: { kind: 'shell', name: B, shell: { source: 'inline', script: 'echo "got $ADE_STEP_STEP1_OUTPUT"' }, once: { concurrent: true } } })).command;
try {
  await sleep(800);
  if (await c.ev(`return !!document.querySelector('.shell.compact')`)) { await c.clickSel('.projects-head button', '펼치기'); await sleep(300); }
  await c.clickSel('.mode-switch [role=tab][aria-label="스케줄러"]');
  await waitFor(`document.querySelector('.sched-view:not([hidden])')`);

  // ---- a new workflow in the editor ----
  await c.clickSel('.projects-head button[aria-label="새 Command"]');
  await waitFor(`document.querySelectorAll('dialog.sched-editor .sched-kind').length === 5`);
  await c.clickSel('dialog.sched-editor .sched-kind', '워크플로');
  check('E1 a new workflow starts as start and end, drawn small', await waitFor(`document.querySelectorAll('dialog.sched-editor .wf-graph .react-flow__node').length === 2 && document.querySelectorAll('dialog.sched-editor .wf-graph .react-flow__edge').length === 1`));
  await c.clickSel('dialog.sched-editor input[aria-label="이름"]'); await c.type(FLOW);
  await c.clickSel('dialog.sched-editor .set-btn', '그래프 편집');
  check('E2 the graph editor opens', await waitFor(`document.querySelector('dialog.wf-modal .wf-canvas .react-flow__node')`));
  await c.clickSel('.wf-palette button', 'Command');
  check('E3 a node from the palette is picked, its form on the right', await waitFor(`document.querySelector('.wf-inspector input[aria-label="단계 이름"]')?.value === 'step1'`));
  await pick('실행할 Command', A);
  check('E4 its Command is named on the node', await waitFor(`${flowNode(A)}`));
  // Move it below the line from start to end, then draw start -> step1 -> end and remove the old start -> end.
  const nodeAt = await centre(flowNode(A));
  await c.drag(nodeAt[0], nodeAt[1] - 10, nodeAt[0], nodeAt[1] + 140); await sleep(300);
  const handle = async (text, selector) => centre(`${flowNode(text)}?.querySelector(${JSON.stringify(selector)})`);
  const startOut = await handle('시작', '.react-flow__handle.source'), stepIn = await handle(A, '.react-flow__handle.target');
  await c.drag(...startOut, ...stepIn); await sleep(300);
  const stepOk = await handle(A, '.wf-out[data-handle=ok] .react-flow__handle'), endIn = await handle('완료', '.react-flow__handle.target');
  await c.drag(...stepOk, ...endIn); await sleep(300);
  check('E5 two edges drawn by dragging', await c.ev(`return document.querySelectorAll('.wf-modal .react-flow__edge').length`), 3);
  const oldEdge = await c.ev(`const path = [...document.querySelectorAll('.wf-modal .react-flow__edge')].find(e => e.getAttribute('data-id') === 'e-start' || e.dataset.testid?.includes('e-start'))?.querySelector('.react-flow__edge-interaction, path'); if (!path) return null; const len = path.getTotalLength(), pt = path.getPointAtLength(len / 2), m = path.getScreenCTM(); return [pt.x * m.a + m.e, pt.y * m.d + m.f]`);
  if (oldEdge) { await c.click(...oldEdge); await sleep(200); }
  check('E6 picking an edge shows its form', await waitFor(`document.querySelector('.wf-inspector input[aria-label="최대 반복 횟수"]')`, 3000));
  await c.shot('flow-1-editor');
  await c.clickSel('.wf-inspector button[aria-label="연결 지우기"]'); await sleep(200);
  check('E7 and it is removed', await c.ev(`return document.querySelectorAll('.wf-modal .react-flow__edge').length`), 2);
  await c.clickSel('.wf-head button.primary', '적용');
  check('E8 applied: the small graph shows three nodes', await waitFor(`!document.querySelector('dialog.wf-modal') && document.querySelectorAll('dialog.sched-editor .wf-graph .react-flow__node').length === 3`));
  await c.clickSel('dialog.sched-editor .sched-editor-foot button.primary', '저장');
  await sleep(500);
  const saved = (await call('sched/list')).commands.find(item => item.name === FLOW);
  check('E9 saved as drawn', saved && [saved.kind, saved.workflow.nodes.length, saved.workflow.edges.map(edge => `${edge.from}>${edge.handle}`).sort().join(' ')], ['workflow', 3, [`start>out`, `${saved?.workflow.nodes.find(node => node.type === 'command')?.id}>ok`].sort().join(' ')]);

  // ---- running it ----
  await waitFor(`document.querySelector('.sched-detail-title h2')?.textContent === ${JSON.stringify(FLOW)}`);
  await sleep(400);
  check('R0 its page shows the graph', await waitFor(`document.querySelectorAll('.sched-detail .wf-graph .react-flow__node').length === 3`));
  check('R0b the graph is its own tab and fills the page', await c.ev(`const box = document.querySelector('.sched-detail[data-tabs] .wf-graph.fill'); const tab = document.querySelector('.sched-tabs [role=tab][aria-selected]'); return !!(box && box.clientHeight > 260 && tab?.textContent.includes('그래프'))`));
  await c.clickSel('.sched-detail-head .sched-run-btn');
  await c.clickSel('.sched-tabs [role=tab]', '기록');
  check('R1 the run succeeds', await waitFor(`[...document.querySelectorAll('.sched-runs .sched-status')].some(e => e.textContent === '성공')`, 15000));
  await c.clickSel('.sched-runs button');
  check('R2 the run\'s graph marks each node done', await waitFor(`document.querySelectorAll('.sched-detail .wf-graph .wf-node[data-tone=done]').length === 3`, 8000));
  await c.shot('flow-2-run');

  // ---- a value passed on, a branch, a wait seen while it runs ----
  const flow2 = (await call('sched/command/upsert', { command: { kind: 'workflow', name: `${tag} 분기`, once: { concurrent: true }, workflow: {
    nodes: [
      { id: 's', type: 'start', x: 0, y: 100 }, { id: 'a', type: 'command', name: 'step1', commandId: a.id, x: 200, y: 100 },
      { id: 'br', type: 'branch', x: 420, y: 100, branches: [{ id: 'ok', label: '빌드 있음', condition: { mode: 'and', items: [{ subject: 'step.output', step: 'step1', op: 'contains', value: 'build-' }] } }] },
      { id: 'w', type: 'wait', mode: 'delay', delaySec: 3, x: 660, y: 40 }, { id: 'b', type: 'command', name: 'step2', commandId: b.id, x: 880, y: 40 },
      { id: 'no', type: 'end', status: 'failure', x: 660, y: 200, label: '빌드 없음' }, { id: 'ok', type: 'end', x: 1100, y: 40 }
    ],
    edges: [{ from: 's', to: 'a' }, { from: 'a', handle: 'ok', to: 'br' }, { from: 'br', handle: 'ok', to: 'w' }, { from: 'br', handle: 'else', to: 'no' }, { from: 'w', handle: 'ok', to: 'b' }, { from: 'b', handle: 'ok', to: 'ok' }]
  } } }));
  if (!flow2.command) console.log('save failed:', JSON.stringify(flow2));
  if (!flow2.command) throw new Error('the second workflow was not saved');
  await waitFor(`[...document.querySelectorAll('.sched-list-row')].some(e => e.textContent.includes(${JSON.stringify(`${tag} 분기`)}))`);
  await c.clickSel('.sched-list-row', `${tag} 분기`);
  await waitFor(`document.querySelector('.sched-detail-title h2')?.textContent === ${JSON.stringify(`${tag} 분기`)}`);
  await sleep(300);
  await c.clickSel('.sched-tabs [role=tab]', '기록');
  await c.clickSel('.sched-detail-head .sched-run-btn');
  await waitFor(`document.querySelector('.sched-runs button')`, 5000); // a run the person pressed opens by itself, so its states are on the graph already
  check('W1 while it waits, the wait node is the running one', await waitFor(`document.querySelector('.sched-detail .wf-graph .react-flow__node[data-id="w"] .wf-node[data-tone=work]')`, 8000));
  await c.shot('flow-3-running');
  check('W2 it ends well, the failure end never reached', await waitFor(`document.querySelectorAll('.sched-detail .wf-graph .wf-node[data-tone=done]').length === 6 && !document.querySelector('.sched-detail .wf-graph .react-flow__node[data-id="no"] .wf-node[data-tone]')`, 15000));
  const got = (await call('sched/runs', { id: b.id })).runs[0];
  const log = got && await call('sched/run-log', { id: b.id, runId: got.id });
  check('W3 the second step got the first one\'s output', /got build-7/.test(log?.output ?? ''));
  await c.shot('flow-4-done');
  void flow2;
  console.log('problems:', c.problems.length ? c.problems.join('\n') : 'none');
  check('Z1 no page errors', c.problems.filter(item => !/favicon/.test(item)).length, 0);
} finally {
  const mine = ((await call('sched/list')).commands ?? []).filter(command => command.name.startsWith(tag));
  for (const command of mine.filter(item => item.kind === 'workflow')) await call('sched/command/delete', { id: command.id });
  for (const command of mine.filter(item => item.kind !== 'workflow')) await call('sched/command/delete', { id: command.id });
  await call('settings/patch', { settings: { appMode } }).catch(() => {});
  c.close();
}
const failed = results.filter(ok => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
