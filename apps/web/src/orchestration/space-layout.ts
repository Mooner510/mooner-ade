// The canvas view's geometry (Space.tsx) as plain functions, so it is tested without a screen (tests/orch-space-layout.test.mjs):
// where each unit stands around the orchestrator, how tall a unit is before it is drawn, and the right-angled wires between them.
export const UNIT_W = 324, CORE_W = 296, REACH = 72, GUTTER = 40, ROW_GAP = 24, SLIM_GAP = 10, COLUMN_H = 760;
// The height of a unit's head line, where its wire comes in; one trunk leaves the orchestrator at the same height on each side.
export const PORT_Y = 16, TRUNK = 44, BUS = 36, OVER = 20;
export const CORE_ID = 'core', LIGHTS_ID = 'lights', QUEUE_ID = 'queue', DONE_ID = 'done', RETIRED_ID = 'retired';

export type Point = { x: number; y: number };
export type Box = Point & { w: number; h: number };
export type Side = 'left' | 'right';
// `need`: a decision, a question or something to do waits on the user; `fresh`: a result came back and waits to be checked; `stop`: stuck.
export type UnitState = 'need' | 'fresh' | 'stop' | 'run' | 'wait' | 'done';
// `slim`: a unit drawn small (its head line only, or a head and one row); slim units of one `group` stack close.
// `pile`: a unit that hangs under the racks of its first column (the queue, the ended work, the retired runners): the column is centred on its racks
// alone, so a pile that grows or shrinks moves no rack.
// `section`: 'done'이면 다 완료된 러너 칸(space-racks.ts settledRack). 오른쪽에서 진행 칸 아래에 따로 선다.
export type Slot = { id: string; side: Side; h: number; slim?: boolean; group?: string; pile?: boolean; section?: 'done' };
// 러너 칸은 랙들을 감싸는 상자: 위쪽 이름표 자리(HEAD)와 안 여백(PAD). 두 칸 사이에는 위 상자의 아래 여백, 틈, 아래 상자의 이름표 자리가 들어간다.
// 줄기(TRUNK)는 상자 왼쪽 바깥(REACH - PAD보다 안쪽)에서 내려가 상자 테두리를 타지 않는다.
export const SECTION_HEAD = 28, SECTION_PAD = 12, SECTION_GAP = SECTION_PAD + ROW_GAP + SECTION_HEAD;

