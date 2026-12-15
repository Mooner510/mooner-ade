// The files a run made (docs/SCHEDULER.md "산출물"), with a preview of each: a picture, a document, a page, the files of a zip.
import { useEffect, useState, type DragEvent } from 'react';
import { api } from '../api';
import { isRemote } from '../transport';
import { errorText } from '../errors';
import { Icon, type IconName } from '../Icon';
import { Markdown } from '../Markdown';
import { copyText } from '../toast';
import type { Artifact, Preview, Run } from './store';

const KIND_ICON_NAME: Record<Artifact['kind'], IconName> = { image: 'image', markdown: 'file', html: 'code', zip: 'archive', text: 'file', other: 'file', dir: 'folder' };
const size = (bytes: number) => bytes < 1024 ? `${bytes}B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`;
// A page. On the computer ADE runs on it is opened on a real server of its own (a page that draws itself with scripts shows nothing otherwise), and the server ends
// when this frame goes away (a heartbeat keeps it up meanwhile). Anywhere else, or if the server cannot start, it is drawn from the bundled document in a frame that
// runs nothing (no scripts, no network). 412px wide is a phone.
const SITE_BEAT_MS = 20_000;
function PageFrame({ html, workflowId, run, index, entry }: { html: string; workflowId: string; run: Run; index: number; entry?: string }) {
  const [phone, setPhone] = useState(true), [site, setSite] = useState<string | null>(null), [failed, setFailed] = useState(isRemote);
  useEffect(() => {
    if (isRemote) return;
    let live = true, token = '', timer = 0;
    setSite(null); setFailed(false);
    api<{ token: string; url: string }>('sched/artifact/serve', { id: workflowId, runId: run.id, index, ...(entry !== undefined && { entry }) }).then(value => {
      token = value.token;
      if (!live) { void api('sched/artifact/stop', { token }).catch(() => {}); return; }
      setSite(value.url);
      timer = window.setInterval(() => { void api<{ alive: boolean }>('sched/artifact/keep', { token }).then(answer => { if (live && !answer.alive) setFailed(true); }, () => {}); }, SITE_BEAT_MS);
    }, () => { if (live) setFailed(true); });
    const leave = () => { if (token) void api('sched/artifact/stop', { token }).catch(() => {}); };
    window.addEventListener('pagehide', leave);
    return () => { live = false; window.clearInterval(timer); window.removeEventListener('pagehide', leave); leave(); };
  }, [workflowId, run.id, index, entry]);
  const width = { width: phone ? 412 : '100%' };
  return <div className="sched-page">
    <div className="sched-page-bar"><button type="button" className="set-btn" aria-pressed={phone} onClick={() => setPhone(true)}>폰 412px</button><button type="button" className="set-btn" aria-pressed={!phone} onClick={() => setPhone(false)}>꽉 차게</button></div>
    <div className="sched-page-stage">
      {!failed && !site ? <p className="sched-empty">화면을 여는 중…</p>
        : failed || !site ? <iframe title="미리보기" sandbox="" srcDoc={html} referrerPolicy="no-referrer" style={width} />
        : <iframe title="미리보기" src={site} sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer" style={width} />}
    </div>
  </div>;
}
function ArtifactPreview({ workflowId, run, index, artifact }: { workflowId: string; run: Run; index: number; artifact: Artifact }) {
  const [entry, setEntry] = useState<string | undefined>(undefined), [view, setView] = useState<Preview | null>(null), [error, setError] = useState('');
  useEffect(() => { setEntry(undefined); }, [index, run.id]);
  useEffect(() => {
    if (artifact.kind === 'dir' || artifact.kind === 'other') { setView(null); return; }
    let live = true; setView(null); setError('');
    api<Preview>('sched/artifact', { id: workflowId, runId: run.id, index, ...(entry !== undefined && { entry }) }).then(value => { if (live) setView(value); }, cause => { if (live) setError(errorText(cause)); });
    return () => { live = false; };
  }, [workflowId, run.id, index, entry, artifact.kind]);
  const zip = entry !== undefined && artifact.kind === 'zip';
  let body;
  if (error) body = <p className="setting-note orch-set-error">{error}</p>;
  else if (artifact.kind === 'dir' || artifact.kind === 'other') body = <p className="sched-empty">{artifact.kind === 'dir' ? '폴더입니다.' : '이 형식은 미리 볼 수 없습니다.'} 경로: <code>{artifact.path}</code></p>;
  else if (!view) body = <p className="sched-empty">불러오는 중…</p>;
  else if (view.type === 'image') body = <img className="sched-art-image" alt={view.name} src={`data:${view.mime};base64,${view.data}`} />;
  else if (view.type === 'markdown') body = <div className="sched-answer"><Markdown text={view.text} assistantReply /></div>;
  else if (view.type === 'text') body = <pre className="sched-output">{view.text}</pre>;
  else if (view.type === 'page') body = <PageFrame html={view.html} workflowId={workflowId} run={run} index={index} entry={entry} />;
  else if (view.type === 'zip') body = <div className="sched-zip">
    {view.page && <button type="button" className="set-btn primary" onClick={() => setEntry(view.page!)}><Icon name="play" size={12} />{view.page.split('/').pop()} 화면으로 보기</button>}
    <ul>{view.entries.map(item => <li key={item.name}><button type="button" onClick={() => setEntry(item.name)}><span>{item.name}</span><small>{size(item.size)}</small></button></li>)}</ul>
    {view.total > view.entries.length && <small>{view.total}개 중 {view.entries.length}개만 보입니다.</small>}
  </div>;
  else body = <p className="sched-empty">{'reason' in view && view.reason ? view.reason : '미리 볼 수 없습니다.'}</p>;
  const copyable = view && (view.type === 'markdown' || view.type === 'text') ? view.text : '';
  return <div className="sched-art-preview">
    {copyable && <button type="button" className="sched-link sched-art-copy" onClick={() => copyText(copyable)}><Icon name="copy" size={12} />내용 복사</button>}
    {zip && <div className="sched-art-crumb"><button type="button" className="set-btn" onClick={() => setEntry(undefined)}><Icon name="arrowLeft" size={12} />파일 목록</button><code>{entry}</code></div>}
    {body}
  </div>;
}
// A file in the list can be dragged out of the window as a real file (into a browser's upload box, a mail window, the Finder). Only the desktop app can do
// it (preload `startDrag`; main.js checks the path); a phone or a plain browser keeps a button that only opens the preview. A folder is not dragged.
const startDrag = () => (window as unknown as { adeDesktop?: { startDrag?(file: string): void } }).adeDesktop?.startDrag;
const canDragOut = (file: Artifact) => file.kind !== 'dir' && !isRemote && Boolean(startDrag());
function dragOut(event: DragEvent<HTMLButtonElement>, file: Artifact) {
  const drag = startDrag();
  if (!drag) return;
  event.preventDefault(); // the DOM drag would only carry text; the system's file drag starts from the app instead
  drag(file.path);
}
// `openFirst`: the first file opens even when there are more (a report shows its draft at once).
export function Artifacts({ workflowId, run, openFirst = false }: { workflowId: string; run: Run; openFirst?: boolean }) {
  const list = run.artifacts ?? [], [open, setOpen] = useState(-1);
  useEffect(() => { setOpen(list.length === 1 || (openFirst && list.length) ? 0 : -1); }, [run.id, list.length, openFirst]);
  if (!list.length) return null;
  return <div className="sched-artifacts">
    <b className="sched-artifacts-title">산출물 <small>{list.length}</small></b>
    <ul>{list.map((file, index) => {
      const drag = canDragOut(file);
      return <li key={file.path}>
        <button type="button" aria-current={open === index || undefined} title={drag ? `${file.path}\n끌어서 브라우저·메일·Finder에 파일로 놓을 수 있습니다` : file.path} draggable={drag || undefined} onDragStart={drag ? event => dragOut(event, file) : undefined} onClick={() => setOpen(open === index ? -1 : index)}>
          <Icon name={KIND_ICON_NAME[file.kind]} size={13} /><span>{file.name}</span><small>{file.kind === 'dir' ? '폴더' : size(file.size)}</small>{drag && <Icon name="grip" size={11} />}
        </button>
      </li>;
    })}</ul>
    {open >= 0 && list[open] && <ArtifactPreview workflowId={workflowId} run={run} index={open} artifact={list[open]} />}
  </div>;
}

// ---- Job cards ----
