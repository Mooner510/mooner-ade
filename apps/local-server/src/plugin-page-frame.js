// The page inside a plugin's screen: its page of the scheduler (GET /plugin-page-frame.html, plugin API v6 `ui.page`, docs/PLUGINS.md "플러그인 페이지") or a
// panel of the workspace (API v7 `ui.panels`, "플러그인 패널").
// Like the orchestration stage (orch-stage-frame.js) it is code from outside the app: the CSP allows inline script, inline style and data: pictures and
// nothing else (no network, no frames, no forms), and `sandbox` keeps it on an opaque origin. The window (web/src/PluginFrame.tsx) fetches the
// plugin's files (`plugins/page-files`), hands them over in `init`, and is the frame's only way out:
//   ade.sched(action, input)  a scheduler request, answered with the plugin's grants (local-server `plugins/page-api`, scheduler/routes.js checkGrant)
//   ade.run(workflow, input?, { wait? })  sugar for sched/run
//   ade.send(data)            a message to the plugin's own process (it hears { type: 'page', op: 'message', data })
//   ade.open(kind, id)        shows a DB ('db', id) or a workflow ('workflow', id) in the scheduler, or opens a link ('link', an http(s), mailto: or msteams: address);
//                             a panel also a chat ('chat', id) or a project ('project', id)
//   ade.copy(text)            puts text on the clipboard (the frame's own clipboard is closed to it)
//   ade.on('message' | 'changed' | 'theme' | 'visible', fn)   what the plugin's process sent, a change of its declared data, the theme, whether it is shown
//   ade.asset(path)           a file of the page's folder
//   ade.read(kind)            a panel's list of 'projects' or 'chats', if its plugin declared it (`plugins/panel-read`)
//   ade.panel, ade.projectId  a panel's id and the project whose workspace shows it (null on a page)
//   ade.card                  on a chat card (API v8 `ui.cards`): { input }, the input of the tool call it stands for; null elsewhere. Its frame is as tall as its content.
//   ade.state, ade.setState(value)   a panel's own JSON, given back when its frame loads again (its pane moved, the app restarted)
// The base look is the chat's interactive UI's (ui-frame.js UI_BASE_CSS), so a page reads as part of ADE without a stylesheet of its own.
import { UI_BASE_CSS } from './ui-frame.js';

export const PAGE_FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox allow-scripts";
// The bridge's version: a page built for another one says so instead of running half.
export const PAGE_BRIDGE = 1;

