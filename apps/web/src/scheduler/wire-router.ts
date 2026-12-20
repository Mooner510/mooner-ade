// Wires of the workflow canvas, drawn so they can be followed: right-angled, never through a node that is not their own end, and not running along
// another wire. Pure functions (tests/wf-wires.test.mjs); WorkflowEditor.tsx feeds them the nodes' boxes and the handles' places.
//
// A wire leaves its source to the right and enters its target from the left. Between the two it takes the cheapest of a few shapes:
//   straight or one step   S ─ x ─ T          (a vertical channel at x)
//   over or under          S ─ x1 ┐ track ┌ x2 ─ T   (back to an earlier node, or past nodes that stand in the way)
// "Cheapest" is the length plus a charge per bend, and a heavy one for each node it would cross and each stretch it would share with a wire that is
// already placed. Short wires are placed first so long ones go around them.

export type Box = { x: number; y: number; w: number; h: number };
export type Pt = { x: number; y: number };
export type Wire = { id: string; from: string; to: string; sx: number; sy: number; tx: number; ty: number; label?: boolean };
export type Route = { points: Pt[]; label: Pt };

export const STUB = 22;      // how far a wire runs straight out of / into a node before it turns
const LANE = 9;              // the distance between wires that run side by side
const CLEAR = 10;            // how far a wire keeps from a node that is not its own
const BEND = 18, HIT = 100000, SHARE = 20000;
const STRAIGHT = 8;          // a step this small between two handles is not drawn: the wire runs straight

type Seg = { vertical: boolean; at: number; from: number; to: number };
const segsOf = (points: Pt[]): Seg[] => points.slice(1).map((to, i) => {
  const from = points[i]; return from.x === to.x ? { vertical: true, at: from.x, from: Math.min(from.y, to.y), to: Math.max(from.y, to.y) } : { vertical: false, at: from.y, from: Math.min(from.x, to.x), to: Math.max(from.x, to.x) };
});
const crosses = (seg: Seg, box: Box, pad: number) => seg.vertical
  ? seg.at > box.x - pad && seg.at < box.x + box.w + pad && seg.to > box.y - pad && seg.from < box.y + box.h + pad
  : seg.at > box.y - pad && seg.at < box.y + box.h + pad && seg.to > box.x - pad && seg.from < box.x + box.w + pad;
