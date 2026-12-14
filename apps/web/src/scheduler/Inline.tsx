// Inline plugins (docs/SCHEDULER.md "인라인 플러그인"): a page the user writes (HTML and JS) that runs in the same sandboxed frame as a chat's
// interactive UI (UiFrame.tsx, server ui-frame.js), with the scheduler bridge turned on. Through it the page lists the Commands that may show
// where it sits, runs and stops them (only on a click or key press in the page), reads their runs and logs, and hears their state change. It
// reaches nothing else: no network, no storage, no other part of the app. A save, here or in another editor, shows in every frame at once.
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { api } from '../api';
import { errorText } from '../errors';
import { Icon, IconButton } from '../Icon';
import { fontsNow, themeNow } from '../UiFrame';
import { parseBridgeMessage, type BridgeMessage } from '../ui-frame-protocol';
import { Modal } from '../views';
import { askConfirm, schedReport, serviceOff, serviceOn } from './RunControl';
import { schedCall, schedEditable, schedRunnable, schedSnapshot, useScheduler, visibleIn, when, type Command, type InlinePlugin, type Run, type SchedState } from './store';
import { josa } from './josa';

export const showInline = (id: string) => dispatchEvent(new CustomEvent('ade:sched-show', { detail: `inline:${id}` }));

// One read per page version, shared by every frame showing it.
const pages = new Map<string, Promise<string>>();
const loadPage = (id: string, version: number) => {
  const key = `${id}@${version}`;
  if (!pages.has(key)) pages.set(key, api<{ html: string }>('sched/inline/get', { id }).then(value => value.html, cause => { pages.delete(key); throw cause; }));
  return pages.get(key)!;
};

// What the page sees of a Command: what its button shows, never its script or prompt.
type Seen = { id: string; name: string; kind: Command['kind']; running: number; last: { status: Run['status']; startedAt: number; endedAt?: number } | null; cooldownUntil: number | null };
const seenOf = (state: SchedState, roots: readonly string[]): Seen[] => state.commands.filter(command => visibleIn(command, roots)).map(command => {
  const summary = state.summary[command.id];
  return { id: command.id, name: command.name, kind: command.kind, running: summary?.running ?? 0, cooldownUntil: summary?.cooldownUntil ?? null,
    last: summary?.last ? { status: summary.last.status, startedAt: summary.last.startedAt, ...(summary.last.endedAt && { endedAt: summary.last.endedAt }) } : null };
});
const runOf = (run: Run) => ({ id: run.id, status: run.status, trigger: run.trigger, startedAt: run.startedAt, ...(run.endedAt && { endedAt: run.endedAt }), ...(run.exitCode !== undefined && { exitCode: run.exitCode }), ...(run.error && { error: run.error }) });

// One call from a page. Run and stop need the person's own click or key press in it: the page says it has one, and the app's window has one too
// (a click in the frame reaches it), so a page's script that runs on its own is refused.
async function answerCall(message: Extract<BridgeMessage, { type: 'call' }>, seen: Seen[], last: Map<string, number>) {
  const { method, args } = message;
  if (method === 'commands') return seen;
  if (!seen.some(item => item.id === args.id)) throw new Error('이 자리에서 보이지 않는 Command입니다.');
  if (method === 'runs') return (await api<{ runs: Run[] }>('sched/runs', { id: args.id, limit: args.limit ?? 20 })).runs.map(runOf);
  if (method === 'log') {
    const value = await api<{ run: Run; output: string }>('sched/run-log', { id: args.id, runId: args.runId });
    return { run: runOf(value.run), output: value.output.slice(-64 * 1024) };
  }
  if (!schedRunnable) throw new Error('이 기기에서는 실행할 수 없습니다.');
  if (!message.active || !navigator.userActivation?.isActive) throw new Error('페이지의 버튼을 눌러야 실행할 수 있습니다.');
  const now = Date.now();
  if (now - (last.get(args.id!) ?? 0) < 800) throw new Error('잠시 뒤에 다시 누르세요.');
  last.set(args.id!, now);
  const command = schedSnapshot()?.commands.find(item => item.id === args.id);
  if (!command) throw new Error('Command를 찾을 수 없습니다.');
  if (method === 'run') {
    if (command.kind === 'service') { await serviceOn(command); return { ok: true }; }
    return runOf(await schedCall<Run>('sched/run', { id: command.id, ...(args.note && { note: args.note }) }));
  }
  if (command.kind === 'service') { await serviceOff(command, args.runId); return { ok: true }; }
  return schedCall('sched/stop', { id: command.id, ...(args.runId && { runId: args.runId }) });
}

