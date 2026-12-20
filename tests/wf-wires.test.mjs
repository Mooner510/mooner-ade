// The workflow canvas: nodes arranged in columns, wires routed around nodes and apart from each other (apps/web/src/scheduler/workflow-layout.ts, wire-router.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { arrange, crowded, COLUMN_GAP } from '../apps/web/src/scheduler/workflow-layout.ts';
import { routeWires, pathOf, tidy, STUB } from '../apps/web/src/scheduler/wire-router.ts';

const node = (id, x, y, outs = ['out'], w = 200, h = 56 + (outs.length > 1 ? outs.length * 16 : 0)) => ({ id, x, y, w, h, outs });
const edge = (from, to, handle = 'out') => ({ from, to, handle });
// a branch of three exits that meet again, a skip over a column and a way back, the nodes dropped 200 apart
const messy = () => ({
  nodes: [node('start', 0, 0), node('fetch', 200, 0), node('pick', 400, 0, ['b1', 'b2', 'b3', 'else']), node('draft', 600, 0), node('patch', 610, 20), node('archive', 800, 140), node('review', 800, 0), node('notify', 1000, 0), node('end', 1200, 0, [])],
  edges: [edge('start', 'fetch'), edge('fetch', 'pick'), edge('pick', 'draft', 'b1'), edge('pick', 'patch', 'b2'), edge('pick', 'archive', 'b3'), edge('pick', 'notify', 'else'), edge('draft', 'review'), edge('patch', 'review'), edge('review', 'notify'), edge('review', 'fetch'), edge('archive', 'end'), edge('notify', 'end')]
});
const place = ({ nodes, edges }) => {
  const at = arrange(nodes, edges), placed = nodes.map(item => ({ ...item, ...at.get(item.id) }));
  const boxes = Object.fromEntries(placed.map(item => [item.id, { x: item.x, y: item.y, w: item.w, h: item.h }]));
  const wires = edges.map((item, i) => { const from = placed.find(n => n.id === item.from), to = placed.find(n => n.id === item.to), at = Math.max(0, from.outs.indexOf(item.handle)), n = from.outs.length;
    return { id: `e${i}`, from: item.from, to: item.to, sx: from.x + from.w, sy: from.y + from.h / 2 + (n > 1 ? (at - (n - 1) / 2) * 16 : 0), tx: to.x, ty: to.y + to.h / 2 }; });
  return { placed, boxes, wires, routes: routeWires(boxes, wires) };
};
const segs = points => points.slice(1).map((to, i) => ({ from: points[i], to }));
const inside = (p, b) => p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h;
const cuts = (s, b) => { const steps = Math.ceil(Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y) / 2); return Array.from({ length: steps + 1 }, (_, i) => ({ x: s.from.x + (s.to.x - s.from.x) * i / steps, y: s.from.y + (s.to.y - s.from.y) * i / steps })).some(p => inside(p, b)); };

test('crowded finds nodes on top of or touching one another', () => {
  assert.ok(crowded(messy().nodes).includes('draft') && crowded(messy().nodes).includes('patch'));
  assert.deepEqual(crowded([node('a', 0, 0), node('b', 320, 0), node('c', 0, 120)]), []);
});

test('arrange: no node touches another, columns follow the way forward, a way back does not make a column', () => {
  const graph = messy(), at = arrange(graph.nodes, graph.edges), placed = graph.nodes.map(item => ({ ...item, ...at.get(item.id) }));
  assert.deepEqual(crowded(placed, 16), []);
  const x = id => at.get(id).x;
  for (const item of graph.edges) if (!(item.from === 'review' && item.to === 'fetch')) assert.ok(x(item.to) >= x(item.from) + 200 + COLUMN_GAP, `${item.from} -> ${item.to} goes right`);
  assert.equal(x('draft'), x('patch'));
  assert.ok(x('review') > x('draft'), 'review comes after both branches');
  assert.ok(x('notify') > x('review'));
});

