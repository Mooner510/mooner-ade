// The guide beside macOS's own Keychain window during the one-time approval (keychain-approval.js).
// That window is the system's, so the app cannot change it; it can read where it is and put a clear instruction next to it.
// Electron stays injected so the placement and the polling can be tested without it.
export const GUIDE_WIDTH = 400;
export const GUIDE_HEIGHT = 124;
const GAP = 0;
const EDGE = 8;

// `dialog` and `area` are { x, y, width, height } in screen points. The guide goes under the window with its arrow pointing up at it,
// and over the window with the arrow pointing down when there is no room below. It never covers the window.
export function placeGuide(dialog, area) {
  const width = Math.min(GUIDE_WIDTH, area.width - 2 * EDGE);
  const x = Math.round(Math.min(Math.max(dialog.x + dialog.width / 2 - width / 2, area.x + EDGE), area.x + area.width - width - EDGE));
  const below = dialog.y + dialog.height + GAP;
  if (below + GUIDE_HEIGHT <= area.y + area.height - EDGE) return { x, y: Math.round(below), width, height: GUIDE_HEIGHT, arrow: 'up' };
  const above = dialog.y - GAP - GUIDE_HEIGHT;
  if (above >= area.y + EDGE) return { x, y: Math.round(above), width, height: GUIDE_HEIGHT, arrow: 'down' };
  return { x, y: Math.round(Math.min(below, area.y + area.height - GUIDE_HEIGHT - EDGE)), width, height: GUIDE_HEIGHT, arrow: 'up' };
}

// The look follows the app (style.css): the dark surface, the 1px border, the accent of the focus ring and a small caret like a popover's.
// The window is transparent and the card sits inside a margin, so its rounded corners and shadow are never cut by the window's edge.
export const GUIDE_HTML = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  :root { --surface: #141518; --border-strong: #33363d; --fg: #e4e6ea; --muted: #8b9099; --accent: #5ec8e5; --accent-soft: #5ec8e51f; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; overflow: hidden; background: transparent; user-select: none; cursor: default;
    font: 13px/1.5 'Inter Variable', Inter, 'Noto Sans KR', -apple-system, BlinkMacSystemFont, system-ui, sans-serif; color: var(--fg); }
  body { padding: 14px 14px 18px; }
  body[data-arrow="down"] { padding: 18px 14px 14px; }
  .card { position: relative; height: 100%; padding: 12px 16px; border-radius: 12px; background: var(--surface); border: 1px solid var(--accent); box-shadow: 0 8px 28px #000a; }
  .caret { position: absolute; left: 50%; width: 12px; height: 12px; margin-left: -6px; background: var(--surface); transform: rotate(45deg); }
  body[data-arrow="up"] .caret { top: -7px; border-left: 1px solid var(--accent); border-top: 1px solid var(--accent); }
  body[data-arrow="down"] .caret { bottom: -7px; border-right: 1px solid var(--accent); border-bottom: 1px solid var(--accent); }
  .title { font-size: 14px; font-weight: 600; }
  .chip { padding: 1px 7px; border-radius: 6px; background: var(--accent-soft); color: var(--accent); }
  p { margin: 4px 0 0; color: var(--muted); font-size: 12px; }
  p b { color: var(--fg); font-weight: 600; }
</style>
<body data-arrow="up">
  <div class="card">
    <i class="caret"></i>
    <div class="title"><span class="chip">항상 허용</span>을 눌러 주세요</div>
    <p>한 번만 하면 이후 업데이트에서도 다시 묻지 않습니다.</p>
    <p><b>"허용"</b>만 누르면 같은 창이 계속 반복됩니다.</p>
  </div>
</body>`;

// No setVisibleOnAllWorkspaces(visibleOnFullScreen) here: on macOS Electron answers it with app.dock.hide(), which turns the whole app into a
// UIElement app (no Dock icon, no menu bar) and nothing turns it back, so the menu bar stayed gone after the window closed. The price is that
// the card does not float over a full-screen Space of the app; the approval dialog already names the button. `restoreDock` is a safety net
// that brings the Dock and menu bar back if the app is found hidden when the guide ends.
export function createKeychainGuide({ BrowserWindow, screen, windows, interval = 400, restoreDock = () => {} }) {
  let window = null, timer = null, shape = '';
  function hide() { if (window && !window.isDestroyed() && window.isVisible()) window.hide(); }
  function show(place) {
    if (!window || window.isDestroyed()) {
      window = new BrowserWindow({ x: place.x, y: place.y, width: place.width, height: place.height, frame: false, transparent: true, hasShadow: false,
        focusable: false, resizable: false, movable: false, skipTaskbar: true, show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      window.setIgnoreMouseEvents(true);
      window.setAlwaysOnTop(true, 'floating');
      void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(GUIDE_HTML)}`);
      shape = '';
    }
    const next = JSON.stringify(place);
    if (next !== shape) {
      window.setBounds({ x: place.x, y: place.y, width: place.width, height: place.height });
      void window.webContents.executeJavaScript(`document.body.dataset.arrow = ${JSON.stringify(place.arrow)}`).catch(() => {});
      shape = next;
    }
    if (!window.isVisible()) window.showInactive();
  }
  function tick() {
    let dialog;
    try { dialog = windows()[0]; } catch { dialog = undefined; }
    if (!dialog) { hide(); return; }
    try { show(placeGuide(dialog, screen.getDisplayMatching(dialog).workArea)); } catch { hide(); }
  }
  return {
    start() { if (!timer) { timer = setInterval(tick, interval); timer.unref?.(); tick(); } },
    stop() {
      clearInterval(timer); timer = null; if (window && !window.isDestroyed()) window.destroy(); window = null; shape = '';
      try { restoreDock(); } catch { /* the guide ending must never throw */ }
    },
  };
}
