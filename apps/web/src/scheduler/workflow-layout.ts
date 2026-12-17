// A readable place for every node of a workflow (tests/wf-wires.test.mjs): columns left to right by how far a node is from the start, rows ordered so wires
// cross as little as they can, a gap that leaves the wires a channel between columns. A way back (an edge that closes a cycle) does not push a node to
// a later column; it is drawn around by wire-router.ts.
// With the size of the pane it is shown in, a long chain is folded into bands (rows of columns, one under the other) as many as make it largest on
// that pane: a wide pane keeps one band, a narrow or tall one folds more. The wire from a band's last column to the next band's first runs back
// between the bands (wire-router.ts draws it over/under).

export type LNode = { id: string; x: number; y: number; w: number; h: number; outs: string[] };   // outs: the exits in the order the node shows them
export type LEdge = { from: string; to: string; handle: string };

export const COLUMN_GAP = 120, ROW_GAP = 44, BAND_GAP = 110;
export type FoldView = { width: number; height: number };

// Nodes that touch or lie on one another (closer than `gap` in both directions).
export function crowded(nodes: Pick<LNode, 'id' | 'x' | 'y' | 'w' | 'h'>[], gap = 12): string[] {
  const hit: string[] = [];
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = nodes[i], b = nodes[j];
    if (Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w)) < gap && Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h)) < gap) hit.push(a.id, b.id);
  }
  return [...new Set(hit)];
}

export type Gaps = { column?: number; row?: number; band?: number };
export function arrange(nodes: LNode[], edges: LEdge[], view?: FoldView, gaps?: Gaps): Map<string, { x: number; y: number }> {
  const COLUMN = gaps?.column ?? COLUMN_GAP, ROW = gaps?.row ?? ROW_GAP, BAND = gaps?.band ?? BAND_GAP;
  const by = new Map(nodes.map(node => [node.id, node])), live = edges.filter(edge => by.has(edge.from) && by.has(edge.to) && edge.from !== edge.to);
  const out = new Map<string, LEdge[]>(), into = new Map<string, LEdge[]>();
  for (const edge of live) { (out.get(edge.from) ?? out.set(edge.from, []).get(edge.from)!).push(edge); (into.get(edge.to) ?? into.set(edge.to, []).get(edge.to)!).push(edge); }
  const exit = (edge: LEdge) => { const outs = by.get(edge.from)!.outs, at = outs.indexOf(edge.handle); return at < 0 ? 0 : at; };
  for (const list of out.values()) list.sort((a, b) => exit(a) - exit(b));

  // The edges that go back: found by walking from the nodes nothing leads into (in their saved order), then from whatever is left.
  const back = new Set<LEdge>(), state = new Map<string, 1 | 2>();
  const walk = (id: string) => {
    state.set(id, 1);
    for (const edge of out.get(id) ?? []) { const seen = state.get(edge.to); if (seen === 1) back.add(edge); else if (!seen) walk(edge.to); }
    state.set(id, 2);
  };
  const saved = [...nodes].sort((a, b) => a.x - b.x || a.y - b.y);
  for (const node of saved) if (!(into.get(node.id)?.length)) walk(node.id);
  for (const node of saved) if (!state.has(node.id)) walk(node.id);
  const ahead = live.filter(edge => !back.has(edge));

  // Columns: the longest way from a node nothing leads into.
  const column = new Map<string, number>(), indegree = new Map(nodes.map(node => [node.id, 0]));
  for (const edge of ahead) indegree.set(edge.to, indegree.get(edge.to)! + 1);
  const queue = nodes.filter(node => !indegree.get(node.id)).map(node => node.id);
  for (const id of queue) column.set(id, 0);
  for (let i = 0; i < queue.length; i++) for (const edge of ahead.filter(item => item.from === queue[i])) {
    column.set(edge.to, Math.max(column.get(edge.to) ?? 0, column.get(queue[i])! + 1));
    indegree.set(edge.to, indegree.get(edge.to)! - 1);
    if (!indegree.get(edge.to)) queue.push(edge.to);
  }
  for (const node of nodes) if (!column.has(node.id)) column.set(node.id, 0);
  const width = Math.max(...column.values(), 0) + 1;
  const columns: LNode[][] = Array.from({ length: width }, () => []);
  for (const node of [...nodes].sort((a, b) => a.y - b.y || a.x - b.x)) columns[column.get(node.id)!].push(node);

  // Rows: each column's nodes sit at the average height of what leads into them (their exits' heights), then the ones that overlap are pushed apart.
  const centre = new Map<string, number>(), exitY = (edge: LEdge) => { const node = by.get(edge.from)!, n = node.outs.length; return centre.get(node.id)! + (n > 1 ? (exit(edge) - (n - 1) / 2) * 20 : 0); };
  const stack = (list: LNode[], want: Map<string, number>) => {
    const sorted = [...list].sort((a, b) => (want.get(a.id) ?? 0) - (want.get(b.id) ?? 0)); let floor = -Infinity;
    const placed = sorted.map(node => { const top = Math.max((want.get(node.id) ?? 0) - node.h / 2, floor); floor = top + node.h + ROW; return top; });
    // the column as a whole sits where its nodes wanted to be
    const drift = sorted.reduce((sum, node, i) => sum + ((want.get(node.id) ?? 0) - (placed[i] + node.h / 2)), 0) / (sorted.length || 1);
    sorted.forEach((node, i) => centre.set(node.id, placed[i] + node.h / 2 + drift));
    columns[column.get(list[0].id)!] = sorted;
  };
  let y = 0; for (const node of columns[0]) { centre.set(node.id, y + node.h / 2); y += node.h + ROW; }
  for (let pass = 0; pass < 3; pass++) {
    for (let c = 1; c < width; c++) if (columns[c].length) {
      const want = new Map<string, number>();
      for (const node of columns[c]) { const heads = (into.get(node.id) ?? []).filter(edge => !back.has(edge) && column.get(edge.from)! < c); want.set(node.id, heads.length ? heads.reduce((sum, edge) => sum + exitY(edge), 0) / heads.length : centre.get(node.id) ?? 0); }
      stack(columns[c], want);
    }
    // a pass from the right: what a node leads to pulls it level, so a chain runs straight
    for (let c = width - 2; c >= 0; c--) if (columns[c].length) {
      const want = new Map<string, number>();
      for (const node of columns[c]) { const tails = (out.get(node.id) ?? []).filter(edge => !back.has(edge) && column.get(edge.to)! > c); want.set(node.id, tails.length ? tails.reduce((sum, edge) => sum + centre.get(edge.to)!, 0) / tails.length : centre.get(node.id) ?? 0); }
      stack(columns[c], want);
    }
  }

  // Columns left to right, each as wide as its widest node; the whole drawing keeps the top-left corner it had.
  const left = Math.min(...nodes.map(node => node.x)), topmost = Math.min(...nodes.map(node => node.y));
  const colW = columns.map(list => Math.max(0, ...list.map(node => node.w)));
  const colTop = columns.map(list => Math.min(...list.map(node => centre.get(node.id)! - node.h / 2)));
  const colBottom = columns.map(list => Math.max(...list.map(node => centre.get(node.id)! + node.h / 2)));
  // Bands: contiguous runs of columns no wider than `limit`.
  const bandsFor = (limit: number): number[][] => {
    const bands: number[][] = [[]]; let used = 0;
    for (let c = 0; c < columns.length; c++) {
      const need = (bands.at(-1)!.length ? COLUMN : 0) + colW[c];
      if (bands.at(-1)!.length && used + need > limit) { bands.push([c]); used = colW[c]; } else { bands.at(-1)!.push(c); used += need; }
    }
    return bands;
  };
  const sizeOf = (bands: number[][]) => {
    const widths = bands.map(band => band.reduce((sum, c, i) => sum + colW[c] + (i ? COLUMN : 0), 0));
    const heights = bands.map(band => Math.max(...band.map(c => colBottom[c])) - Math.min(...band.map(c => colTop[c])));
    return { width: Math.max(...widths), height: heights.reduce((sum, h) => sum + h, 0) + (bands.length - 1) * BAND, heights };
  };
  let bands = bandsFor(Infinity);
  if (view && view.width > 0 && view.height > 0 && columns.length > 1) {
    const total = sizeOf(bands).width, tries = new Map<string, number[][]>();
    for (let count = 1; count <= Math.min(columns.length, 12); count++) {
      let low = Math.max(...colW), high = total;
      while (low < high) { const mid = Math.floor((low + high) / 2); if (bandsFor(mid).length <= count) high = mid; else low = mid + 1; }
      const found = bandsFor(low); tries.set(found.map(band => band.join('.')).join('|'), found);
    }
    const zoomOf = (list: number[][]) => { const size = sizeOf(list); return Math.min(1, view.width * 0.9 / size.width, view.height * 0.9 / size.height); };
    const options = [...tries.values()].sort((a, b) => a.length - b.length), best = Math.max(...options.map(zoomOf));
    // the fewest bands that come within a tenth of the best: a fold only when it buys size
    bands = options.find(list => zoomOf(list) >= best * 0.9) ?? bands;
  }
  const places = new Map<string, { x: number; y: number }>(), heights = sizeOf(bands).heights; let bandY = topmost;
  bands.forEach((band, b) => {
    const top = Math.min(...band.map(c => colTop[c])); let x = left;
    for (const c of band) {
      for (const node of columns[c]) places.set(node.id, { x: Math.round(x), y: Math.round(centre.get(node.id)! - node.h / 2 - top + bandY) });
      x += colW[c] + COLUMN;
    }
    bandY += heights[b] + BAND;
  });
  return places;
}

