// Zoom and pan of the enlarged picture. The image is laid out centered in its frame (transform-origin: center); `x`/`y` move it from there.
export type ImageZoom = { scale: number; x: number; y: number };
// The original size is the smallest: zooming out stops there.
export const IMAGE_ZOOM_MIN = 1, IMAGE_ZOOM_MAX = 8;
export const IMAGE_ZOOM_HOME: ImageZoom = { scale: 1, x: 0, y: 0 };

export const isZoomed = (zoom: ImageZoom) => zoom.scale !== 1 || zoom.x !== 0 || zoom.y !== 0;

// Where the frame's center sits in the window and how big the window is: the picture may grow past its own frame, so it is the window that limits it.
export type ZoomView = { cx: number; cy: number; width: number; height: number };
export const zoomView = (box: { left: number; top: number; width: number; height: number }): ZoomView => ({ cx: box.left + box.width / 2, cy: box.top + box.height / 2, width: window.innerWidth, height: window.innerHeight });

// One axis, with `view`: a picture larger than the window may be moved only until its edge meets the window's edge. A smaller one that is zoomed in
// may be anywhere inside the window, so a pinch keeps the point under the fingers where it is instead of pulling the picture back to the center;
// at the original size it stays centered.
function limitAxis(offset: number, size: number, scale: number, center: number, room: number) {
  const scaled = size * scale, a = scaled / 2 - center, b = room - center - scaled / 2;
  if (scale <= 1) return 0;
  return Math.min(Math.max(a, b), Math.max(Math.min(a, b), offset));
}

export function clampZoom({ scale, x, y }: ImageZoom, width: number, height: number, view?: ZoomView): ImageZoom {
  const s = Math.min(IMAGE_ZOOM_MAX, Math.max(IMAGE_ZOOM_MIN, scale));
  if (view) return { scale: s, x: limitAxis(x, width, s, view.cx, view.width), y: limitAxis(y, height, s, view.cy, view.height) };
  const limitX = Math.max(0, (s - 1) * width / 2), limitY = Math.max(0, (s - 1) * height / 2);
  return { scale: s, x: Math.min(limitX, Math.max(-limitX, x)), y: Math.min(limitY, Math.max(-limitY, y)) };
}

// Multiply the scale by `factor` keeping the point under (px, py) fixed; px/py are measured from the frame's center.
export function zoomAt(zoom: ImageZoom, factor: number, px: number, py: number, width: number, height: number, view?: ZoomView): ImageZoom {
  const next = Math.min(IMAGE_ZOOM_MAX, Math.max(IMAGE_ZOOM_MIN, zoom.scale * factor)), ratio = next / zoom.scale;
  return clampZoom({ scale: next, x: px - (px - zoom.x) * ratio, y: py - (py - zoom.y) * ratio }, width, height, view);
}

// Factor of one wheel event. A pinch on a trackpad (ctrlKey) sends small deltas, a mouse wheel notches; deltaMode 1 is lines.
export function wheelFactor(deltaY: number, deltaMode: number, ctrlKey: boolean) {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 100 : deltaY;
  return Math.exp(-Math.max(-200, Math.min(200, pixels)) * (ctrlKey ? 0.01 : 0.0025));
}