test('arrange keeps a branch\'s exits in the order the node shows them (top to bottom)', () => {
  const graph = messy(), at = arrange(graph.nodes, graph.edges);
  assert.ok(at.get('draft').y < at.get('patch').y && at.get('patch').y < at.get('archive').y);
});

test('arrange is stable: a graph that is already arranged stays', () => {
  const graph = messy(), once = arrange(graph.nodes, graph.edges);
  const again = arrange(graph.nodes.map(item => ({ ...item, ...once.get(item.id) })), graph.edges);
  assert.deepEqual([...again], [...once]);
});

test('wires: none runs through a node that is not its end, and none shares a stretch with another', () => {
  const { boxes, wires, routes } = place(messy());
  assert.equal(routes.size, wires.length);
  for (const wire of wires) for (const [id, box] of Object.entries(boxes)) if (id !== wire.from && id !== wire.to) assert.ok(!segs(routes.get(wire.id).points).some(s => cuts(s, box)), `${wire.id} (${wire.from} -> ${wire.to}) crosses ${id}`);
  for (const wire of wires) for (const id of [wire.from, wire.to]) assert.ok(!segs(routes.get(wire.id).points).some(s => cuts(s, boxes[id])), `${wire.id} runs through its own ${id}`);
  // the first and last 22px of a wire may be shared with the wires that leave or enter at the same handle
  const lines = wires.flatMap(wire => { const list = segs(routes.get(wire.id).points); return list.map((s, i) => { const vertical = s.from.x === s.to.x, lo = Math.min(s.from.x + s.from.y, s.to.x + s.to.y), hi = Math.max(s.from.x + s.from.y, s.to.x + s.to.y);
    return { id: wire.id, vertical, at: vertical ? s.from.x : s.from.y, a: !vertical && i === 0 ? lo + STUB : lo, b: !vertical && i === list.length - 1 ? hi - STUB : hi }; }); });
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) { const p = lines[i], q = lines[j];
    if (p.id !== q.id && p.vertical === q.vertical && Math.abs(p.at - q.at) < 4) assert.ok(Math.min(p.b, q.b) - Math.max(p.a, q.a) <= 6, `${p.id} and ${q.id} share a stretch`); }
});

test('wires: a way back leaves to the right, goes round and enters from the left', () => {
  const { wires, routes } = place(messy()), back = wires[9], points = routes.get(back.id).points;
  assert.deepEqual(points[0], { x: back.sx, y: back.sy });
  assert.deepEqual(points.at(-1), { x: back.tx, y: back.ty });
  assert.ok(points[1].x > back.sx && points.at(-2).x < back.tx, 'out to the right, in from the left');
  assert.ok(points.length >= 6, 'over or under');
});

test('wires: a skip over a column goes round the node in the way', () => {
  const nodes = [node('a', 0, 0), node('b', 320, 0), node('c', 640, 0)], edges = [edge('a', 'b'), edge('b', 'c'), edge('a', 'c')];
  const { boxes, wires, routes } = place({ nodes, edges });
  assert.ok(!segs(routes.get(wires[2].id).points).some(s => cuts(s, boxes.b)));
});

test('wires: the same input gives the same wires', () => {
  const one = place(messy()), two = place(messy());
  assert.deepEqual([...one.routes], [...two.routes]);
});

test('tidy and pathOf', () => {
  assert.deepEqual(tidy([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 4 }]), [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 4 }]);
  assert.equal(pathOf([{ x: 0, y: 0 }, { x: 20, y: 0 }]), 'M0,0 L20,0');
  assert.match(pathOf([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }]), /^M0,0 L12,0 Q20,0 20,8 L20,20$/);
});