const HEAD = 28, EDGE = 2;
// The heights CSS gives the units (space-unit.css fixes every line's height, so these are exact): the layout needs them before the first paint.
// A runner's rack, like the front of a rack unit: an engraved head (its number, its folder), an engraved nameplate (agent, model), a display window with what
// changes (its state, the work it holds now, the steps as a row of dots, its last output), the buttons under it when there is something to press, then its
// bays (what is next, what it did before; ROWS at most before "+N"). Crowded: the display has the state and the work's title only.
export const RACK_HEAD = 34, PLATE = 20, LINE = 30, LINES_PAD = 6, ROWS = 3;
export const DISP_WRAP = 16, DISP_FRAME = 14, STATUS = 18, FACTS = 16, TITLE = 22, SUB = 18, DOTS = 12, OUT = 18, EMPTY = 18, KEYS = 34;
export const SLIM_H = EDGE + HEAD;
export const rowsOf = (crowded: boolean) => crowded ? 1 : ROWS;
// `work`: it holds a piece of work now; `steps`: the row of step dots; `out`: the last output's row (kept while it works); `keys`: buttons to press; `lines`: bays.
// `title`: 긴 제목을 접어 표시창이 늘어난 만큼(titleHeight), `extra`: 베이가 늘어난 만큼(bayHeight)을 더한다.
export type RackShape = { crowded: boolean; work: boolean; steps?: boolean; out?: boolean; keys?: boolean; lines: number; title?: number; extra?: number };
// 표시창: 첫 줄은 러너 상태와 시각, 맨 아랫줄은 비용·턴 같은 수치(늘 있다), 그 사이에 지금 작업.
export const displayHeight = (shape: RackShape) => DISP_FRAME + STATUS + FACTS + (shape.work ? shape.title ?? 0 : 0) + (shape.crowded ? TITLE + (shape.out ? OUT : 0) : shape.work ? TITLE + SUB + (shape.steps ? DOTS : 0) + (shape.out ? OUT : 0) : EMPTY + (shape.out ? OUT : 0));
export const rackHeight = (shape: RackShape) => EDGE + RACK_HEAD + PLATE + DISP_WRAP + displayHeight(shape) + (shape.keys && !shape.crowded ? KEYS : 0) + shape.lines * LINE + (shape.extra ?? 0) + LINES_PAD;
// 긴 제목: `wrap`줄로 접고(두 줄까지), `under`면 상태·시간·버튼을 제목 아래 줄로 내린다. 둘 다 없으면 지금처럼 한 줄.
export type Fit = { wrap?: number; under?: boolean };
export const BAY = 26, BAY_TEXT = 18, BAY_UNDER = 22, DISP_TEXT = 20, DISP_UNDER = 20, ROW_TEXT = 14;
export const bayHeight = (fit: Fit = {}) => fit.wrap ? EDGE + 6 + fit.wrap * BAY_TEXT + (fit.under ? BAY_UNDER : 0) : BAY;
// 표시창의 제목 칸이 한 줄(TITLE)보다 늘어난 만큼.
export const titleHeight = (fit: Fit = {}) => fit.wrap ? fit.wrap * DISP_TEXT + 2 - TITLE + (fit.under ? DISP_UNDER : 0) : 0;
// 열에 몇 대씩 넣을지 정하는 기준 높이: 랙 하나가 조금 커지거나 작아져도 다른 열로 넘어가지 않게, 실제 높이가 아니라 이 값으로 센다.
export const nominalHeight = (crowded: boolean) => rackHeight({ crowded, work: true, steps: true, out: true, lines: 1 });
// A unit of lines only (the work no runner holds).
export const listHeight = (lines: number, extra = 0) => EDGE + RACK_HEAD + lines * LINE + extra + LINES_PAD;
// The orchestrator's unit: its head, its display, its row of lights.
// 오케스트레이터: 각인 머리줄, 표시창(일하는 러너·작업·내 차례·대기열·진행 줄), 번호가 새겨진 러너 표시등 줄.
export const CORE_SCREEN = 132, CORE_H = EDGE + 30 + 20 + CORE_SCREEN + 28;
// 진행 줄(한 줄 ROW_TEXT, 사이 4px) 세 줄이 표시창에 들어간다: 제목을 접어 그보다 길어지면 그만큼 오케스트레이터가 아래로 늘어난다.
export const CORE_ROWS = 3 * ROW_TEXT + 2 * 4;
export const coreGrow = (lines: number[]) => Math.max(0, lines.reduce((sum, count) => sum + count * ROW_TEXT, 0) + Math.max(0, lines.length - 1) * 4 - CORE_ROWS);
// 러너 표시등 판: 오케스트레이터 바로 아래, 한 줄에 LIGHTS_ROW개씩(번호 순, 종료된 러너는 꺼진 등으로 자리를 지킨다).
export const LIGHTS_ROW = 12, LIGHT_LINE = 30;
export const lightsHeight = (count: number) => EDGE + RACK_HEAD + Math.max(1, Math.ceil(count / LIGHTS_ROW)) * LIGHT_LINE + 8;

// How many racks before the screen counts as crowded (every rack is then drawn small).
export const CROWD = 8;
export type Rack = { id: string; born: number; h: number; settled?: boolean };
// 같은 때 만든 러너는 이름 속 번호 순서로(r2가 r10보다 앞).
const byBorn = (a: Rack, b: Rack) => a.born - b.born || a.id.localeCompare(b.id, undefined, { numeric: true });
// The units in the order they stand: the runners' racks on the right by when their runner was made (a new one at the end), under the first column the line of
// the retired runners; on the left what has not started yet (the queue) and the work that ended with no runner. A pile changes no rack's place.
export function plan(racks: Rack[], crowded: boolean, more: { queue?: number; done?: number; retired?: number; lights?: number } = {}): Slot[] {
  const slots: Slot[] = [...racks].sort(byBorn).map(rack => ({ id: rack.id, side: 'right', h: rack.h, slim: crowded, group: 'rack', ...(rack.settled && { section: 'done' as const }) }));
  if (more.queue) slots.push({ id: QUEUE_ID, side: 'left', h: more.queue, group: 'queue', pile: true });
  if (more.done) slots.push({ id: DONE_ID, side: 'left', h: more.done, group: 'done', pile: true });
  if (more.retired) slots.push({ id: RETIRED_ID, side: 'right', h: more.retired, slim: true, group: 'retired', pile: true, section: 'done' });
  if (more.lights) slots.push({ id: LIGHTS_ID, side: 'left', h: more.lights, group: 'lights', pile: true });
  return slots;
}

