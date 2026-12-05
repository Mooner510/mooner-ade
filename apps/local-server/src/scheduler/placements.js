// Where a Command's quick-run control (or an inline plugin) is placed (docs/SCHEDULER.md "빠른 실행"): a bar, the sidebar, the chat composer, a pane
// header, the button board or a floating widget. Kept in `placements.json`, outside the settings (their size limit), and the same on every device.
import { randomUUID } from 'node:crypto';
import { fault } from '../files.js';

export const WHERE = ['top', 'status', 'sidebar', 'composer', 'pane', 'board', 'widget'];
export const WHERE_NAMES = { top: '상단 바', status: '상태 바', sidebar: '사이드바', composer: '채팅 입력부', pane: 'pane 머리', board: '버튼 보드', widget: '떠 있는 위젯' };
export const PLACEMENT_LIMITS = { placements: 300 };
// A widget's size in pixels; a board tile's in grid cells.
export const WIDGET = { minW: 140, minH: 44, maxW: 1600, maxH: 1200 };
export const TILE = { maxW: 4, maxH: 3 };

const ID = /^[A-Za-z0-9-]{8,64}$/;
const bad = message => fault('BAD_INPUT', message, 400);
const int = (value, min, max, fallback) => Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

// `input`: { id?, kind: 'command' | 'inline', ref, where, order?, x?, y?, w?, h?, folded? }; `previous` keeps what the input leaves out.
export function cleanPlacement(input, { previous = null, newId = randomUUID } = {}) {
  const value = { ...previous, ...(input && typeof input === 'object' ? input : {}) };
  const kind = value.kind ?? 'command';
  if (kind !== 'command' && kind !== 'inline') throw bad('kind는 command나 inline입니다.');
  if (typeof value.ref !== 'string' || !ID.test(value.ref)) throw bad('놓을 Command나 인라인 플러그인의 id가 없습니다.');
  if (!WHERE.includes(value.where)) throw bad(`where는 ${WHERE.join(', ')} 중 하나입니다.`);
  if (previous && (previous.kind !== kind || previous.ref !== value.ref)) throw bad('놓인 대상은 바꿀 수 없습니다. 지우고 다시 놓으세요.');
  const placement = { id: previous?.id ?? (typeof value.id === 'string' && ID.test(value.id) ? value.id : newId()), kind, ref: value.ref, where: value.where, order: int(value.order, 0, 1e6, 0) };
  if (value.where === 'widget') Object.assign(placement, {
    x: int(value.x, 0, 10000, 80), y: int(value.y, 0, 10000, 80),
    w: int(value.w, WIDGET.minW, WIDGET.maxW, kind === 'inline' ? 320 : 220), h: int(value.h, WIDGET.minH, WIDGET.maxH, kind === 'inline' ? 200 : 104),
    folded: value.folded === true
  });
  if (value.where === 'board') Object.assign(placement, { w: int(value.w, 1, TILE.maxW, kind === 'inline' ? 2 : 1), h: int(value.h, 1, TILE.maxH, 1) });
  return placement;
}