// ---- top to bottom ----
// The workflow reads downwards: a node's exits are on its bottom edge, left to right, and the next node is below. The same arrangement as above, worked
// out turned on its side (a node's width and height swapped, ranks as the columns) and turned back, so a long chain folds into lanes side by side.
export const RANK_GAP = 80, SIBLING_GAP = 48, LANE_GAP = 110;
const turn = (node: LNode): LNode => ({ ...node, x: node.y, y: node.x, w: node.h, h: node.w });
export function arrangeDown(nodes: LNode[], edges: LEdge[], view?: FoldView): Map<string, { x: number; y: number }> {
  const at = arrange(nodes.map(turn), edges, view && { width: view.height, height: view.width }, { column: RANK_GAP, row: SIBLING_GAP, band: LANE_GAP });
  return new Map([...at].map(([id, place]) => [id, { x: place.y, y: place.x }]));
}

// Whether the saved places already read downwards: nearly every wire ends lower than it starts (a graph saved as a row does not, and is arranged again).
export function flowsDown(nodes: Pick<LNode, 'id' | 'x' | 'y' | 'h'>[], edges: LEdge[]): boolean {
  const by = new Map(nodes.map(node => [node.id, node])), live = edges.filter(edge => edge.from !== edge.to && by.has(edge.from) && by.has(edge.to));
  if (!live.length) return true;
  return live.filter(edge => by.get(edge.to)!.y >= by.get(edge.from)!.y + by.get(edge.from)!.h * 0.6).length >= live.length * 0.75;
}