const gapOf = (above: Slot, below: Slot) => above.slim && below.slim && above.group === below.group ? SLIM_GAP : ROW_GAP;
const tall = (slots: Slot[]) => slots.reduce((sum, slot, index) => sum + slot.h + (index ? gapOf(slots[index - 1]!, slot) : 0), 0);
// `most`: no more columns than that; the last one then runs on down. `each`: how many go in a column, by count and not by height, so a rack whose height
// changes stays in its column and only moves the racks under it.
function columns(slots: Slot[], columnH: number, most = Infinity, each?: number): Slot[][] {
  const out: Slot[][] = [];
  for (const slot of slots) {
    const last = out[out.length - 1];
    const full = last && (each ? last.length >= each : tall([...last, slot]) > columnH);
    if (!last || (out.length < most && full)) out.push([slot]); else last.push(slot);
  }
  return out;
}
// 두 열로 나눌 지점 하나: 번호 순서대로 앞은 첫 열(더미가 그 아래), 뒤는 둘째 열. 두 열 높이 합이 가장 비슷한 곳을 고르되,
// 전에 고른 지점이 그보다 SPLIT_SLACK 안쪽으로만 나쁘면 그대로 둔다: 랙 높이가 조금 바뀔 때마다 랙이 열을 오가지 않게.
export const SPLIT_SLACK = 48;
function balance(racks: Slot[], piles: Slot[], before?: number): number {
  const cost = (at: number) => Math.abs(tall([...racks.slice(0, at), ...piles]) - tall(racks.slice(at)));
  let best = 1;
  for (let at = 2; at < racks.length; at++) if (cost(at) < cost(best)) best = at;
  return before !== undefined && before >= 1 && before < racks.length && cost(before) <= cost(best) + SPLIT_SLACK ? before : best;
}
function stack(column: Slot[], x: number, top: number, out: Record<string, Point>) {
  let y = top;
  column.forEach((slot, index) => { out[slot.id] = { x, y: Math.round(y) }; y += slot.h + (column[index + 1] ? gapOf(slot, column[index + 1]!) : 0); });
}

// The orchestrator in the middle, the units in columns on both sides, the first of a side nearest to it; the order of `slots` is the order down a
// column. Every column starts level with the orchestrator's top, and the piles hang under the racks of the first column.
// `grow`: 오케스트레이터가 아래로 늘어난 만큼. 윗선은 그대로 두어 진행 줄이 접혀도 랙이 움직이지 않고, 표시등 판만 내려간다.
// `splits`: 칸마다 전에 고른 두 열 나눔 지점(읽고 새로 고른 값을 적는다).
export function arrange(slots: Slot[], coreH = CORE_H, columnH = COLUMN_H, most = Infinity, each?: number, grow = 0, splits: Record<string, number> = {}): Record<string, Point> {
  const out: Record<string, Point> = { [CORE_ID]: { x: -CORE_W / 2, y: Math.round(-coreH / 2) } };
  // 표시등 판은 열에 끼지 않고 오케스트레이터 바로 아래에 붙는다.
  if (slots.some(slot => slot.id === LIGHTS_ID)) out[LIGHTS_ID] = { x: -CORE_W / 2, y: Math.round(coreH / 2) + grow + ROW_GAP };
  slots = slots.filter(slot => slot.id !== LIGHTS_ID);
  for (const side of ['left', 'right'] as const) {
    const own = slots.filter(slot => slot.side === side);
    // 오른쪽은 진행 칸(오케스트레이터 윗선에서 시작)과 그 아래 완료 칸: 확인할 러너가 첫 화면에 먼저 보이고, 칸마다 열 나눔을 따로 한다.
    let top = Math.round(-coreH / 2);
    for (const group of side === 'right' ? [own.filter(slot => !slot.section), own.filter(slot => slot.section)] : [own]) {
      if (!group.length) continue;
      // 더미(쉬는 러너·끝난 작업·질문)는 새 열로 넘기지 않고 첫 열의 작업 아래에 둔다: 바깥 열로 가면 선이 첫 열을 빙 돌아 점선 상자처럼 보이고, 화면 맞춤에서 잘린다.
      const piles = group.filter(slot => slot.pile), racks = group.filter(slot => !slot.pile), key = `${side}:${group[0]!.section ?? 'live'}`;
      let all: Slot[][];
      // 두 열까지인 오른쪽은 한 화면 높이를 넘는 칸만 두 열로, 두 열의 높이가 고르게 나눈다(첫 열 아래가 비지 않게).
      if (side === 'right' && most === 2 && racks.length > 1 && tall(group) > columnH) {
        const at = balance(racks, piles, splits[key]);
        splits[key] = at;
        all = [racks.slice(0, at), racks.slice(at)];
      } else {
        delete splits[key];
        all = columns(racks, columnH, most, side === 'right' ? each : undefined);
      }
      if (piles.length) { if (all[0]) all[0].push(...piles); else all.push(piles); }
      all.forEach((column, index) => {
        const x = side === 'right' ? CORE_W / 2 + REACH + index * (UNIT_W + GUTTER) : -(CORE_W / 2 + REACH) - UNIT_W - index * (UNIT_W + GUTTER);
        // 칸의 모든 열이 같은 윗선에서 시작한다: 랙이 많아 길어져도 첫 화면에 오케스트레이터·대기열·첫 랙이 함께 보이고, 아래로 스크롤해 이어 본다.
        stack(column, x, top, out);
      });
      top = Math.max(...all.map(column => top + tall(column))) + SECTION_GAP;
    }
  }
  return out;
}