type FrameProps = { id?: string; html?: string; place: 'bar' | 'panel'; roots: readonly string[]; title: string };
// `html` (the editor's preview) is shown as it is; otherwise the saved page of `id`, read again whenever it changes.
export const InlineFrame = memo(function InlineFrame({ id, html: draft, place, roots, title }: FrameProps) {
  const { state } = useScheduler(false);
  const version = id ? state?.inline?.find(item => item.id === id)?.updatedAt ?? 0 : 0;
  const [page, setPage] = useState<{ html: string; n: number } | null>(draft === undefined ? null : { html: draft, n: 0 });
  useEffect(() => {
    if (draft !== undefined) { setPage(previous => ({ html: draft, n: (previous?.n ?? 0) + 1 })); return; }
    if (!id) return;
    let live = true;
    loadPage(id, version).then(html => { if (live) setPage(previous => ({ html, n: (previous?.n ?? 0) + 1 })); },
      cause => { if (live) setPage(previous => ({ html: `<p class="err">${errorText(cause).replace(/</g, '&lt;')}</p>`, n: (previous?.n ?? 0) + 1 })); });
    return () => { live = false; };
  }, [id, draft, version]);
  // The page takes the theme once, when it loads: a widget or a board stays up for days, so a theme change loads it again (main.tsx sets these two).
  useEffect(() => {
    const watch = new MutationObserver(() => setPage(previous => previous && { ...previous, n: previous.n + 1 }));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-scheme'] });
    return () => watch.disconnect();
  }, []);
  const frame = useRef<HTMLIFrameElement>(null), subscribed = useRef(false);
  const seen = useMemo(() => state ? seenOf(state, roots) : [], [state, roots]);
  const seenNow = useRef(seen); seenNow.current = seen;
  const [width, setWidth] = useState(place === 'bar' ? 28 : 0);
  // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- the target is a sandboxed frame with an opaque origin, "*" is the only possible target
  const post = (message: object) => frame.current?.contentWindow?.postMessage({ ade: 1, ...message }, '*');
  const html = page?.html;
  // Sent on the frame's `ready` and again on its load: the frame takes the first one only, so neither forgets that the page subscribed.
  const init = () => { if (html === undefined) return; post({ type: 'init', html, theme: themeNow(), fonts: fontsNow(), bridge: true, place }); };
  useEffect(() => { subscribed.current = false; }, [page?.n]);
  useEffect(() => { if (subscribed.current) post({ type: 'state', commands: seen }); }, [seen]);
  useEffect(() => {
    const last = new Map<string, number>();
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if ((event.data as { ade?: unknown; type?: unknown })?.ade === 1 && (event.data as { type?: unknown }).type === 'ready') { init(); return; }
      const message = parseBridgeMessage(event.data);
      if (!message) return;
      if (message.type === 'bar') { if (place === 'bar') setWidth(message.width); return; }
      if (message.type === 'subscribe') { subscribed.current = true; post({ type: 'state', commands: seenNow.current }); return; }
      void answerCall(message, seenNow.current, last).then(value => post({ type: 'result', id: message.id, ok: true, value }), cause => post({ type: 'result', id: message.id, ok: false, error: errorText(cause) }));
    };
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  }, [html, place]);
  if (!page) return <span className={`inline-frame inline-${place} inline-loading`} />;
  // sandbox without allow-same-origin: the page cannot reach the app's cookies, storage or DOM. A new page is a new frame (`key`).
  return <iframe key={page.n} ref={frame} className={`inline-frame inline-${place}`} title={title} sandbox="allow-scripts" src="/ade-ui-frame.html" onLoad={init}
    style={place === 'bar' ? { width } : undefined} />;
});