const shares = (a: Seg, b: Seg) => a.vertical === b.vertical && Math.abs(a.at - b.at) < 4 && Math.min(a.to, b.to) - Math.max(a.from, b.from) > 6;
// A wire's own stretch: without the first and last STUB, which wires that start or end at the same handle share.
const core = (segs: Seg[]): Seg[] => segs.map((seg, i) => seg.vertical ? seg : { ...seg, from: i === 0 ? seg.from + STUB : seg.from, to: i === segs.length - 1 ? seg.to - STUB : seg.to }).filter(seg => seg.to - seg.from > 0);
const length = (points: Pt[]) => points.slice(1).reduce((sum, to, i) => sum + Math.abs(to.x - points[i].x) + Math.abs(to.y - points[i].y), 0);
// The same line without the steps that go nowhere (equal points, a point in the middle of a straight run).
export function tidy(points: Pt[]): Pt[] {
  const kept = points.filter((p, i) => i === 0 || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
  return kept.filter((p, i) => i === 0 || i === kept.length - 1 || !((kept[i - 1].x === p.x && p.x === kept[i + 1].x) || (kept[i - 1].y === p.y && p.y === kept[i + 1].y)));
}

export function routeWires(boxes: Record<string, Box>, wires: Wire[]): Map<string, Route> {
  const routes = new Map<string, Route>(), used: Seg[] = [], ids = Object.keys(boxes);
  const top = Math.min(...ids.map(id => boxes[id].y), 0), bottom = Math.max(...ids.map(id => boxes[id].y + boxes[id].h), 0);
  for (const wire of [...wires].sort((a, b) => Math.abs(a.tx - a.sx) + Math.abs(a.ty - a.sy) - Math.abs(b.tx - b.sx) - Math.abs(b.ty - b.sy))) {
    const { sx, sy, tx, ty } = wire, S = { x: sx, y: sy }, T = { x: tx, y: ty };
    const others = ids.filter(id => id !== wire.from && id !== wire.to).map(id => boxes[id]), own = [boxes[wire.from], boxes[wire.to]].filter(Boolean);
    const price = (points: Pt[]) => {
      const segs = segsOf(points); let cost = length(points) + BEND * (points.length - 2);
      for (const seg of segs) {
        for (const box of others) if (crosses(seg, box, CLEAR)) cost += HIT;
        for (const box of own) if (crosses(seg, box, 0)) cost += HIT;
      }
      for (const seg of core(segs)) for (const other of used) if (shares(seg, other)) cost += SHARE;
      return cost;
    };
    let best: { points: Pt[]; cost: number } | null = null;
    const offer = (points: Pt[]) => { const kept = tidy(points), cost = price(kept); if (!best || cost < best.cost) best = { points: kept, cost }; };
    // staged: the plain shapes first, the lanes and tracks that keep wires apart only when the plain ones are in the way
    for (const stage of [{ lanes: 1, tracks: 8 }, { lanes: 4, tracks: 16 }, { lanes: 8, tracks: 40 }]) {
      const out = Array.from({ length: stage.lanes }, (_, k) => sx + STUB + k * LANE), into = Array.from({ length: stage.lanes }, (_, k) => tx - STUB - k * LANE);
      if (tx > sx && sy === ty) offer([S, T]);
      if (tx > sx + 2 * STUB) for (const x of [...out, ...into, (sx + tx) / 2]) if (x > sx && x < tx) offer([S, { x, y: sy }, { x, y: ty }, T]);
      const wanted = new Set<number>([sy, ty, top - 28, bottom + 28]);
      for (const box of Object.values(boxes)) { wanted.add(box.y - 16); wanted.add(box.y + box.h + 16); }
      const tracks = [...wanted].sort((a, b) => Math.abs(a - (sy + ty) / 2) - Math.abs(b - (sy + ty) / 2)).slice(0, stage.tracks)
        .flatMap(y => [0, 1, -1, 2, -2, 3, -3].slice(0, stage.lanes > 1 ? 7 : 1).map(k => Math.round(y + k * LANE)));
      for (const x1 of out) for (const x2 of into) for (const y of tracks) offer([S, { x: x1, y: sy }, { x: x1, y }, { x: x2, y }, { x: x2, y: ty }, T]);
      if (best && (best as { cost: number }).cost < SHARE) break;
    }
    let points = (best as { points: Pt[] } | null)?.points ?? [S, T];
    // Two handles a few pixels out of line (nodes of an odd and an even width, a chain that is off by a rounding) would draw a small step in the middle of an
    // otherwise straight wire: within a handle's own size it runs straight, at the middle height of the two.
    if (points.length === 4 && points[1].y === sy && points[2].y === ty && points[1].x === points[2].x && Math.abs(sy - ty) <= STRAIGHT && tx > sx) {
      const mid = Math.round((sy + ty) / 2); points = [{ x: sx, y: mid }, { x: tx, y: mid }];
    }
    // the label sits in the middle of the longest stretch
    const segs = segsOf(points); let long = 0;
    segs.forEach((seg, i) => { if (seg.to - seg.from > segs[long].to - segs[long].from) long = i; });
    const mid = segs[long] ?? { vertical: false, at: sy, from: sx, to: tx };
    routes.set(wire.id, { points, label: mid.vertical ? { x: mid.at, y: (mid.from + mid.to) / 2 } : { x: (mid.from + mid.to) / 2, y: mid.at } });
    used.push(...core(segs));
  }
  return routes;
}

// The same wires for a graph that reads top to bottom: a wire leaves its source at the bottom and enters its target from above. Worked out turned on its
// side (x and y swapped, so "right" is "down") and turned back.
export function routeWiresDown(boxes: Record<string, Box>, wires: Wire[]): Map<string, Route> {
  const turned = Object.fromEntries(Object.entries(boxes).map(([id, box]) => [id, { x: box.y, y: box.x, w: box.h, h: box.w }]));
  const routes = routeWires(turned, wires.map(wire => ({ ...wire, sx: wire.sy, sy: wire.sx, tx: wire.ty, ty: wire.tx })));
  return new Map([...routes].map(([id, route]) => [id, { points: route.points.map(p => ({ x: p.y, y: p.x })), label: { x: route.label.y, y: route.label.x } }]));
}

// An SVG path through the points with rounded corners.
export function pathOf(points: Pt[], radius = 8): string {
  if (points.length < 2) return '';
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1];
    const r = Math.min(radius, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2);
    const step = (p: Pt, q: Pt, by: number) => { const n = Math.hypot(q.x - p.x, q.y - p.y) || 1; return { x: q.x + (p.x - q.x) / n * by, y: q.y + (p.y - q.y) / n * by }; };
    const before = step(a, b, r), after = step(c, b, r);
    d += ` L${before.x},${before.y} Q${b.x},${b.y} ${after.x},${after.y}`;
  }
  const last = points[points.length - 1];
  return `${d} L${last.x},${last.y}`;
}