// How tall a column may grow for a screen of `room` (its size in pixels): one column when everything fits at `least` (the smallest zoom the screen is
// fitted at); otherwise a column is one screen tall at that zoom, whatever the number of racks, so a new rack only ever adds to the end of the last column.
export const ONE_COLUMN = 1_000_000;
export function columnFor(slots: Slot[], coreH: number, room: { w: number; h: number }, least = 0.75): number {
  const at = arrange(slots, coreH, ONE_COLUMN), boxes = [{ ...at[CORE_ID]!, w: CORE_W, h: coreH }, ...slots.map(slot => ({ ...at[slot.id]!, w: UNIT_W, h: slot.h }))];
  const width = Math.max(...boxes.map(box => box.x + box.w)) - Math.min(...boxes.map(box => box.x)), height = Math.max(...boxes.map(box => box.y + box.h)) - Math.min(...boxes.map(box => box.y));
  // 한 열로 다 들어오면 한 열, 아니면 화면 높이 한 장만큼씩: 러너 수가 바뀌어도 열을 다시 나누지 않는다.
  return Math.min(room.w / width, room.h / height) >= least ? ONE_COLUMN : Math.max(480, Math.floor(room.h / least));
}
// How many racks go in a column of `columnH` (one column: all of them), counted with the nominal height.
export const perColumn = (columnH: number, crowded: boolean) => columnH >= ONE_COLUMN ? undefined : Math.max(1, Math.floor((columnH + SLIM_GAP) / (nominalHeight(crowded) + (crowded ? SLIM_GAP : ROW_GAP))));

const overlaps = (a: Box, b: Box, margin: number) => a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin;
// The units the user moved keep their place (`pinned`); a unit placed by the layout that would stand on one of them, or on a unit already settled above it,
// goes down until it is free. So moving one unit never hides another.
export function settle(placed: Record<string, Point>, sizes: Record<string, { w: number; h: number }>, pinned: Record<string, Point>, margin = 12): Record<string, Point> {
  const box = (id: string, at: Point): Box => ({ ...at, w: sizes[id]?.w ?? UNIT_W, h: sizes[id]?.h ?? 0 });
  const fixed = Object.keys(placed).filter(id => pinned[id]).map(id => box(id, pinned[id]!)), out: Record<string, Point> = {};
  if (!fixed.length) return placed;
  for (const id of Object.keys(placed).filter(key => !pinned[key]).sort((a, b) => placed[a]!.y - placed[b]!.y)) {
    let at = { ...placed[id]! };
    for (let tries = 0; tries < 200; tries++) {
      const hit = fixed.find(other => overlaps(box(id, at), other, margin));
      if (!hit) break;
      at = { x: at.x, y: hit.y + hit.h + margin };
    }
    out[id] = at;
    fixed.push(box(id, at));
  }
  for (const id of Object.keys(placed)) if (pinned[id]) out[id] = pinned[id]!;
  return out;
}

