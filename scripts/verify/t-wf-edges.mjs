// The workflow canvas keeps its wires readable: a hand-placed (or AI-placed) graph with overlapping nodes, a branch, a skip edge and a way back is opened,
// shown as it is, then 정리 (auto layout) is pressed; no wire may cross a node or run on another wire, nodes keep a gap, and a narrower canvas (wide
// side panels) still draws every wire. It removes what it made at the end.
// Usage: VERIFY_OUT=<session> [VERIFY_TAB=<name>] [SHOT=<prefix>] node scripts/verify/t-wf-edges.mjs
import { connect } from './cdp.mjs';
const c = await connect(p => p.url.includes('127.0.0.1'));
await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [];
const check = (name, actual, expected = true) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`); };
const call = (action, input = {}) => c.ev(`const r = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); return await r.json()`);
const ok = async (action, input) => { const answer = await call(action, input); if (answer?.error) throw new Error(`${action}: ${JSON.stringify(answer.error)}`); return answer; };
const waitFor = (expr, ms = 10000) => c.waitFor(`!!(${expr})`, ms).then(() => true, () => false);
const prefix = process.env.SHOT ?? 'wf';
const tag = Date.now().toString(36);

await c.waitFor(`!!(document.querySelector('.mode-switch') || [...document.querySelectorAll('button, [role=button]')].some(e => e.textContent.trim().startsWith('repo')))`, 60000);
if (!await c.ev(`return !!document.querySelector('.mode-switch')`)) await c.ev(`[...document.querySelectorAll('button, [role=button]')].find(e => e.textContent.trim().startsWith('repo')).click(); return 1`);
await c.waitFor(`!!document.querySelector('.mode-switch')`, 60000);
await sleep(1500);
await c.ev(`for (const t of ['건너뛰기', '알겠어요']) [...document.querySelectorAll('button')].find(e => e.textContent.trim() === t)?.click(); return 1`);
await sleep(500);

// A graph the way an AI or a hurried hand leaves it: the nodes 200 apart (they are up to 240 wide), a branch whose three exits meet in one node,
// a skip over a column, a way back, and two nodes dropped on top of each other.
const shell = (id, x, y, text) => ({ id, type: 'shell', name: id, script: text ?? `echo ${id}`, x, y });
const nodes = [
  { id: 'start', type: 'start', x: 0, y: 0 },
  shell('fetch', 200, 0, 'curl https://example.invalid/data'),
  { id: 'pick', type: 'branch', x: 400, y: 0, branches: [{ id: 'b1', label: '새 글', condition: { mode: 'and', items: [] } }, { id: 'b2', label: '수정됨', condition: { mode: 'and', items: [] } }, { id: 'b3', label: '삭제됨', condition: { mode: 'and', items: [] } }] },
  shell('draft', 600, 0), shell('review', 800, 0), shell('patch', 610, 20), shell('archive', 800, 140),
  shell('notify', 1000, 0), { id: 'end', type: 'finish', status: 'success', x: 1200, y: 0 }
];
const edge = (from, to, handle = 'out', max) => ({ id: `${from}-${handle}-${to}`, from, to, handle, ...(max && { max }) });
const edges = [edge('start', 'fetch'), edge('fetch', 'pick'), edge('pick', 'draft', 'b1'), edge('pick', 'patch', 'b2'), edge('pick', 'archive', 'b3'), edge('pick', 'notify', 'else'),
  edge('draft', 'review'), edge('patch', 'review'), edge('review', 'notify'), edge('review', 'fetch', 'out', 3), edge('archive', 'end'), edge('notify', 'end')];
const wf = (await ok('sched/workflow/upsert', { workflow: { name: `선 ${tag}`, scope: { type: 'global' }, settings: { concurrent: true }, nodes, edges } })).workflow;

await c.ev(`for (let i = 0; i < 3; i++) { [...document.querySelectorAll('button')].find(e => e.textContent.trim() === '알겠어요')?.click(); await new Promise(r => setTimeout(r, 200)); } return 1`);
await c.clickSel('.mode-switch [role=tab][aria-label="스케줄러"]');
await waitFor(`document.querySelector('.sched-view:not([hidden])')`);
await c.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false });
await sleep(600);
await c.ev(`dispatchEvent(new CustomEvent('ade:sched-edit', { detail: ${JSON.stringify(wf.id)} })); return 1`);
check('A1 the editor draws every node', await waitFor(`document.querySelectorAll('dialog.wf-modal .react-flow__node').length === ${nodes.length}`));
await sleep(1200);
await c.shot(`${prefix}-1-open`);

// What the canvas shows, in screen pixels: node boxes, wire paths sampled along their length.
const geometry = (root) => `
  const rects = [...document.querySelectorAll('${root} .react-flow__node')].map(e => { const r = e.getBoundingClientRect(); return { id: e.dataset.id, x: r.left, y: r.top, w: r.width, h: r.height }; });
  const pad = 2;
  const hit = (p, r) => p.x > r.x + pad && p.x < r.x + r.w - pad && p.y > r.y + pad && p.y < r.y + r.h - pad;
  const view = document.querySelector('${root} .react-flow__viewport'), m = new DOMMatrix(getComputedStyle(view).transform);
  const wires = [...document.querySelectorAll('${root} .react-flow__edge')].map(e => {
    const path = e.querySelector('path.react-flow__edge-path'), len = path.getTotalLength(), pts = [];
    for (let l = 0; l <= len; l += 2) { const p = path.getPointAtLength(l), q = new DOMPoint(p.x, p.y).matrixTransform(m), box = view.parentElement.getBoundingClientRect(); pts.push({ x: q.x + box.left, y: q.y + box.top }); }
    return { id: e.dataset.id, testid: e.getAttribute('data-testid'), pts };
  });
  return { rects, wires, hit: null };`;
const analyse = async (root = 'dialog.wf-modal') => c.ev(`${geometry(root).replace('return { rects, wires, hit: null };', '')}
  const flowId = e => (e.testid || '').replace('rf__edge-', '');
  const ends = Object.fromEntries(${JSON.stringify(edges)}.map(x => [x.id, [x.from, x.to]]));
  // a wire crosses a node that is neither its source nor its target (the ends enter their own nodes)
  const through = wires.flatMap(w => rects.filter(r => !(ends[flowId(w)] ?? []).includes(r.id) && w.pts.some(p => hit(p, r))).map(r => flowId(w) + '>' + r.id));
  // a wire runs along its own node's body
  const inside = wires.flatMap(w => rects.filter(r => (ends[flowId(w)] ?? []).includes(r.id) && w.pts.filter(p => hit(p, r)).length > 3).map(r => flowId(w) + '~' + r.id));
  // two wires share a stretch (several samples closer than 3px), apart from the first and last 30px they may share a handle
  // 3px on screen at full size; a graph shown smaller has its lanes (9px apart) closer on screen, so the limit shrinks with the zoom
  const apart = Math.max(1, 3 * Math.min(1, m.a));
  const shared = []; for (let i = 0; i < wires.length; i++) for (let j = i + 1; j < wires.length; j++) {
    const a = wires[i].pts.slice(15, -15), b = wires[j].pts.slice(15, -15);
    const near = a.filter(p => b.some(q => Math.abs(p.x - q.x) < apart && Math.abs(p.y - q.y) < apart)).length;
    if (near > 6) shared.push(flowId(wires[i]) + '=' + flowId(wires[j]));
  }
  // node boxes overlapping, or closer than 24px
  const touching = []; for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) { const a = rects[i], b = rects[j];
    const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w)), gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h)); if (Math.max(gapX, gapY) < 16) touching.push(a.id + '|' + b.id); }
  return { through, inside, shared, touching, wires: wires.length };`);
const before = await analyse();
console.log('as saved', JSON.stringify(before));

const arrange = await c.centre('dialog.wf-modal button, dialog.wf-modal [role=button]', '정리');
if (arrange) {
  const span = () => c.ev(`const rs = [...document.querySelectorAll('dialog.wf-modal .react-flow__node')].map(e => e.getBoundingClientRect()); return [Math.round(Math.min(...rs.map(r => r.left))), Math.round(Math.max(...rs.map(r => r.right))), document.querySelector('dialog.wf-modal .react-flow__viewport').style.transform]`);
  console.log('before 정리', JSON.stringify(await span()));
  await c.clickSel('dialog.wf-modal button, dialog.wf-modal [role=button]', '정리');
  for (const ms of [100, 400, 1000]) { await sleep(ms); console.log('t+', ms, JSON.stringify(await span())); }
  await sleep(600);
  await c.shot(`${prefix}-2-arranged`);
}
// the canvas close up (a clip at 2.5x), where the wires can be followed
const clip = await c.ev(`const r = document.querySelector('dialog.wf-modal .wf-canvas').getBoundingClientRect(); const rs = [...document.querySelectorAll('dialog.wf-modal .react-flow__node')].map(e => e.getBoundingClientRect()); const x = Math.min(...rs.map(r => r.left)) - 30, y = Math.min(...rs.map(r => r.top)) - 40; return { x, y, width: Math.max(...rs.map(r => r.right)) + 30 - x, height: Math.max(...rs.map(r => r.bottom)) + 30 - y }`);
const closeUp = await c.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 2.2 } });
(await import('node:fs')).writeFileSync(`${process.env.VERIFY_OUT}/shots/${prefix}-2b-closeup.png`, Buffer.from(closeUp.data, 'base64'));
const after = await analyse();
console.log('after 정리', JSON.stringify(after));
const inView = await c.ev(`const cv = document.querySelector('dialog.wf-modal .wf-canvas').getBoundingClientRect(); const rs = [...document.querySelectorAll('dialog.wf-modal .react-flow__node')].map(e => e.getBoundingClientRect()); return { cv: [cv.left, cv.right], span: [Math.min(...rs.map(r => r.left)), Math.max(...rs.map(r => r.right))] }`);
console.log('view', JSON.stringify(inView));
check('B0 the arranged graph is fitted inside the canvas', inView.span[0] >= inView.cv[0] + 20 && inView.span[1] <= inView.cv[1] - 20);
check('B1 every wire is drawn', after.wires, edges.length);
check('B2 no wire runs through a node', after.through, []);
check('B3 no wire runs along its own node', after.inside, []);
check('B4 no two wires share a stretch', after.shared, []);
check('B5 nodes keep a gap of 16px', after.touching, []);

// nodes added from the palette land in free places, whatever size their neighbours are
for (const label of ['셸 실행', '분기', '셸 실행', '묻기', '기다림', '셸 실행']) { await c.clickSel('dialog.wf-modal .wf-palette button', label); await sleep(250); }
await sleep(600);
const added = await analyse();
check('D1 six added nodes: all drawn, none touching another', [await c.ev(`return document.querySelectorAll('dialog.wf-modal .react-flow__node').length`), added.touching], [nodes.length + 6, []]);

// wide side panels (the canvas narrows): everything stays drawn and clear
await c.ev(`[...document.querySelectorAll('dialog.wf-modal .wf-head button')].find(e => e.textContent.trim() === '취소')?.click(); return 1`);
await sleep(500);
await c.ev(`localStorage.setItem('ade.sched.wfPalette', '240'); localStorage.setItem('ade.sched.wfInspector', '520'); return 1`);
await c.ev(`dispatchEvent(new CustomEvent('ade:sched-edit', { detail: ${JSON.stringify(wf.id)} })); return 1`);
await waitFor(`document.querySelectorAll('dialog.wf-modal .react-flow__node').length === ${nodes.length}`);
await sleep(1500);
await c.shot(`${prefix}-3-narrow`);
const narrowView = await c.ev(`const cv = document.querySelector('dialog.wf-modal .wf-canvas').getBoundingClientRect(); const rs = [...document.querySelectorAll('dialog.wf-modal .react-flow__node')].map(e => e.getBoundingClientRect()); return { cv: [cv.left, cv.right], span: [Math.min(...rs.map(r => r.left)), Math.max(...rs.map(r => r.right))] }`);
console.log('narrow view', JSON.stringify(narrowView));
check('C0 the narrow canvas fits the graph too', narrowView.span[0] >= narrowView.cv[0] + 20 && narrowView.span[1] <= narrowView.cv[1] - 20);
const narrow = await analyse();
console.log('narrow', JSON.stringify(narrow));
check('C1 narrow canvas: no wire through a node', narrow.through, []);
await c.ev(`localStorage.removeItem('ade.sched.wfPalette'); localStorage.removeItem('ade.sched.wfInspector'); return 1`);

// the read-only view of the same workflow (its page): the saved nodes lie on one another there too, so it is put in order the same way
await c.ev(`[...document.querySelectorAll('dialog.wf-modal .wf-head button')].find(e => e.textContent.trim() === '취소')?.click(); return 1`);
await sleep(400);
await c.ev(`dispatchEvent(new CustomEvent('ade:sched-show', { detail: ${JSON.stringify('wf:' + wf.id)} })); return 1`);
await waitFor(`document.querySelectorAll('.wf-graph .react-flow__node').length === ${nodes.length}`);
await sleep(1500);
await c.shot(`${prefix}-4-readonly`);
const view = await analyse('.wf-graph');
console.log('read-only', JSON.stringify(view));
check('R1 read-only view: every wire drawn, none through a node, none sharing a stretch', [view.wires, view.through, view.shared, view.touching], [edges.length, [], [], []]);

// cleanup
await c.ev(`[...document.querySelectorAll('dialog.wf-modal .wf-head button')].find(e => e.textContent.trim() === '취소')?.click(); return 1`);
if (!process.env.KEEP) await ok('sched/workflow/delete', { id: wf.id }).catch(() => {});
await c.send('Emulation.clearDeviceMetricsOverride');
console.log(c.problems.length ? 'PROBLEMS ' + JSON.stringify(c.problems.slice(0, 5)) : 'no console problems');
c.close();
process.exit(results.every(Boolean) ? 0 : 1);