// ---- the editor: the page on the left, what it shows on the right, as it is typed ----
export function InlineEditor({ plugin, onClose, onSaved }: { plugin: InlinePlugin | null; onClose(): void; onSaved?(id: string): void }) {
  const [name, setName] = useState(plugin?.name ?? ''), [html, setHtml] = useState<string | null>(null), [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState(''), [saving, setSaving] = useState(false);
  const { state } = useScheduler(false);
  const roots = useMemo(() => [...new Set((state?.commands ?? []).flatMap(command => command.scope.type === 'project' ? [command.scope.root] : []))], [state?.commands]);
  // A new page starts from the server's example (inline.js STARTER), read through a draft that is never saved unless the person saves.
  useEffect(() => {
    let live = true;
    const load = plugin ? api<{ html: string }>('sched/inline/get', { id: plugin.id }).then(value => value.html) : api<{ html: string }>('sched/inline/starter').then(value => value.html).catch(() => '');
    void load.then(text => { if (live) { setHtml(text); setPreview(text); } }, cause => { if (live) setError(errorText(cause)); });
    return () => { live = false; };
  }, [plugin?.id]);
  useEffect(() => { if (html === null) return; const timer = setTimeout(() => setPreview(html), 350); return () => clearTimeout(timer); }, [html]);
  const save = async () => {
    if (html === null) return;
    setSaving(true); setError('');
    try {
      const { plugin: saved } = await schedCall<{ plugin: InlinePlugin }>('sched/inline/upsert', { plugin: { ...(plugin && { id: plugin.id }), name: name.trim() || '인라인 플러그인', html } });
      onSaved?.(saved.id); onClose();
    } catch (cause) { setError(errorText(cause)); }
    finally { setSaving(false); }
  };
  // Tab indents (two spaces) instead of leaving the box; Cmd/Ctrl+S saves.
  const keys = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save(); return; }
    if (event.key !== 'Tab' || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const box = event.currentTarget, start = box.selectionStart, end = box.selectionEnd;
    const next = `${box.value.slice(0, start)}  ${box.value.slice(end)}`;
    setHtml(next);
    requestAnimationFrame(() => { box.selectionStart = box.selectionEnd = start + 2; });
  };
  return <Modal className="wf-modal inline-modal" labelledBy="inline-title" onClose={onClose}>
    <header className="wf-head"><h2 id="inline-title">{plugin ? '인라인 플러그인 편집' : '새 인라인 플러그인'}</h2>
      <input className="inline-name" aria-label="이름" placeholder="이름" value={name} maxLength={60} onChange={event => setName(event.target.value)} />
      <span className="spacer" />{error && <span className="wf-note orch-set-error" role="alert">{error}</span>}
      <button type="button" onClick={onClose}>취소</button><button type="button" className="primary" disabled={saving || html === null} onClick={() => void save()}>저장</button></header>
    <div className="inline-edit">
      <textarea className="inline-code" aria-label="HTML" spellCheck={false} value={html ?? ''} disabled={html === null} onChange={event => setHtml(event.target.value)} onKeyDown={keys} />
      <section className="inline-preview" aria-label="미리보기">
        <h3>미리보기</h3>
        <p className="sched-empty">HTML과 JS로 만드는 작은 화면입니다. 코드를 직접 쓰기 어려우면 AI 에이전트에게 만들어 달라고 해도 됩니다.</p>
        <div className="inline-preview-bar"><small>바에 놓였을 때</small>{preview !== null && <InlineFrame html={preview} place="bar" roots={roots} title="바 미리보기" />}</div>
        <div className="inline-preview-panel"><small>보드와 위젯에 놓였을 때</small>{preview !== null && <InlineFrame html={preview} place="panel" roots={roots} title="미리보기" />}</div>
        <p className="sched-empty">페이지에서 <code>ade.commands()</code>, <code>ade.run(id)</code>, <code>ade.stop(id)</code>, <code>ade.runs(id)</code>, <code>ade.log(id, runId)</code>, <code>ade.subscribe(fn)</code>를 씁니다. 실행과 멈추기는 페이지 안의 버튼을 눌렀을 때만 됩니다.</p>
      </section>
    </div>
  </Modal>;
}

// ---- its page on the scheduler screen ----
export function InlineDetail({ plugin, state, projects, onClose, placements }: { plugin: InlinePlugin; state: SchedState; projects: string[]; onClose(): void; placements: ReactNode }) {
  const [editing, setEditing] = useState(false);
  const remove = async () => {
    if (!await askConfirm('인라인 플러그인 지우기', `${plugin.name}${josa(plugin.name, '을/를')} 지울까요? 놓아 둔 자리에서도 사라집니다.`, '지우기')) return;
    await schedCall('sched/inline/delete', { id: plugin.id }); onClose();
  };
  return <div className="sched-detail">
    <header className="sched-detail-head">
      <IconButton icon="arrowLeft" label="모든 Command" onClick={onClose} />
      <span className="sched-detail-icon"><Icon name="code" size={18} /></span>
      <span className="sched-detail-title"><h2>{plugin.name}</h2><small>인라인 플러그인, {Math.max(1, Math.round(plugin.size / 1024))}KB, {when(plugin.updatedAt)} 수정</small></span>
      {schedEditable && <><IconButton icon="edit" label="편집" onClick={() => setEditing(true)} /><IconButton icon="trash" label="지우기" onClick={() => void remove().catch(schedReport)} /></>}
    </header>
    <section className="sched-section"><h3>화면</h3><div className="inline-detail-frame"><InlineFrame id={plugin.id} place="panel" roots={projects} title={plugin.name} /></div></section>
    {placements}
    {editing && <InlineEditor plugin={plugin} onClose={() => setEditing(false)} />}
    {state.commands.length === 0 && <p className="sched-empty">실행할 Command가 아직 없습니다.</p>}
  </div>;
}