// ---- a long chain folded into bands to fit the pane ----
const chain = (count = 11) => ({
  nodes: Array.from({ length: count }, (_, i) => node(`n${i}`, i * 340, 0)),
  edges: Array.from({ length: count - 1 }, (_, i) => edge(`n${i}`, `n${i + 1}`))
});
const placeIn = (graph, view) => { const at = arrange(graph.nodes, graph.edges, view); return graph.nodes.map(item => ({ ...item, ...at.get(item.id) })); };
const span = list => ({ w: Math.max(...list.map(n => n.x + n.w)) - Math.min(...list.map(n => n.x)), h: Math.max(...list.map(n => n.y + n.h)) - Math.min(...list.map(n => n.y)) });

test('arrange with a pane: a wide pane keeps one row, a narrow one folds the chain into bands and nothing overlaps', () => {
  const graph = chain(), plain = placeIn(graph), wide = placeIn(graph, { width: 6000, height: 500 }), narrow = placeIn(graph, { width: 700, height: 1000 });
  assert.deepEqual(wide.map(n => [n.x, n.y]), plain.map(n => [n.x, n.y]), 'enough room: the same as without a pane');
  assert.ok(span(plain).w > 3000 && span(plain).h < 100, 'the plain chain is one long strip');
  assert.ok(span(narrow).w <= 700 && span(narrow).h > span(plain).h, 'folded: narrower, taller');
  assert.deepEqual(crowded(narrow, 16), []);
  // bands run in order: a later node never sits in an earlier band's rows
  const rowOf = id => narrow.find(n => n.id === id).y;
  for (let i = 1; i < 11; i++) assert.ok(rowOf(`n${i}`) >= rowOf(`n${i - 1}`), `n${i} is not above n${i - 1}`);
});

test('arrange with a pane: the fold buys size, so a pane the strip already fits in is not folded for nothing', () => {
  const graph = chain(4), strip = span(placeIn(graph));
  const at = placeIn(graph, { width: strip.w + 100, height: strip.h + 100 });
  assert.equal(new Set(at.map(n => n.y)).size, 1, 'one band');
});

test('wires of a folded chain: every wire runs around the nodes, also the ones that go back to the next band', () => {
  const graph = chain(), placed = placeIn(graph, { width: 900, height: 900 });
  const boxes = Object.fromEntries(placed.map(item => [item.id, { x: item.x, y: item.y, w: item.w, h: item.h }]));
  const wires = graph.edges.map((item, i) => { const from = placed.find(n => n.id === item.from), to = placed.find(n => n.id === item.to);
    return { id: `e${i}`, from: item.from, to: item.to, sx: from.x + from.w, sy: from.y + from.h / 2, tx: to.x, ty: to.y + to.h / 2 }; });
  const routes = routeWires(boxes, wires);
  assert.equal(routes.size, wires.length);
  for (const wire of wires) for (const [id, box] of Object.entries(boxes)) if (id !== wire.from && id !== wire.to) assert.ok(!segs(routes.get(wire.id).points).some(s => cuts(s, box)), `${wire.id} runs through ${id}`);
});

// ---- top to bottom ----
import { arrangeDown, flowsDown } from '../apps/web/src/scheduler/workflow-layout.ts';
import { routeWiresDown } from '../apps/web/src/scheduler/wire-router.ts';
const down = (graph, view) => { const at = arrangeDown(graph.nodes, graph.edges, view); return graph.nodes.map(item => ({ ...item, ...at.get(item.id) })); };

test('arrangeDown: every wire runs downwards, the branches of a node sit side by side in the order of its exits, nothing overlaps', () => {
  const graph = messy(), placed = down(graph), at = id => placed.find(item => item.id === id);
  assert.deepEqual(crowded(placed, 16), []);
  for (const item of graph.edges) if (!(item.from === 'review' && item.to === 'fetch')) assert.ok(at(item.to).y >= at(item.from).y + at(item.from).h, `${item.from} -> ${item.to} goes down`);
  assert.ok(at('draft').x < at('patch').x && at('patch').x < at('archive').x, 'exits left to right');
});

