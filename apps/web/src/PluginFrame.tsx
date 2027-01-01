// The frame a plugin's screen runs in: its page in the scheduler (plugin API v6 `ui.page`) a panel of the workspace (API v7 `ui.panels`) or a card of the chat (API v8 `ui.cards`), docs/PLUGINS.md. Its code runs in a sandboxed frame
// (apps/local-server/src/plugin-page-frame.js) with no network, cookies or storage; this side fetches its files (`plugins/page-files`), hands them over,
// and is the frame's only way out: its scheduler requests (`plugins/page-api`, answered with what its plugin declared), its messages to the plugin's
// process (`plugins/page-post`) and a request to show a DB or a workflow. A draft run is shown first in ADE's own dialog, drawn here, never in the frame.
// A panel's frame loads again whenever its pane moves in the layout (the browser reloads a moved frame): what it kept with `ade.setState` is given back.
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from './errors';
import { openLink } from './ExternalLink';
import { copyText } from './toast';
import { call } from './transport';
import { fontsNow, themeNow } from './UiFrame';
import { onPageEvent, type PluginPageEntry } from './plugin-screens';
import { askConfirm } from './scheduler/RunControl';
import { refreshScheduler } from './scheduler/store';

type Files = { id: string; entry: string; version: string; files: { path: string; type: string; text?: string; data?: string }[] };
const BRIDGE = 1, READY_MS = 8_000, MAX_CALLS = 32, MAX_STATE = 64 * 1024, SAVE_MS = 400, CARD_MIN = 44, CARD_MAX = 900;
const LINK = /^(https?:\/\/|mailto:|msteams:)/i;
// What a request may change: the scheduler's list is read again after it (a page that saves a record or runs a workflow shows in the sidebar too).
const READS = new Set(['sched/list', 'sched/runs', 'sched/run-log', 'sched/instances', 'sched/wait', 'sched/db/list', 'sched/db/get', 'sched/issue/find', 'sched/issue/get', 'sched/draft/get']);

type Target = { server?: unknown; tool?: unknown; args?: Record<string, unknown> };
const targetText = (target: Target | undefined) => {
  const args = Object.entries(target?.args && typeof target.args === 'object' ? target.args : {}).slice(0, 8)
    .map(([key, value]) => `${key}: ${String(typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 80)}`);
  return [`대상: ${[target?.server, target?.tool].filter(item => typeof item === 'string').join(' ') || '알 수 없음'}`, ...args].join('\n');
};

// While a pointer that went down in the app is held (a divider, a pane's header, a sidebar edge), frames let it through: over one, the app would stop hearing it.
if (typeof document !== 'undefined') {
  const shield = (on: boolean) => document.body.classList.toggle('frame-shield', on);
  document.addEventListener('pointerdown', () => shield(true), true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => shield(false), true);
  window.addEventListener('blur', () => shield(false));
}

