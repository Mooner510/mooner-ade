// The drag handle shared by side panels that had a fixed width. It follows the handles that already
// exist (projects sidebar, review panel, agent drawer): drag, a saved width, double-click or
// Enter/Home back to the CSS default, arrow keys by 24px.
import { useEffect, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { clampPanelWidth, PANEL_STEP, readPanelWidth, subscribePanelWidth, writePanelWidth } from './panel-resize';

export type EdgeResizeOptions = {
  storageKey: string;
  min: number;
  max: number;
  /** Shown to assistive tech, and the width a drag starts from when the panel cannot be measured. */
  fallback: number;
  /** 1: moving the pointer right grows the panel. -1: moving it left grows the panel. */
  sign: 1 | -1;
  /** Pixels the rest of the row keeps. Read when a drag or a key starts. */
  reserve?: number | (() => number);
  /** The row whose width limits the panel. */
  rowOf?: (handle: HTMLElement) => HTMLElement | null;
  /** The panel whose drawn width a drag starts from (a percentage default is not the fallback). */
  measure?: (handle: HTMLElement) => number;
  step?: number;
};

export type EdgeResize = {
  /** null: the CSS default is in use. */
  width: number | null;
  dragging: boolean;
  onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
  onDoubleClick(): void;
  onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void;
  valueNow: number;
};

const reserveOf = (reserve: EdgeResizeOptions['reserve']) => typeof reserve === 'function' ? reserve() : reserve ?? 0;

export function useEdgeResize({ storageKey, min, max, fallback, sign, reserve, rowOf, measure, step = PANEL_STEP }: EdgeResizeOptions): EdgeResize {
  const [width, setWidth] = useState<number | null>(() => readPanelWidth(storageKey, min, max));
  const [dragging, setDragging] = useState(false);
  useEffect(() => subscribePanelWidth(storageKey, () => setWidth(readPanelWidth(storageKey, min, max))), [storageKey, min, max]);

  const limit = (wanted: number, handle: HTMLElement) => clampPanelWidth(wanted, min, max, rowOf?.(handle)?.clientWidth ?? 0, reserveOf(reserve));
  const commit = (value: number | null) => {
    setWidth(value);
    writePanelWidth(storageKey, value);
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const start = Math.round(measure?.(handle) ?? handle.parentElement?.getBoundingClientRect().width ?? width ?? fallback);
    const row = rowOf?.(handle)?.clientWidth ?? 0;
    const keep = reserveOf(reserve);
    let next = start;
    let moved = false;
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('dragging');
    document.body.classList.add('resizing');
    setDragging(true);
    const move = (e: PointerEvent) => {
      moved = true;
      next = clampPanelWidth(start + sign * (e.clientX - startX), min, max, row, keep);
      setWidth(next);
    };
    const stop = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing');
      setDragging(false);
      // A click without a move leaves the CSS default alone (a percentage width stays a percentage).
      if (moved) commit(next);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === 'Home') { event.preventDefault(); commit(null); return; }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const handle = event.currentTarget;
    const current = Math.round(measure?.(handle) ?? width ?? fallback);
    const delta = event.key === 'ArrowRight' ? step : -step;
    commit(limit(current + sign * delta, handle));
  };
  return { width, dragging, onPointerDown, onDoubleClick: () => commit(null), onKeyDown, valueNow: width ?? fallback };
}

export function panelWidthStyle(name: string, width: number | null): CSSProperties | undefined {
  return width == null ? undefined : { [name]: `${width}px` } as CSSProperties;
}

export function PanelResizer({ label, edge, resize, min, max }: { label: string; edge?: 'start' | 'end'; resize: EdgeResize; min: number; max: number }) {
  return <div
    className={`panel-resizer${resize.dragging ? ' dragging' : ''}`}
    data-edge={edge}
    role="separator"
    tabIndex={0}
    aria-orientation="vertical"
    aria-label={label}
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={resize.valueNow}
    onPointerDown={resize.onPointerDown}
    onDoubleClick={resize.onDoubleClick}
    onKeyDown={resize.onKeyDown}
  />;
}
