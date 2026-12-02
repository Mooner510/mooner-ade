// The guide beside macOS's own Keychain window during the one-time approval (keychain-approval.js).
// That window is the system's, so the app cannot change it; it can read where it is and put a clear instruction next to it.
// Electron stays injected so the placement and the polling can be tested without it.
export const GUIDE_WIDTH = 480;
export const GUIDE_HEIGHT = 150;
const GAP = 12;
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

export const GUIDE_HTML = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: transparent; font: 14px/1.45 -apple-system, BlinkMacSystemFont, sans-serif; user-select: none; }
  body { display: flex; flex-direction: column; }
  body[data-arrow="down"] { flex-direction: column-reverse; }
  .arrow { flex: none; height: 30px; text-align: center; font-size: 30px; line-height: 30px; color: #ffb347; text-shadow: 0 1px 6px rgba(0,0,0,.6); animation: nudge .9s ease-in-out infinite; }
  body[data-arrow="up"] .arrow::before { content: "▲"; }
  body[data-arrow="down"] .arrow::before { content: "▼"; }
  body[data-arrow="down"] .arrow { animation-name: nudge-down; }
  .card { flex: 1; box-sizing: border-box; padding: 12px 16px; border-radius: 12px; background: rgba(24, 24, 28, .96); border: 2px solid #ffb347; color: #f4f4f5; box-shadow: 0 8px 30px rgba(0,0,0,.5); }
  .title { font-size: 17px; font-weight: 700; color: #ffb347; }
  .title b { color: #fff; background: #d9730d; border-radius: 6px; padding: 1px 8px; }
  p { margin: 6px 0 0; }
  .warn { color: #ffb4a8; }
  @keyframes nudge { 50% { transform: translateY(-5px); } }
  @keyframes nudge-down { 50% { transform: translateY(5px); } }
</style>
<body data-arrow="up">
  <div class="arrow"></div>
  <div class="card">
    <div class="title">Mac 로그인 암호를 입력하고 <b>항상 허용</b>을 누르세요</div>
    <p>한 번만 하면 이후 업데이트에서도 다시 묻지 않습니다.</p>
    <p class="warn">"허용"만 누르면 키체인 창이 계속 반복해서 나타납니다.</p>
  </div>
</body>`;

export function createKeychainGuide({ BrowserWindow, screen, windows, interval = 400 }) {
  let window = null, timer = null, shape = '';
  function hide() { if (window && !window.isDestroyed() && window.isVisible()) window.hide(); }
  function show(place) {
    if (!window || window.isDestroyed()) {
      window = new BrowserWindow({ x: place.x, y: place.y, width: place.width, height: place.height, frame: false, transparent: true, hasShadow: false,
        focusable: false, resizable: false, movable: false, skipTaskbar: true, show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      window.setIgnoreMouseEvents(true);
      window.setAlwaysOnTop(true, 'floating');
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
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
    stop() { clearInterval(timer); timer = null; if (window && !window.isDestroyed()) window.destroy(); window = null; shape = ''; },
  };
}