export const PluginFrame = memo(function PluginFrame({ screen: page, projectId, active, card, onOpen, onActive }: { card?: { input: Record<string, unknown> }; screen: PluginPageEntry & { panel?: string }; projectId?: string; active: boolean; onOpen(kind: string, id: string): void; onActive?(): void }) {
  const panel = page.panel;
  const frame = useRef<HTMLIFrameElement>(null);
  const [files, setFiles] = useState<Files | null>(null), [ready, setReady] = useState(false), [failed, setFailed] = useState('');
  // `run`: which load of the frame is talking. A frame that loaded again counts its requests from 1, so an answer to the one before must not reach it.
  const booted = useRef(false), pending = useRef(0), run = useRef(0);
  const latest = useRef({ onOpen, onActive, card }); latest.current = { onOpen, onActive, card };
  // A chat card (API v8) is as tall as its content; a page or a panel fills its place.
  const [height, setHeight] = useState(CARD_MIN);
  // What the panel keeps (`ade.setState`), written a moment after its last change.
  const kept = useRef<unknown>(null), saving = useRef(0);
  const save = useCallback(() => {
    if (!saving.current) return;
    window.clearTimeout(saving.current); saving.current = 0;
    void call('plugins/panel-state', { id: page.id, panel, projectId, state: kept.current }).catch(() => {});
  }, [page.id, panel, projectId]);
  useEffect(() => { addEventListener('pagehide', save); return () => { removeEventListener('pagehide', save); save(); }; }, [save]);
  // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- target is a sandboxed frame with an opaque origin, "*" is the only possible target
  const post = useCallback((type: string, extra: object = {}) => frame.current?.contentWindow?.postMessage({ ade: 1, page: 1, type, ...extra }, '*'), []);
  const init = useCallback((value: Files | null) => {
    if (!value || !booted.current) return;
    post('init', { files: value.files, entry: value.entry, theme: themeNow(), fonts: fontsNow(), ...(panel !== undefined && { panel, projectId, state: kept.current }), ...(latest.current.card && { card: latest.current.card }) });
  }, [post, panel, projectId]);

  useEffect(() => {
    let gone = false;
    setFiles(null); setReady(false); setFailed(''); booted.current = false;
    const read = panel === undefined ? call<Files>('plugins/page-files', { id: page.id })
      : Promise.all([call<Files>('plugins/panel-files', { id: page.id, panel }), saving.current ? null : call<{ state: unknown }>('plugins/panel-state', { id: page.id, panel, projectId })])
        .then(([value, held]) => { if (!gone && held && !saving.current) kept.current = held.state; return value; });
    read.then(value => { if (!gone) { filesRef.current = value; setFiles(value); init(value); } }, (error: Error) => { if (!gone) setFailed(`${page.name} 화면을 불러오지 못했어요: ${error.message}`); });
    return () => { gone = true; };
  }, [page.id, panel, projectId, page.version, page.name, init]);
  // A page that never says it is ready is not left blank (counted while the window is shown).
  useEffect(() => {
    if (ready || !files || failed) return;
    let timer = 0;
    const arm = () => { window.clearTimeout(timer); if (document.visibilityState === 'visible') timer = window.setTimeout(() => setFailed(`${page.name} 화면이 응답하지 않아요.`), READY_MS); };
    arm();
    document.addEventListener('visibilitychange', arm);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', arm); };
  }, [ready, files, failed, page.name]);

  const filesRef = useRef(files); filesRef.current = files;
  useEffect(() => {
    // A scheduler request of the page. A draft run goes through ADE's dialog first, with what it sends as the server will check it (`reviewed`).
    const request = async (action: string, input: Record<string, unknown>) => {
      let confirmed = false;
      if (action === 'sched/draft/exec') {
        const reviewed = input.reviewed as { body?: unknown; target?: Target } | undefined;
        if (!reviewed || typeof reviewed.body !== 'string') throw Object.assign(new Error('보낼 본문(reviewed.body)과 대상(reviewed.target)이 필요합니다.'), { code: 'INVALID_INPUT' });
        const body = reviewed.body.length > 1500 ? `${reviewed.body.slice(0, 1500)}…` : reviewed.body;
        if (!await askConfirm('이 초안을 보낼까요?', `${targetText(reviewed.target)}\n\n${body}\n\n이 확인 창은 플러그인 “${page.name}” 화면이 요청했습니다.`, '보내기')) throw Object.assign(new Error('사용자가 보내지 않았습니다.'), { code: 'CANCELLED' });
        confirmed = true;
      }
      const value = await call('plugins/page-api', { id: page.id, panel, action, input, confirmed });
      if (!READS.has(action)) void refreshScheduler();
      return value;
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const data = event.data;
      if (!data || data.ade !== 1 || data.page !== 1 || typeof data.type !== 'string') return;
      if (data.type === 'boot') { booted.current = true; run.current += 1; pending.current = 0; setReady(false); init(filesRef.current); }
      else if (data.type === 'ready') {
        if (data.bridge !== BRIDGE) setFailed(`${page.name} 화면이 이 ADE와 맞지 않아요. 플러그인을 업데이트하세요.`);
        else setReady(true);
      } else if (data.type === 'call' && Number.isSafeInteger(data.id) && typeof data.action === 'string') {
        const mine = run.current, answer = (value: object) => { if (mine === run.current) post('result', { id: data.id, ...value }); };
        if (pending.current >= MAX_CALLS) { answer({ ok: false, error: { code: 'BUSY', message: '요청이 너무 많습니다. 앞선 요청이 끝난 뒤 다시 하세요.' } }); return; }
        pending.current += 1;
        const input = data.input && typeof data.input === 'object' && !Array.isArray(data.input) ? data.input : {};
        request(data.action, input).then(value => answer({ ok: true, value }), (error: Error & { code?: string }) => answer({ ok: false, error: { code: error.code ?? 'FAILED', message: errorText(error) } }))
          .finally(() => { if (mine === run.current) pending.current -= 1; });
      } else if (data.type === 'read' && Number.isSafeInteger(data.id) && panel !== undefined) {
        const mine = run.current, answer = (value: object) => { if (mine === run.current) post('result', { id: data.id, ...value }); };
        call<{ list: unknown[] }>('plugins/panel-read', { id: page.id, panel, kind: String(data.kind) }).then(value => answer({ ok: true, value: value.list }), (error: Error & { code?: string }) => answer({ ok: false, error: { code: error.code ?? 'FAILED', message: errorText(error) } }));
      } else if (data.type === 'post') void call('plugins/page-post', { id: page.id, panel, projectId, data: data.data ?? null }).catch(() => {});
      else if (data.type === 'height' && latest.current.card && Number.isFinite(data.height)) setHeight(Math.min(CARD_MAX, Math.max(CARD_MIN, Math.ceil(data.height))));
      else if (data.type === 'state' && panel !== undefined) {
        const text = JSON.stringify(data.value ?? null);
        if (new Blob([text]).size > MAX_STATE) { console.warn(`[plugin ${page.id}] ade.setState: 64 KiB를 넘어 보관하지 않습니다.`); return; }
        kept.current = data.value ?? null;
        window.clearTimeout(saving.current); saving.current = window.setTimeout(save, SAVE_MS);
      }
      // The person clicked or typed in the frame (the app hears neither). Only while it does hold the focus.
      else if (data.type === 'active') { if (document.activeElement === frame.current) latest.current.onActive?.(); }
      else if (data.type === 'key' && data.key && typeof data.key === 'object' && document.activeElement === frame.current) window.dispatchEvent(new CustomEvent('ade:frame-key', { detail: data.key }));
      else if (data.type === 'open' && (data.kind === 'db' || data.kind === 'workflow') && typeof data.id === 'string' && data.id) latest.current.onOpen(data.kind, data.id);
      // A chat or a project, from a panel the person is using (it holds the focus): it moves the whole window.
      else if (data.type === 'open' && panel !== undefined && (data.kind === 'chat' || data.kind === 'project') && typeof data.id === 'string' && data.id && document.activeElement === frame.current) latest.current.onOpen(data.kind, data.id);
      // A link opens as every link of ADE does (the system browser or the app it names); only the kinds a link of an issue's source has.
      else if (data.type === 'open' && data.kind === 'link' && typeof data.id === 'string' && LINK.test(data.id) && data.id.length <= 4000) openLink(data.id);
      else if (data.type === 'copy' && typeof data.text === 'string' && data.text && data.text.length <= 200_000) copyText(data.text);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [init, post, save, page.id, page.name, panel, projectId]);
  // What the plugin's process sent, and a change of the data it declared.
  useEffect(() => ready ? onPageEvent(event => { if (event.plugin === page.id && (event.panel === undefined || event.panel === panel)) post(event.op, { value: event.value }); }) : undefined, [ready, page.id, panel, post]);
  useEffect(() => { if (ready) post('visible', { value: active }); }, [ready, active, post]);
  // A theme change reaches the page at once.
  useEffect(() => {
    if (!ready) return;
    const observer = new MutationObserver(() => post('theme', { theme: themeNow() }));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-scheme', 'data-theme', 'style'] });
    return () => observer.disconnect();
  }, [ready, post]);
  if (failed) return <div className="plugin-frame-note"><p className="setting-note orch-set-error">{failed}</p></div>;
  // sandbox without allow-same-origin: the frame cannot reach the app's cookies, storage or DOM.
  // A new version (a saved file of a development folder, an update) gets a new frame: the one that ran the old code has booted once and
  // would not say so again, so the new files would wait for a `boot` that never comes.
  return <div className="plugin-frame" data-ready={ready || undefined} data-card={card ? true : undefined} style={card && { height }}>
    <iframe key={page.version} ref={frame} title={page.name} sandbox="allow-scripts" src="/plugin-page-frame.html" onLoad={() => init(filesRef.current)} />
  </div>;
});
