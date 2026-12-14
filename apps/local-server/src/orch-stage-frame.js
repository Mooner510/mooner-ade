// The page inside the orchestration screen's plugin view (GET /orch-stage-frame.html, plugin API v5 `ui.orchestration`, docs/PLUGINS.md).
// A plugin's screen is code from outside the app, so this page is its whole world, like the chat's interactive UI frame (ui-frame.js): the CSP
// below allows inline script, inline style and data: pictures and nothing else (no network, no frames, no forms), and `sandbox` keeps it on an
// opaque origin even when someone opens the URL directly. It holds no secret, which is why the route is served without the session cookie.
// The window fetches the plugin's files (plugin-ui.js `plugins/ui-files`) and hands them over in `init`; from then on it sends the board, the
// conversation stream and the focus (web/src/orchestration/stage-bridge.ts) and hears back only `ready`, `focus`, `open` and `activity`.
export const STAGE_FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox allow-scripts";
// The bridge's version: a screen built for another one is not run (the window falls back to its own view).
export const STAGE_BRIDGE = 1;

// Runs in the frame. Stringified into the page, so it must stay self-contained (no imports, no outer variables).
function runtime(bridgeVersion) {
  // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- the frame is sandboxed (opaque origin), so "*" is the only possible target; the receiving parent checks the source window
  const post = message => parent.postMessage({ ade: 1, stage: 1, ...message }, '*');
  const listeners = new Map(), last = new Map();
  let files = new Map(), started = false;
  const emit = (type, data) => { last.set(type, data); for (const fn of listeners.get(type) ?? []) { try { fn(data); } catch (error) { console.error(error); } } };
  window.ade = Object.freeze({
    bridge: bridgeVersion,
    // `on('board' | 'stream' | 'events' | 'focus' | 'inset' | 'theme' | 'visible', fn)`; a listener added late hears the last value at once (not for `events`).
    on(type, fn) {
      if (typeof fn !== 'function') return () => {};
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      if (type !== 'events' && last.has(type)) { try { fn(last.get(type)); } catch (error) { console.error(error); } }
      return () => listeners.get(type)?.delete(fn);
    },
    // A file of the screen's folder: a picture as its data: URL, a .json parsed, a script or style as text.
    asset(path) { const file = files.get(String(path)); return !file ? null : file.data ?? (file.type === 'application/json' ? JSON.parse(file.text) : file.text); },
    focus(kind, id) { post({ type: 'focus', kind: String(kind), ...(id !== undefined && id !== null && { id: String(id) }) }); },
    open(kind, id) { post({ type: 'open', kind: String(kind), ...(id !== undefined && id !== null && { id: String(id) }) }); }
  });
  // A click or key press in the stage counts as the user looking (the window's HUD fades an answer only after that), a few times a second at most.
  let said = 0;
  const activity = () => { const now = Date.now(); if (now - said > 400) { said = now; post({ type: 'activity' }); } };
  addEventListener('pointerdown', activity, true);
  addEventListener('keydown', activity, true);
  addEventListener('wheel', activity, { capture: true, passive: true });
  const applyTheme = theme => {
    const vars = Object.entries(theme ?? {}).filter(([name, value]) => /^--[\w-]+$/.test(name) && typeof value === 'string' && !/[;{}<]/.test(value)).map(([name, value]) => `${name}:${value}`).join(';');
    let el = document.getElementById('ade-theme');
    if (!el) { el = document.createElement('style'); el.id = 'ade-theme'; document.head.append(el); }
    el.textContent = `:root{${vars}}html{color-scheme:var(--scheme,dark)}`;
    document.documentElement.dataset.scheme = theme?.['--scheme'] === 'light' ? 'light' : 'dark';
  };
  addEventListener('message', event => {
    if (event.source !== parent) return;
    const data = event.data;
    if (!data || data.ade !== 1 || data.stage !== 1 || typeof data.type !== 'string') return;
    if (data.type === 'init') {
      if (started || !Array.isArray(data.files) || typeof data.entry !== 'string') return;
      started = true;
      files = new Map(data.files.filter(file => file && typeof file.path === 'string').map(file => [file.path, file]));
      applyTheme(data.theme);
      const fonts = document.createElement('style');
      fonts.textContent = typeof data.fonts === 'string' ? data.fonts : '';
      document.head.append(fonts);
      if (data.reducedMotion) document.documentElement.dataset.reducedMotion = '1';
      for (const file of files.values()) if (file.type === 'text/css') { const el = document.createElement('style'); el.textContent = file.text; document.head.append(el); }
      // Every script of the folder in name order, the entry last: helpers first (the plugin can keep its layout in a file of its own).
      const scripts = [...files.values()].filter(file => file.type === 'text/javascript' && file.path !== data.entry);
      const entry = files.get(data.entry);
      for (const file of [...scripts, entry].filter(Boolean)) { const el = document.createElement('script'); el.textContent = `${file.text}\n//# sourceURL=stage/${file.path}`; document.body.append(el); }
      post({ type: 'ready', bridge: bridgeVersion });
    } else if (data.type === 'theme') applyTheme(data.theme);
    else if (['board', 'stream', 'events', 'focus', 'visible', 'inset'].includes(data.type)) emit(data.type, data.value);
  });
  post({ type: 'boot', bridge: bridgeVersion });
}

const BASE = 'html,body{margin:0;height:100%;overflow:hidden;background:transparent;color:var(--fg)}'
  + 'body{font:13px/1.5 "Inter Variable","Noto Sans KR Variable",Inter,"Noto Sans KR","Malgun Gothic","Apple SD Gothic Neo",system-ui,sans-serif;-webkit-font-smoothing:antialiased}*{box-sizing:border-box}';

export const STAGE_FRAME_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>orch-stage</title><style>${BASE}</style></head><body><script>(${runtime})(${STAGE_BRIDGE})</script></body></html>`;
