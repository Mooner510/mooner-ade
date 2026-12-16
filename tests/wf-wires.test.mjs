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