test('arrangeDown with a pane: a tall narrow pane keeps a chain in one lane, a wide short one folds it into lanes side by side', () => {
  const graph = { nodes: Array.from({ length: 10 }, (_, i) => node(`n${i}`, 0, i * 120)), edges: Array.from({ length: 9 }, (_, i) => edge(`n${i}`, `n${i + 1}`)) };
  const tall = down(graph, { width: 400, height: 3000 }), wide = down(graph, { width: 2400, height: 500 });
  assert.equal(new Set(tall.map(n => n.x)).size, 1, 'one lane');
  assert.ok(new Set(wide.map(n => n.x)).size > 1, 'folded into lanes');
  assert.deepEqual(crowded(wide, 16), []);
});

test('flowsDown tells a graph saved as a row (the old layout) from one that already reads downwards', () => {
  const row = chain(5), column = { nodes: Array.from({ length: 5 }, (_, i) => node(`n${i}`, 0, i * 150)), edges: row.edges };
  assert.equal(flowsDown(row.nodes, row.edges), false);
  assert.equal(flowsDown(column.nodes, column.edges), true);
  assert.equal(flowsDown([], []), true);
});

test('wires of a graph that reads downwards leave at the bottom and enter at the top, and go around the nodes between', () => {
  const graph = chain(6), placed = down(graph, { width: 500, height: 1400 });
  const boxes = Object.fromEntries(placed.map(item => [item.id, { x: item.x, y: item.y, w: item.w, h: item.h }]));
  const wires = graph.edges.map((item, i) => { const from = placed.find(n => n.id === item.from), to = placed.find(n => n.id === item.to);
    return { id: `e${i}`, from: item.from, to: item.to, sx: from.x + from.w / 2, sy: from.y + from.h, tx: to.x + to.w / 2, ty: to.y }; });
  const routes = routeWiresDown(boxes, wires);
  for (const wire of wires) {
    const points = routes.get(wire.id).points;
    assert.deepEqual([points[0].x, points[0].y, points.at(-1).x, points.at(-1).y], [wire.sx, wire.sy, wire.tx, wire.ty], 'ends where the handles are');
    assert.ok(points[1].y >= points[0].y, 'leaves downwards');
    for (const [id, box] of Object.entries(boxes)) if (id !== wire.from && id !== wire.to) assert.ok(!segs(points).some(s => cuts(s, box)), `${wire.id} runs through ${id}`);
  }
});

test('a wire between handles a few pixels out of line runs straight instead of making a small step, also on a graph that reads downwards', () => {
  const near = routeWires({ a: { x: 0, y: 0, w: 200, h: 60 }, b: { x: 320, y: 3, w: 200, h: 60 } }, [{ id: 'w', from: 'a', to: 'b', sx: 200, sy: 30, tx: 320, ty: 33 }]).get('w').points;
  assert.equal(near.length, 2, 'two points: a straight line');
  assert.equal(near[0].y, near[1].y);
  const farther = routeWires({ a: { x: 0, y: 0, w: 200, h: 60 }, b: { x: 320, y: 40, w: 200, h: 60 } }, [{ id: 'w', from: 'a', to: 'b', sx: 200, sy: 30, tx: 320, ty: 70 }]).get('w').points;
  assert.ok(farther.length > 2, 'a real offset still steps');
  // top to bottom: nodes of width 200 and 201 have their centres half a pixel apart (after rounding, one pixel)
  const down = routeWiresDown({ a: { x: 0, y: 0, w: 200, h: 60 }, b: { x: -1, y: 140, w: 202, h: 60 } }, [{ id: 'w', from: 'a', to: 'b', sx: 100, sy: 60, tx: 103, ty: 140 }]).get('w').points;
  assert.equal(down.length, 2);
  assert.equal(down[0].x, down[1].x, 'vertical');
});
