// Where a Command's quick-run control (or an inline plugin) is placed (docs/SCHEDULER.md "빠른 실행"): a bar, the sidebar, the chat composer, a pane
// header, the button board or a floating widget. Kept in `placements.json`, outside the settings (their size limit), and the same on every device.
import { randomUUID } from 'node:crypto';
import { fault } from '../files.js';

export const WHERE = ['top', 'status', 'sidebar', 'composer', 'pane', 'board', 'widget'];
export const WHERE_NAMES = { top: '상단 바', status: '상태 바', sidebar: '사이드바', composer: '채팅 입력부', pane: 'pane 머리', board: '버튼 보드', widget: '떠 있는 위젯' };
export const PLACEMENT_LIMITS = { placements: 300 };
// A widget's size in pixels; a board tile's in grid cells. A widget keeps to the window corner it was left nearest (`corner`: t/b + l/r), its `x`/`y`
// counted from that corner's edges, so it stays at the edge when the window changes size. A new one opens at the top right, under the bars
// (the bottom right is where a chat's send button is).
export const WIDGET = { minW: 140, minH: 44, maxW: 1600, maxH: 1200 };
export const CORNERS = ['tl', 'tr', 'bl', 'br'];
export const TILE = { maxW: 4, maxH: 3 };

const ID = /^[A-Za-z0-9-]{8,64}$/;
const bad = message => fault('BAD_INPUT', message, 400);
const int = (value, min, max, fallback) => Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

// `input`: { id?, kind: 'command' | 'inline', ref, where, order?, corner?, x?, y?, w?, h?, folded? }; `previous` keeps what the input leaves out.
export function cleanPlacement(input, { previous = null, newId = randomUUID } = {}) {
  const value = { ...previous, ...(input && typeof input === 'object' ? input : {}) };
  const kind = value.kind ?? 'command';
  if (kind !== 'command' && kind !== 'inline') throw bad('kind는 command나 inline입니다.');
  if (typeof value.ref !== 'string' || !ID.test(value.ref)) throw bad('놓을 Command나 인라인 플러그인의 id가 없습니다.');
  if (!WHERE.includes(value.where)) throw bad(`where는 ${WHERE.join(', ')} 중 하나입니다.`);
  if (previous && (previous.kind !== kind || previous.ref !== value.ref)) throw bad('놓인 대상은 바꿀 수 없습니다. 지우고 다시 놓으세요.');
  const placement = { id: previous?.id ?? (typeof value.id === 'string' && ID.test(value.id) ? value.id : newId()), kind, ref: value.ref, where: value.where, order: int(value.order, 0, 1e6, 0) };
  // One saved before corners counts from the top left, as it always did.
  if (value.where === 'widget') Object.assign(placement, {
    corner: CORNERS.includes(value.corner) ? value.corner : CORNERS.includes(previous?.corner) ? previous.corner : previous || Number.isFinite(value.x) || Number.isFinite(value.y) ? 'tl' : 'tr',
    x: int(value.x, 0, 10000, 16), y: int(value.y, 0, 10000, 96),
    w: int(value.w, WIDGET.minW, WIDGET.maxW, kind === 'inline' ? 320 : 220), h: int(value.h, WIDGET.minH, WIDGET.maxH, kind === 'inline' ? 200 : 104),
    folded: value.folded === true
  });
  if (value.where === 'board') Object.assign(placement, { w: int(value.w, 1, TILE.maxW, kind === 'inline' ? 2 : 1), h: int(value.h, 1, TILE.maxH, 1) });
  return placement;
}