// Runs in the frame. Stringified into the page, so it must stay self-contained (no imports, no outer variables).
function runtime(bridgeVersion) {
  // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- the frame is sandboxed (opaque origin), so "*" is the only possible target; the receiving parent checks the source window
  const post = message => parent.postMessage({ ade: 1, page: 1, ...message }, '*');
  const listeners = new Map(), last = new Map(), calls = new Map();
  let files = new Map(), started = false, sequence = 0, panel = null, projectId = null, state = null, card = null;
  const emit = (type, data) => { if (type !== 'message' && type !== 'changed') last.set(type, data); for (const fn of listeners.get(type) ?? []) { try { fn(data); } catch (error) { console.error(error); } } };
  const sched = (action, input = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    calls.set(id, { resolve, reject });
    post({ type: 'call', id, action: String(action), input: input ?? {} });
  });
  const read = kind => new Promise((resolve, reject) => { const id = ++sequence; calls.set(id, { resolve, reject }); post({ type: 'read', id, kind: String(kind) }); });
  window.ade = Object.freeze({
    bridge: bridgeVersion,
    get panel() { return panel; },
    get projectId() { return projectId; },
    get card() { return card; },
    get state() { return state; },
    setState(value) { state = value === undefined ? null : JSON.parse(JSON.stringify(value)); post({ type: 'state', value: state }); },
    read,
    sched,
    run: (workflow, input, options = {}) => sched('sched/run', { id: String(workflow), ...(input !== undefined && { input }), ...(options.wait !== undefined && { wait: options.wait }), ...(options.issue && { issue: options.issue }), ...(options.note && { note: String(options.note) }) }),
    send(data) { post({ type: 'post', data }); },
    open(kind, id) { post({ type: 'open', kind: String(kind), id: String(id ?? '') }); },
    copy(text) { post({ type: 'copy', text: String(text ?? '') }); },
    // A listener added late hears the last theme or visibility at once (never an old message or change).
    on(type, fn) {
      if (typeof fn !== 'function') return () => {};
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      if (last.has(type)) { try { fn(last.get(type)); } catch (error) { console.error(error); } }
      return () => listeners.get(type)?.delete(fn);
    },
    asset(path) { const file = files.get(String(path)); return !file ? null : file.data ?? (file.type === 'application/json' ? JSON.parse(file.text) : file.text); }
  });
  const applyTheme = theme => {
    const vars = Object.entries(theme ?? {}).filter(([name, value]) => /^--[\w-]+$/.test(name) && typeof value === 'string' && !/[;{}<]/.test(value)).map(([name, value]) => `${name}:${value}`).join(';');
    let el = document.getElementById('ade-theme');
    if (!el) { el = document.createElement('style'); el.id = 'ade-theme'; document.head.prepend(el); }
    el.textContent = `:root{${vars}}`;
    document.documentElement.dataset.scheme = theme?.['--scheme'] === 'light' ? 'light' : 'dark';
    emit('theme', theme ?? {});
  };
  addEventListener('message', event => {
    if (event.source !== parent) return;
    const data = event.data;
    if (!data || data.ade !== 1 || data.page !== 1 || typeof data.type !== 'string') return;
    if (data.type === 'init') {
      if (started || !Array.isArray(data.files) || typeof data.entry !== 'string') return;
      started = true;
      panel = typeof data.panel === 'string' ? data.panel : null; projectId = typeof data.projectId === 'string' ? data.projectId : null; state = data.state ?? null;
      card = data.card && typeof data.card === 'object' ? data.card : null;
      if (card) {
        // The chat gives the card the height its content has: the body must not stretch to the frame, or it would never shrink again.
        document.documentElement.style.cssText = 'min-height:0;background:transparent'; document.body.style.cssText = 'min-height:0;margin:0;padding:0;overflow:hidden';
        new ResizeObserver(() => post({ type: 'height', height: Math.ceil(document.body.getBoundingClientRect().height) })).observe(document.body);
      } else if (panel) document.documentElement.style.background = 'var(--surface)';
      files = new Map(data.files.filter(file => file && typeof file.path === 'string').map(file => [file.path, file]));
      applyTheme(data.theme);
      const fonts = document.createElement('style');
      fonts.textContent = typeof data.fonts === 'string' ? data.fonts : '';
      document.head.append(fonts);
      for (const file of files.values()) if (file.type === 'text/css') { const el = document.createElement('style'); el.textContent = file.text; document.head.append(el); }
      // Every script of the folder in name order, the entry last: helpers first.
      const scripts = [...files.values()].filter(file => file.type === 'text/javascript' && file.path !== data.entry);
      const entry = files.get(data.entry);
      for (const file of [...scripts, entry].filter(Boolean)) { const el = document.createElement('script'); el.textContent = `${file.text}\n//# sourceURL=page/${file.path}`; document.body.append(el); }
      post({ type: 'ready', bridge: bridgeVersion });
    } else if (data.type === 'result') {
      const call = calls.get(data.id);
      if (!call) return;
      calls.delete(data.id);
      if (data.ok) call.resolve(data.value ?? null);
      else call.reject(Object.assign(new Error(String(data.error?.message ?? '요청이 실패했습니다.')), { code: String(data.error?.code ?? 'FAILED') }));
    } else if (data.type === 'theme') applyTheme(data.theme);
    else if (['message', 'changed', 'visible'].includes(data.type)) emit(data.type, data.value);
  });
  // The app hears nothing typed or clicked in here: it is told which pane is in use, and the keys that may be its own shortcuts.
  for (const type of ['pointerdown', 'focus']) addEventListener(type, () => post({ type: 'active' }), true);
  addEventListener('keydown', event => {
    if (event.isTrusted && !event.isComposing && (event.ctrlKey || event.metaKey || event.altKey || event.key === 'F1')) post({ type: 'key', key: { key: event.key, code: event.code, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey } });
  });
  post({ type: 'boot', bridge: bridgeVersion });
}

const BASE = 'html,body{min-height:100%}body{overflow:auto}select{background:var(--input) url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 12 12%22%3E%3Cpath d=%22M3 4.5l3 3 3-3%22 fill=%22none%22 stroke=%22%238b9099%22 stroke-width=%221.5%22 stroke-linecap=%22round%22 stroke-linejoin=%22round%22/%3E%3C/svg%3E") no-repeat right 10px center/12px}';

export const PAGE_FRAME_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>plugin-page</title><style>${UI_BASE_CSS}${BASE}</style></head><body><script>(${runtime})(${PAGE_BRIDGE})</script></body></html>`;
