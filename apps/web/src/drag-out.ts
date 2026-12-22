// A file dragged out of the window as a real file (into a browser's upload box, a mail window, the Finder): an artifact in a list, a file chip in a chat.
// Only the desktop app can do it (preload `startDrag`; main.js checks the path, drag-out.js); a phone or a plain browser gets no drag.
import type { DragEvent } from 'react';
import { isRemote } from './transport';

export const startDrag = () => (window as unknown as { adeDesktop?: { startDrag?(file: string): void } }).adeDesktop?.startDrag;

export function dragProps(path?: string) {
  if (!path || isRemote || !startDrag()) return {};
  return { draggable: true, onDragStart(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    startDrag()?.(path);
  } };
}