// A path through points joined by horizontal and vertical runs: straight, with only the corners rounded.
export function roundPath(points: Point[], radius = 10): string {
  const distinct = points.filter((point, index) => index === 0 || point.x !== points[index - 1]!.x || point.y !== points[index - 1]!.y);
  // 같은 줄 위의 가운데 점은 꺾이는 곳이 아니다.
  const path = distinct.filter((point, index) => { const before = distinct[index - 1], after = distinct[index + 1]; return !before || !after || !((before.x === point.x && point.x === after.x) || (before.y === point.y && point.y === after.y)); });
  if (path.length < 2) return '';
  const length = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y), toward = (from: Point, to: Point, by: number) => ({ x: from.x + Math.sign(to.x - from.x) * by, y: from.y + Math.sign(to.y - from.y) * by });
  let d = `M${path[0]!.x},${path[0]!.y}`;
  for (let index = 1; index < path.length - 1; index++) {
    const before = path[index - 1]!, corner = path[index]!, after = path[index + 1]!;
    const r = Math.min(radius, length(before, corner) / 2, length(corner, after) / 2), a = toward(corner, before, r), b = toward(corner, after, r);
    d += ` L${a.x},${a.y} Q${corner.x},${corner.y} ${b.x},${b.y}`;
  }
  const end = path[path.length - 1]!;
  return `${d} L${end.x},${end.y}`;
}

export type Wire = { id: string; d: string; from: Point; to: Point; side: Side };
const segments = (points: Point[]) => points.slice(1).map((point, index) => ({ x: Math.min(point.x, points[index]!.x), y: Math.min(point.y, points[index]!.y), w: Math.abs(point.x - points[index]!.x), h: Math.abs(point.y - points[index]!.y) }));
// How many units a path runs through (touching an edge is not through).
const crossings = (points: Point[], boxes: Box[]) => segments(points).reduce((sum, run) => sum + boxes.filter(box => run.x < box.x + box.w - 1 && box.x + 1 < run.x + run.w + 0.01 && run.y < box.y + box.h - 1 && box.y + 1 < run.y + run.h + 0.01).length, 0);
// One trunk leaves each side of the orchestrator at the height of its head and splits at the height of each unit's head. A unit of the first column turns
// off a fixed step from the orchestrator. A unit farther out is reached over the top (or under the bottom): along beyond every unit of the side, and in
// just before its own column (so a column shares one riser). The wires of a side lie on the same lines until they part, so they read as one line that
// branches. A unit the user moved may stand in the way of the usual path: the path that runs through the fewest units is taken (`all`: every unit).
export function wires(core: Box, units: (Box & { id: string })[], all: (Box & { id?: string })[] = units): Wire[] {
  const middle = core.x + core.w / 2, y1 = core.y + PORT_Y, sideOfBox = (box: Box): Side => box.x + box.w / 2 < middle ? 'left' : 'right';
  const top = { left: core.y, right: core.y }, bottom = { left: core.y + core.h, right: core.y + core.h };
  for (const box of all) { const side = sideOfBox(box); top[side] = Math.min(top[side], box.y); bottom[side] = Math.max(bottom[side], box.y + box.h); }
  return units.map(unit => {
    const side = sideOfBox(unit), dir = side === 'left' ? -1 : 1, others = all.filter(box => box !== unit && box.id !== unit.id);
    const x1 = side === 'left' ? core.x : core.x + core.w, x2 = side === 'left' ? unit.x + unit.w : unit.x, y2 = unit.y + PORT_Y, span = (x2 - x1) * dir;
    const from = { x: x1, y: y1 }, to = { x: x2, y: y2 }, far = span > REACH + BUS;
    const direct = (turn: number) => [from, { x: turn, y: y1 }, { x: turn, y: y2 }, to];
    const around = (turn: number, y: number, gap = BUS) => [from, { x: turn, y: y1 }, { x: turn, y }, { x: x2 - dir * gap, y }, { x: x2 - dir * gap, y: y2 }, to];
    const turns = span > TRUNK + 24 ? [x1 + dir * TRUNK, x1 + dir * 24, x1 + dir * Math.min(span - 24, REACH - 24), x2 - dir * 12] : [(x1 + x2) / 2];
    const over = top[side] - OVER, under = bottom[side] + OVER;
    // 평소의 길이 먼저다: 막힌 것이 없으면 그대로 쓰고, 옮긴 노드가 막고 있을 때만 다른 길을 찾는다.
    const routes = [...turns.flatMap(turn => far ? [around(turn, over), around(turn, under)] : [direct(turn), around(turn, over), around(turn, under)]), ...turns.flatMap(turn => [around(turn, over, 12), around(turn, under, 12)])];
    const best = routes.map(points => ({ points, hits: crossings(points, others) })).reduce((a, b) => b.hits < a.hits ? b : a);
    return { id: unit.id, side, from, to, d: roundPath(best.points) };
  });
}
